import { describe, expect, it, vi } from "vitest";
import type Groq from "groq-sdk";
import { GroqAssistant } from "../src/services/assistant.js";
import { normalizeAudio, QwenTranscriber } from "../src/services/qwen-asr.js";
import { loadConfig } from "../src/config.js";
const config = { GROQ_API_KEY: "test", HOST: "localhost", PORT: 3000, GROQ_INTENT_MODEL: "test", GROQ_TRANSCRIPTION_MODEL: "whisper-large-v3", GROQ_TRANSCRIPTION_LANGUAGE: "et" as const, QWENCLOUD_API_KEY: "private-key", QWEN_ASR_FALLBACK_ENABLED: true };
const audio = { buffer: Buffer.from("audio"), filename: "recording.webm", mimetype: "audio/webm" };
function setup(error?: unknown, enabled = true) {
  const create = error ? vi.fn().mockRejectedValue(error) : vi.fn().mockResolvedValue({ text: "Whisper text" });
  const fallback = { transcribe: vi.fn().mockResolvedValue("Qwen text") };
  const client = { audio: { transcriptions: { create } } } as unknown as Groq;
  return { ai: new GroqAssistant({ ...config, QWEN_ASR_FALLBACK_ENABLED: enabled }, client, undefined, undefined, undefined, undefined, undefined, fallback), create, fallback };
}
describe("speech failover", () => {
  it.each([{ status: 402 }, { status: 429 }, { status: 503 }, { status: 500 }, { status: 408 }, { name: "APIConnectionTimeoutError" }, { name: "APIConnectionError" }])("falls back exactly once for %j", async (error) => {
    const { ai, create, fallback } = setup(error);
    expect(await ai.transcribe(audio)).toBe("Qwen text");
    expect(create).toHaveBeenCalledTimes(1);
    expect(fallback.transcribe).toHaveBeenCalledExactlyOnceWith(audio, "whisper-large-v3");
  });
  it.each([{ status: 400 }, { status: 401 }, { status: 413 }])("preserves input/auth errors: %j", async (error) => {
    const { ai, fallback } = setup(error);
    await expect(ai.transcribe(audio)).rejects.toEqual(error);
    expect(fallback.transcribe).not.toHaveBeenCalled();
  });
  it("keeps successful Whisper results and supports disabling fallback", async () => {
    const success = setup();
    expect(await success.ai.transcribe(audio)).toBe("Whisper text");
    expect(success.fallback.transcribe).not.toHaveBeenCalled();
    const disabled = setup({ status: 429 }, false);
    await expect(disabled.ai.transcribe(audio)).rejects.toEqual({ status: 429 });
    expect(disabled.fallback.transcribe).not.toHaveBeenCalled();
  });
  it("propagates fallback failure without retrying Whisper", async () => {
    const { ai, create, fallback } = setup({ status: 429 });
    fallback.transcribe.mockRejectedValue(new Error("Qwen unavailable"));
    await expect(ai.transcribe(audio)).rejects.toThrow("Qwen unavailable");
    expect(create).toHaveBeenCalledTimes(1);
    expect(fallback.transcribe).toHaveBeenCalledTimes(1);
  });
});
describe("Qwen ASR protocol", () => {
  it.each(["et", "en", "auto"] as const)("normalizes audio and passes language hints (%s)", async (language) => {
    const request = vi.fn().mockResolvedValue(Response.json({ output: { text: "  Tallinn  " }, usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } }));
    const normalize = vi.fn().mockResolvedValue(Buffer.from("wav"));
    const record = vi.fn();
    const ai = new QwenTranscriber({ ...config, GROQ_TRANSCRIPTION_LANGUAGE: language }, record, request, normalize);
    expect(await ai.transcribe(audio, "whisper-large-v3")).toBe("Tallinn");
    expect(normalize).toHaveBeenCalledWith(audio);
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe("https://ap-southeast-1.maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("qwen-audio-3.1-asr-flash");
    expect(body.parameters.language_hints).toEqual(language === "auto" ? undefined : [language]);
    expect(body.parameters.format).toBe("wav");
    expect(body.input.messages[0].content[0].input_audio.data).toBe("data:audio/wav;base64,d2F2");
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ provider: "qwencloud", fallbackFrom: "whisper-large-v3", outcome: "succeeded", totalTokens: 12 }));
  });
  it("rejects upstream failures without exposing error bodies", async () => {
    const request = vi.fn().mockResolvedValue(new Response("private-key", { status: 429 }));
    const ai = new QwenTranscriber(config, undefined, request, async () => Buffer.from("wav"));
    await expect(ai.transcribe(audio, "whisper")).rejects.toThrow("Qwen ASR HTTP 429");
  });
  it("rejects malformed responses rather than inventing a transcript", async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ output: {} }));
    const ai = new QwenTranscriber(config, undefined, request, async () => Buffer.from("wav"));
    await expect(ai.transcribe(audio, "whisper")).rejects.toThrow("invalid transcription");
  });
  it("requires a dedicated Qwen credential when enabled", () => {
    expect(() => loadConfig({ GROQ_API_KEY: "test", QWEN_ASR_FALLBACK_ENABLED: "true" })).toThrow("QWENCLOUD_API_KEY");
  });
  it("fails safely on undecodable audio", async () => {
    await expect(normalizeAudio(audio)).rejects.toThrow("Audio conversion failed");
  });
});
