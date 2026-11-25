import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { AudioInput } from "./assistant.js";
import type { AppConfig } from "../config.js";

const run = promisify(execFile);
const resultSchema = z.object({
  output: z.object({ text: z.string() }),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      total_tokens: z.number().optional(),
    })
    .optional(),
});
export interface TranscriptionMetrics {
  model: string;
  provider: "groq" | "qwencloud";
  durationMs: number;
  fallbackFrom?: string;
  outcome: "succeeded" | "failed";
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

// Normalize browser WebM/MP4 and device WAV into the same documented ASR format.
// Private temporary files are removed on success, decoder errors and timeouts.
export async function normalizeAudio(audio: AudioInput): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), "assistant-asr-"));
  try {
    const input = join(directory, "input.audio");
    const output = join(directory, "output.wav");
    await writeFile(input, audio.buffer, { mode: 0o600 });
    try {
      await run(
        "ffmpeg",
        [
          "-nostdin",
          "-hide_banner",
          "-loglevel",
          "error",
          "-protocol_whitelist",
          "file,pipe",
          "-i",
          input,
          "-t",
          "61",
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "pcm_s16le",
          output,
        ],
        { timeout: 10_000, maxBuffer: 64 * 1024 },
      );
    } catch {
      throw new Error(
        "Audio conversion failed. Qwen ASR requires ffmpeg and a valid recording.",
      );
    }
    const wav = await readFile(output);
    if (wav.length > 1_920_128)
      throw new Error(
        "Qwen ASR fallback supports recordings up to 60 seconds.",
      );
    return wav;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export class QwenTranscriber {
  constructor(
    private readonly config: AppConfig,
    private readonly record?: (metrics: TranscriptionMetrics) => void,
    private readonly request: typeof fetch = fetch,
    private readonly normalize = normalizeAudio,
  ) {}

  async transcribe(audio: AudioInput, fallbackFrom: string): Promise<string> {
    const model = this.config.QWEN_ASR_MODEL ?? "qwen-audio-3.1-asr-flash";
    const started = performance.now();
    let outcome: TranscriptionMetrics["outcome"] = "failed";
    let usage:
      | { input_tokens?: number; output_tokens?: number; total_tokens?: number }
      | undefined;
    try {
      if (!this.config.QWENCLOUD_API_KEY)
        throw new Error("QWENCLOUD_API_KEY is required for speech fallback");
      const wav = await this.normalize(audio);
      const language = this.config.GROQ_TRANSCRIPTION_LANGUAGE ?? "auto";
      const response = await this.request(
        "https://ap-southeast-1.maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.config.QWENCLOUD_API_KEY}`,
            "Content-Type": "application/json",
            "X-DashScope-SSE": "disable",
          },
          signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({
            model,
            input: {
              messages: [
                {
                  role: "user",
                  content: [
                    {
                      type: "input_audio",
                      input_audio: {
                        data: `data:audio/wav;base64,${wav.toString("base64")}`,
                      },
                    },
                  ],
                },
              ],
            },
            parameters: {
              format: "wav",
              sample_rate: "16000",
              ...(language === "auto" ? {} : { language_hints: [language] }),
            },
          }),
        },
      );
      // Upstream bodies can include request data; never include them in errors/logs.
      if (!response.ok) throw new Error(`Qwen ASR HTTP ${response.status}`);
      const result = resultSchema.safeParse(await response.json());
      if (!result.success)
        throw new Error("Qwen ASR returned an invalid transcription response");
      usage = result.data.usage;
      outcome = "succeeded";
      return result.data.output.text.trim();
    } finally {
      this.record?.({
        model,
        provider: "qwencloud",
        durationMs: Math.round(performance.now() - started),
        fallbackFrom,
        outcome,
        inputTokens: usage?.input_tokens,
        outputTokens: usage?.output_tokens,
        totalTokens: usage?.total_tokens,
      });
    }
  }
}

export function shouldFallbackTranscription(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = "status" in error ? error.status : undefined;
  if (
    typeof status === "number" &&
    (status === 402 ||
      status === 408 ||
      status === 429 ||
      (status >= 500 && status <= 599))
  )
    return true;
  const name = "name" in error ? error.name : undefined;
  return (
    name === "APIConnectionError" ||
    name === "APIConnectionTimeoutError" ||
    name === "AbortError" ||
    name === "TimeoutError"
  );
}
