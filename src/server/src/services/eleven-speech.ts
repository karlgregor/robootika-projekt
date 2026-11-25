import type { SpeechAudio, SpeechLanguage, Synthesizer } from "./speech.js";

export class ElevenSpeech implements Synthesizer {
  constructor(
    private readonly key: string,
    private readonly voice: string = "JBFqnCBsd6RMkjVDRZzb",
    private readonly fetcher: typeof fetch = fetch,
  ) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(voice))
      throw new Error("Invalid ElevenLabs voice ID");
  }
  async synthesize(
    text: string,
    language: SpeechLanguage,
  ): Promise<SpeechAudio> {
    const response = await this.fetcher(
      `https://api.elevenlabs.io/v1/text-to-speech/${this.voice}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: {
          "xi-api-key": this.key,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text,
          model_id: "eleven_v3",
          language_code: language,
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    // Never surface provider bodies: they may contain identifiers or account details.
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("ELEVEN_SPEECH_FAILED");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("ELEVEN_SPEECH_EMPTY");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > 5 * 1024 * 1024) throw new Error("SPEECH_AUDIO_LIMIT");
        chunks.push(next.value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    }
    if (!bytes) throw new Error("ELEVEN_SPEECH_EMPTY");
    return { buffer: Buffer.concat(chunks), contentType: "audio/mpeg" };
  }
}
