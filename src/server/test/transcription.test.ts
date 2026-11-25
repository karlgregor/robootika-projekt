import { describe, expect, it, vi } from "vitest";
import type Groq from "groq-sdk";
import { GroqAssistant } from "../src/services/assistant.js";
import { loadConfig } from "../src/config.js";

const base = { GROQ_API_KEY: "test", HOST: "localhost", PORT: 3000, GROQ_INTENT_MODEL: "test", GROQ_TRANSCRIPTION_MODEL: "whisper-large-v3" };
describe("speech language configuration", () => {
  it.each(["et", "en", "auto"] as const)("sends an explicit language only for a chosen language (%s)", async (language) => {
    const create = vi.fn().mockResolvedValue({ text: "  Mis ilm Tallinnas on?  " });
    const client = { audio: { transcriptions: { create } } } as unknown as Groq;
    const ai = new GroqAssistant({ ...base, GROQ_TRANSCRIPTION_LANGUAGE: language }, client);
    expect(await ai.transcribe({ buffer: Buffer.from("audio"), filename: "voice.webm", mimetype: "audio/webm" })).toBe("Mis ilm Tallinnas on?");
    const request = create.mock.calls[0]![0];
    expect(request.model).toBe("whisper-large-v3");
    expect(request.language).toBe(language === "auto" ? undefined : language);
    expect(request.temperature).toBe(0);
    if (language === "et") {
      expect(request.prompt).toContain("Eesti keel");
      expect(request.prompt).not.toContain("Home voice assistant");
    }
  });
  it("defaults to the full model and rejects unknown language settings", () => {
    expect(loadConfig({ GROQ_API_KEY: "test" }).GROQ_TRANSCRIPTION_MODEL).toBe("whisper-large-v3");
    expect(() => loadConfig({ GROQ_API_KEY: "test", GROQ_TRANSCRIPTION_LANGUAGE: "other" })).toThrow();
  });
});
