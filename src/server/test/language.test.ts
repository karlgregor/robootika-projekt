import { describe, expect, it, vi } from "vitest";
import { fallbackInputLanguage } from "../src/domain/language.js";
import { buildApp } from "../src/app.js";
import { SpeechService } from "../src/services/speech.js";
import { buildSystemPrompt } from "../src/services/assistant.js";
import { intentDecisionJsonSchema } from "../src/domain/commands.js";

describe("one speech language per input", () => {
  it.each([["Pane tuli põlema", "et"], ["Turn on the light", "en"], ["Mis on toas temperatuur?", "et"], ["What is the weather tomorrow?", "en"], ["test", "et"]])("handles phrase-rule fallback %s", (text, expected) => {
    expect(fallbackInputLanguage(text)).toBe(expected);
  });
  it("asks for input language and concise answers in the existing model call", () => {
    expect(intentDecisionJsonSchema.required).toContain("inputLanguage");
    expect(buildSystemPrompt()).toContain("5–20 words");
    expect(buildSystemPrompt()).toContain("original user message");
    expect(buildSystemPrompt()).toContain("Generate exactly one reply");
  });
  it("locks speech to the input language, shares replay audio and rejects language overrides", async () => {
    const synthesize = vi.fn().mockResolvedValue({ buffer: Buffer.from("mp3"), contentType: "audio/mpeg" });
    const interpret = vi.fn().mockResolvedValue({ kind: "ANSWER", command: "NONE", replyText: "Tallinn.", inputLanguage: "en" });
    const app = await buildApp({ assistant: { interpret, transcribe: async () => "What is Estonia's capital?" }, speech: new SpeechService({ synthesize }) });
    try {
      const response = await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", payload: { text: "Capital?" } });
      expect(response.json().inputLanguage).toBe("en"); // AI classification, despite ambiguous text/reply.
      const id = response.json().execution.id;
      expect(response.json().execution.inputLanguage).toBe("en");
      const url = `/api/v1/executions/${id}/speech`;
      expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(200);
      expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(200);
      expect(synthesize).toHaveBeenCalledExactlyOnceWith("Tallinn.", "en");
      expect((await app.inject({ method: "POST", url, payload: { language: "et" } })).statusCode).toBe(400);
      expect(synthesize).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });
  it("stores language from transcribed voice input and speaks only that language", async () => {
    const synthesize = vi.fn().mockResolvedValue({ buffer: Buffer.from("mp3"), contentType: "audio/mpeg" });
    const app = await buildApp({ assistant: { transcribe: async () => "Mis on Eesti pealinn?", interpret: async () => ({ kind: "ANSWER", command: "NONE", replyText: "Tallinn.", inputLanguage: "et" }) }, speech: new SpeechService({ synthesize }) });
    try {
      const response = await app.inject({ method: "POST", url: "/api/v1/voice?execute=1", headers: { "content-type": "multipart/form-data; boundary=v" }, payload: Buffer.from('--v\r\nContent-Disposition: form-data; name="audio"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\naudio\r\n--v--\r\n') });
      expect(response.json().execution.inputLanguage).toBe("et");
      await app.inject({ method: "POST", url: `/api/v1/executions/${response.json().execution.id}/speech`, payload: {} });
      expect(synthesize).toHaveBeenCalledExactlyOnceWith("Tallinn.", "et");
    } finally { await app.close(); }
  });
});
