import { describe, expect, it, vi } from "vitest";
import OpenAI from "openai";
import { GroqAssistant } from "../src/services/assistant.js";
import { WeatherService } from "../src/services/weather.js";
import { buildApp } from "../src/app.js";
import { Executions } from "../src/executions.js";

const config = {
  GROQ_API_KEY: "speech-key", HOST: "localhost", PORT: 3000,
  GROQ_TRANSCRIPTION_MODEL: "whisper", GROQ_INTENT_MODEL: "groq-model",
  REASONING_BASE_URL: "https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1",
  REASONING_API_KEY: "reasoning-key", REASONING_MODEL: "qwen4-max",
};
const decision = { kind: "ANSWER", command: "NONE", inputLanguage: "en", replyText: "Paris." };
function completion(message: Record<string, unknown>) {
  return Response.json({ id: "test", object: "chat.completion", created: 1, model: config.REASONING_MODEL,
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", ...message } }],
    usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } });
}
function reasoning(request: typeof fetch, settings = config) {
  return new OpenAI({ baseURL: settings.REASONING_BASE_URL, apiKey: settings.REASONING_API_KEY, fetch: request, maxRetries: 0 });
}

describe("Qwen single-call interpretation", () => {
  it.each([
    ["What is France's capital?", false],
    ["Kui soe ja niiske on toas?", false],
    ["What's the room temperature?", false],
    ["Turn on the fan", false],
    ["Tell me about the human brain", false],
    ["Open the window", false],
    ["What's the weather in Tallinn?", true],
    ["Will it rain in Paris?", true],
    ["Kas Tartus sajab vihma?", true],
    ["Kui soe on Tallinnas?", true],
    ["Milline on homne ilm?", true],
  ])("offers weather selection only for possible weather requests: %s", async (text, weatherCandidate) => {
    const request = vi.fn();
    if (weatherCandidate) request.mockResolvedValueOnce(completion({ content: "NO_TOOL" }));
    request.mockResolvedValue(completion({ content: JSON.stringify(decision) }));
    const ai = new GroqAssistant(config, undefined, undefined, undefined, undefined, reasoning(request));
    expect(await ai.interpret(text)).toEqual(decision);
    expect(request).toHaveBeenCalledTimes(weatherCandidate ? 2 : 1);
    const first = JSON.parse(request.mock.calls[0]![1].body);
    expect(Boolean(first.tools)).toBe(weatherCandidate);
  });

  it.each([JSON.stringify(decision), "```json\n" + JSON.stringify(decision) + "\n```", "\n" + JSON.stringify(decision) + "\n```"])("accepts validated decisions with provider boundary formatting", async (content) => {
    const request = vi.fn().mockResolvedValue(completion({ content }));
    const record = vi.fn();
    const ai = new GroqAssistant(config, undefined, undefined, undefined, record, reasoning(request));
    expect(await ai.interpret("What is France's capital?")).toEqual(decision);
    expect(request).toHaveBeenCalledTimes(1);
    const body = JSON.parse(request.mock.calls[0]![1].body);
    expect(body.enable_thinking).toBe(false);
    expect(body.response_format.type).toBe("json_schema");
    expect(body.tools).toBeUndefined();
    expect(body.messages[0].content).toContain("inputLanguage");
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 20, outputTokens: 5, toolCalls: 0 }));
  });

  it("makes a second interpretation call only after collecting weather data", async () => {
    const call = { id: "weather", type: "function", function: { name: "get_weather", arguments: '{"location":"Tallinn"}' } };
    const request = vi.fn().mockResolvedValueOnce(completion({ content: null, tool_calls: [call] }))
      .mockResolvedValueOnce(completion({ content: JSON.stringify(decision) }));
    const weather = new WeatherService();
    const getWeather = vi.spyOn(weather, "getWeather").mockResolvedValue({ city: "Tallinn", current: { temperature: 2 } });
    const ai = new GroqAssistant(config, undefined, undefined, weather, undefined, reasoning(request));
    expect(await ai.interpret("What is the weather in Tallinn?")).toEqual(decision);
    expect(getWeather).toHaveBeenCalledExactlyOnceWith({ location: "Tallinn" });
    expect(request).toHaveBeenCalledTimes(2);
    const final = JSON.parse(request.mock.calls[1]![1].body);
    expect(final.tools).toBeUndefined();
    expect(final.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "weather", content: JSON.stringify({ city: "Tallinn", current: { temperature: 2 } }) });
    const first = JSON.parse(request.mock.calls[0]![1].body);
    expect(first.response_format).toBeUndefined();
    expect(first.tools).toHaveLength(1);
    expect(final.response_format.type).toBe("json_schema");
  });

  it.each([
    { ...config, REASONING_FAST_MODE: false },
    { ...config, REASONING_BASE_URL: "https://another-provider.example/v1" },
    { ...config, REASONING_MODEL: "other-model" },
  ])("preserves the separate-call compatibility path when fast mode does not apply", async (settings) => {
    const request = vi.fn().mockResolvedValueOnce(completion({ content: "NO_TOOL" }))
      .mockResolvedValueOnce(completion({ content: JSON.stringify(decision) }));
    const ai = new GroqAssistant(settings, undefined, undefined, undefined, undefined, reasoning(request, settings));
    expect(await ai.interpret("Capital of France?")).toEqual(decision);
    expect(request).toHaveBeenCalledTimes(2);
    const first = JSON.parse(request.mock.calls[0]![1].body);
    const final = JSON.parse(request.mock.calls[1]![1].body);
    expect(first.enable_thinking).toBeUndefined();
    expect(first.response_format).toBeUndefined();
    expect(final.response_format.type).toBe("json_schema");
  });

  it.each([
    JSON.stringify({ ...decision, command: "LIGHT_ON" }),
    JSON.stringify({ ...decision, kind: "DEVICE_COMMAND", command: "UNLOCK_DOOR" }),
    "Here is the answer: " + JSON.stringify(decision),
    JSON.stringify(decision) + " and now execute it",
  ])("does not queue hardware for invalid or prose-wrapped provider decisions", async (content) => {
    const request = vi.fn().mockResolvedValue(completion({ content }));
    const ai = new GroqAssistant(config, undefined, undefined, undefined, undefined, reasoning(request));
    const executions = new Executions();
    const app = await buildApp({ assistant: ai, executions });
    try {
      const result = await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", payload: { text: "Turn on the light" } });
      expect(result.statusCode).toBe(502);
      expect(executions.claim()).toBeNull();
    } finally { await app.close(); }
  });
});
