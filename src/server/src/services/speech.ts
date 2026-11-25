import { createHash } from "node:crypto";
import type { Execution } from "../executions.js";

export type SpeechLanguage = "et" | "en";
export interface SpeechAudio {
  buffer: Buffer;
  contentType: string;
}
export interface Synthesizer {
  synthesize(text: string, language: SpeechLanguage): Promise<SpeechAudio>;
}

// Device confirmations come only from terminal execution state, never from the
// model's intended-action reply. OLED delivery cannot change a factual answer.
export function spokenReply(
  job: Execution,
  language: SpeechLanguage,
): string | undefined {
  if (job.task === "display") return job.replyText;
  if (job.status === "queued" || job.status === "executing") return;
  const et = language === "et";
  if (job.status === "unknown")
    return et
      ? "Seadme olek on teadmata. Kontrolli enne kordamist."
      : "Device state is unknown. Check before retrying.";
  if (job.status === "expired")
    return et
      ? "Käsk aegus. Arduinole ei saadetud käsku."
      : "Command expired. Nothing was sent to Arduino.";
  if (job.status === "failed")
    return et
      ? "Käsk ebaõnnestus. Vaata veateadet."
      : "Command failed. Check the error.";
  if (job.command === "LIGHT_ON")
    return et ? "Tuli põleb." : "The light is on.";
  if (job.command === "LIGHT_OFF")
    return et ? "Tuli on kustutatud." : "The light is off.";
  return et ? "Käsk täidetud." : "Command completed.";
}

export class SpeechService {
  private readonly cache = new Map<
    string,
    { audio: SpeechAudio; expires: number }
  >();
  private readonly pending = new Map<string, Promise<SpeechAudio>>();
  private bytes = 0;
  constructor(
    private readonly engine: Synthesizer,
    private readonly now: () => number = Date.now,
  ) {}
  async speak(text: string, language: SpeechLanguage): Promise<SpeechAudio> {
    if (!text.trim() || text.length > 2000)
      throw new Error("SPEECH_TEXT_LIMIT");
    const key = createHash("sha256")
      .update(language)
      .update(text)
      .digest("hex");
    for (const [id, entry] of this.cache)
      if (entry.expires <= this.now()) {
        this.bytes -= entry.audio.buffer.length;
        this.cache.delete(id);
      }
    const cached = this.cache.get(key);
    if (cached) return cached.audio;
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.pending.size >= 2) throw new Error("SPEECH_BUSY");
    const operation = (async () => {
      const audio = await this.engine.synthesize(text, language);
      if (!audio.buffer.length || audio.buffer.length > 5 * 1024 * 1024)
        throw new Error("SPEECH_AUDIO_LIMIT");
      while (
        this.cache.size >= 20 ||
        this.bytes + audio.buffer.length > 20 * 1024 * 1024
      ) {
        const oldest = this.cache.keys().next().value!;
        this.bytes -= this.cache.get(oldest)!.audio.buffer.length;
        this.cache.delete(oldest);
      }
      this.cache.set(key, { audio, expires: this.now() + 5 * 60_000 });
      this.bytes += audio.buffer.length;
      return audio;
    })();
    this.pending.set(key, operation);
    try {
      return await operation;
    } finally {
      this.pending.delete(key);
    }
  }
}
