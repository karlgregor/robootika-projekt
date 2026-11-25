import { describe, it, expect, vi } from "vitest";
import { ResponsesReasoner } from "../src/services/responses.js";
import { WeatherService } from "../src/services/weather.js";
const config = { GROQ_API_KEY: "groq", HOST: "localhost", PORT: 3000, GROQ_TRANSCRIPTION_MODEL: "whisper", GROQ_INTENT_MODEL: "groq-model", REASONING_BASE_URL: "https://provider.example/v1", REASONING_API_KEY: "private-key", REASONING_MODEL: "reasoning-model" };
const decision = { kind: "ANSWER", command: "NONE", replyText: "Forecast from Open-Meteo." };
const final = () => Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(decision) }] }], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } });
describe("Responses reasoning", () => {
  it("continues function calls with their IDs and reasoning items, records cumulative usage", async () => {
    const reasoning = { type: "reasoning", id: "reasoning-1", summary: [] };
    const request = vi.fn().mockResolvedValueOnce(Response.json({ status: "completed", output: [reasoning, { type: "function_call", call_id: "call-1", name: "get_weather", arguments: '{"location":"Tallinn"}' }], usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 } })).mockResolvedValueOnce(final());
    const weather = new WeatherService();
    vi.spyOn(weather, "getWeather").mockResolvedValue({ temperature: 4 });
    const record = vi.fn();
    expect(await new ResponsesReasoner(config, weather, record, request).interpret("instructions", "Tallinn weather?")).toEqual(decision);
    const body = JSON.parse(request.mock.calls[1]![1].body);
    expect(body.input).toContainEqual(reasoning);
    expect(body.input).toContainEqual({ type: "function_call_output", call_id: "call-1", output: '{"temperature":4}' });
    expect(body.store).toBe(false);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 30, outputTokens: 15, totalTokens: 45, toolCalls: 1 }));
  });
  it("never exposes upstream error bodies in errors", async () => {
    const request = vi.fn().mockResolvedValue(new Response("private-key", { status: 401 }));
    await expect(new ResponsesReasoner(config, new WeatherService(), undefined, request).interpret("rules", "Hi")).rejects.toThrow("Reasoning provider HTTP 401");
  });
  it("rejects incomplete responses and invalid hardware decisions", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ status: "incomplete", output: [] })).mockResolvedValueOnce(Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: '{"kind":"ANSWER","command":"LIGHT_ON","replyText":"done"}' }] }] }));
    const ai = new ResponsesReasoner(config, new WeatherService(), undefined, request);
    await expect(ai.interpret("rules", "Hi")).rejects.toThrow("did not complete");
    await expect(ai.interpret("rules", "Hi")).rejects.toThrow();
  });
});
