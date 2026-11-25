import { describe, expect, it, vi } from "vitest";
import OpenAI from "openai";
import type Groq from "groq-sdk";
import { GroqAssistant } from "../src/services/assistant.js";

const config = { GROQ_API_KEY: "speech-key", HOST: "localhost", PORT: 3000, GROQ_TRANSCRIPTION_MODEL: "whisper", GROQ_INTENT_MODEL: "groq-model", REASONING_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai/", REASONING_API_KEY: "gemini-key", REASONING_MODEL: "gemini-4-hydrogen", REASONING_EFFORT: "medium" as const };
const decision = { kind: "ANSWER", command: "NONE", replyText: "Tallinn." };
const completion = (content: string) => Response.json({ id: "test", object: "chat.completion", created: 1, model: config.REASONING_MODEL, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } });

describe("Gemini compatible endpoint", () => {
  it("uses the exact Gemini URL, accumulates usage and keeps transcription on Groq", async () => {
    const request = vi.fn().mockResolvedValueOnce(completion("NO_TOOL")).mockResolvedValueOnce(completion(JSON.stringify(decision)));
    const client = new OpenAI({ baseURL: config.REASONING_BASE_URL, apiKey: config.REASONING_API_KEY, fetch: request, maxRetries: 0 });
    const transcribe = vi.fn().mockResolvedValue({ text: "Hello" });
    const speech = { audio: { transcriptions: { create: transcribe } } } as unknown as Groq;
    const record = vi.fn();
    const ai = new GroqAssistant(config, speech, undefined, undefined, record, client);
    expect(await ai.interpret("Mis on Eesti pealinn?")).toEqual(decision);
    for (const [url, init] of request.mock.calls) {
      expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      const body = JSON.parse(init.body);
      expect(body.model).toBe("gemini-4-hydrogen");
      expect(body.reasoning_effort).toBe("medium");
    }
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 40, outputTokens: 10, totalTokens: 50, toolCalls: 0 }));
    expect(await ai.transcribe({ buffer: Buffer.from("audio"), filename: "voice.wav", mimetype: "audio/wav" })).toBe("Hello");
    expect(transcribe).toHaveBeenCalledWith(expect.objectContaining({ model: "whisper" }));
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe("reasoning fallback", () => {
  it.each([429, 503])("falls back to Groq on %s without executing hardware", async (status) => {
    const fail = vi.fn().mockRejectedValue({ status });
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: JSON.stringify(decision) } }] });
    const groq = { chat: { completions: { create } } } as unknown as Groq;
    const primary = { chat: { completions: { create: fail } } } as unknown as Groq;
    const record = vi.fn();
    const ai = new GroqAssistant({ ...config, REASONING_FALLBACK_TO_GROQ: true }, groq, undefined, undefined, record, primary);
    expect(await ai.interpret("Capital of Estonia?")).toEqual(decision);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]![0].model).toBe("groq-model");
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ model: "groq-model", fallbackFrom: "gemini-4-hydrogen" }));
  });
  it("does not hide authentication errors with a fallback", async () => {
    const fail = vi.fn().mockRejectedValue({ status: 401 });
    const primary = { chat: { completions: { create: fail } } } as unknown as Groq;
    const ai = new GroqAssistant({ ...config, REASONING_FALLBACK_TO_GROQ: true }, undefined, undefined, undefined, undefined, primary);
    await expect(ai.interpret("Hello")).rejects.toEqual({ status: 401 });
  });
});
