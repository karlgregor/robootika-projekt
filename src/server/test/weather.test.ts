import { describe, expect, it, vi } from "vitest";
import type Groq from "groq-sdk";
import { WeatherService } from "../src/services/weather.js";
import { GroqAssistant } from "../src/services/assistant.js";

const config = { GROQ_API_KEY: "test", HOST: "localhost", PORT: 3000, GROQ_INTENT_MODEL: "test", GROQ_TRANSCRIPTION_MODEL: "test" };
const answer = { kind: "ANSWER", command: "NONE", replyText: "Open-Meteo forecasts rain in Tallinn." };
const toolCall = { id: "weather-1", type: "function", function: { name: "get_weather", arguments: '{"location":"Tallinn"}' } };

describe("live weather", () => {
  it("geocodes a city and fetches dated current and forecast values", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ results: [{ name: "Tallinn", country: "Estonia", latitude: 59.44, longitude: 24.75 }] }))
      .mockResolvedValueOnce(Response.json({ current: { time: "2026-11-25T15:00", temperature_2m: 4 }, current_units: { temperature_2m: "°C" }, daily: { time: ["2026-11-25"], temperature_2m_max: [5] }, daily_units: { temperature_2m_max: "°C" } }));
    const result = await new WeatherService(request).getWeather({ location: "Tallinn" });
    expect(result).toMatchObject({ source: "Open-Meteo", location: { name: "Tallinn" }, current: { temperature_2m: 4 } });
    expect(request.mock.calls[1]![0].searchParams.get("latitude")).toBe("59.44");
    expect(request.mock.calls[1]![0].searchParams.get("timezone")).toBe("auto");
  });
  it("does not request forecasts for unresolved locations", async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ results: [] }));
    expect(await new WeatherService(request).getWeather({ location: "unknown" })).toHaveProperty("error");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("fails on upstream errors and malformed arguments", async () => {
    const request = vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 }));
    const weather = new WeatherService(request);
    await expect(weather.getWeather({ location: "Tallinn" })).rejects.toThrow();
    await expect(weather.getWeather({ location: "" })).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])("returns tool data or a failure to the model before answering (failure=%s)", async (failure) => {
    const create = vi.fn()
      .mockResolvedValueOnce({ choices: [{ message: { role: "assistant", content: null, tool_calls: [toolCall] } }] })
      .mockResolvedValue({ choices: [{ message: { content: JSON.stringify(answer) } }] });
    const weather = new WeatherService();
    const lookup = vi.spyOn(weather, "getWeather");
    if (failure) lookup.mockRejectedValue(new Error("timeout"));
    else lookup.mockResolvedValue({ temperature: 4, source: "Open-Meteo" });
    const ai = new GroqAssistant(config, { chat: { completions: { create } } } as unknown as Groq, undefined, weather);
    expect(await ai.interpret("Weather in Tallinn?")).toEqual(answer);
    expect(lookup).toHaveBeenCalledWith({ location: "Tallinn" });
    for (const [body] of create.mock.calls) {
      expect(Boolean(body.tools) && Boolean(body.response_format)).toBe(false);
    }
    const result = create.mock.calls[1]![0].messages.find((m: { role: string }) => m.role === "tool");
    expect(result.tool_call_id).toBe("weather-1");
    expect(JSON.parse(result.content)).toMatchObject(failure ? { error: expect.any(String) } : { temperature: 4 });
  });
  it("separates tool selection from intent instructions for ordinary questions", async () => {
    const create = vi.fn()
      .mockResolvedValueOnce({ choices: [{ message: { content: "NO_TOOL" } }] })
      .mockResolvedValueOnce({ choices: [{ message: { content: JSON.stringify(answer) } }] });
    const weather = new WeatherService();
    const lookup = vi.spyOn(weather, "getWeather");
    const ai = new GroqAssistant(config, { chat: { completions: { create } } } as unknown as Groq, undefined, weather);
    await ai.interpret("Mis on Eesti pealinn?");
    expect(create.mock.calls[0]![0].messages[0].content).toContain("Select read-only tools only");
    expect(create.mock.calls[0]![0].messages[0].content).not.toContain("DEVICE_COMMAND");
    expect(create.mock.calls[1]![0].messages[0].content).toContain("DEVICE_COMMAND");
    expect(create.mock.calls[1]![0].tools).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
  });
  it("bounds repeated tool calls", async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { role: "assistant", tool_calls: [toolCall] } }] });
    const weather = new WeatherService();
    vi.spyOn(weather, "getWeather").mockResolvedValue({ temperature: 4 });
    const ai = new GroqAssistant(config, { chat: { completions: { create } } } as unknown as Groq, undefined, weather);
    await expect(ai.interpret("Weather?")).rejects.toThrow("tool limit");
    expect(create).toHaveBeenCalledTimes(2);
  });
});
