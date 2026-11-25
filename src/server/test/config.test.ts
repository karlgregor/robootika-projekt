import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
describe("reasoning configuration", () => {
  it("keeps Groq defaults when an unused reasoning key is staged", () => {
    const config = loadConfig({ GROQ_API_KEY: "groq", REASONING_API_KEY: "staged" });
    expect(config.REASONING_BASE_URL).toBeUndefined();
  });
  it("rejects partial provider settings", () => {
    expect(() => loadConfig({ GROQ_API_KEY: "groq", REASONING_BASE_URL: "https://provider.example/v1" })).toThrow("together");
  });
  it("accepts the configured Responses provider", () => {
    const config = loadConfig({ GROQ_API_KEY: "groq", REASONING_BASE_URL: "https://agentrouter.org/v1", REASONING_API_KEY: "reasoning", REASONING_MODEL: "gpt-6.1-sol", REASONING_API: "responses", REASONING_EFFORT: "high" });
    expect(config.REASONING_API).toBe("responses");
    expect(config.REASONING_EFFORT).toBe("high");
  });
});
