import { z } from "zod";
import type { AppConfig } from "../config.js";
import {
  decisionJsonSchema,
  intentDecisionSchema,
  type IntentDecision,
} from "../domain/commands.js";
import { WeatherService, weatherTool } from "./weather.js";

const outputItem = z.object({ type: z.string() }).passthrough();
const responseSchema = z.object({
  status: z.string().optional(),
  output: z.array(outputItem),
  usage: z
    .object({
      input_tokens: z.number(),
      output_tokens: z.number(),
      total_tokens: z.number(),
    })
    .optional(),
});
const functionCallSchema = z.object({
  type: z.literal("function_call"),
  call_id: z.string(),
  name: z.string(),
  arguments: z.string(),
});
const messageSchema = z.object({
  type: z.literal("message"),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});
export type ReasoningMetrics = {
  fallbackFrom?: string;
  model: string;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  toolCalls: number;
};

export class ResponsesReasoner {
  constructor(
    private readonly config: AppConfig,
    private readonly weather: WeatherService,
    private readonly record?: (metrics: ReasoningMetrics) => void,
    private readonly request: typeof fetch = fetch,
  ) {}

  async interpret(
    instructions: string,
    text: string,
    schema: ReturnType<typeof decisionJsonSchema> = decisionJsonSchema(),
  ): Promise<IntentDecision> {
    const started = performance.now();
    const input: unknown[] = [{ role: "user", content: text }];
    let inputTokens = 0,
      outputTokens = 0,
      totalTokens = 0,
      toolCalls = 0;
    try {
      for (let round = 0; round < 3; round++) {
        const response = await this.request(
          this.config.REASONING_BASE_URL!.replace(/\/$/, "") + "/responses",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${this.config.REASONING_API_KEY}`,
              "Content-Type": "application/json",
            },
            signal: AbortSignal.timeout(60_000),
            body: JSON.stringify({
              model: this.config.REASONING_MODEL,
              instructions,
              input,
              store: false,
              reasoning: { effort: this.config.REASONING_EFFORT ?? "medium" },
              text: {
                format: {
                  type: "json_schema",
                  name: "home_assistant_intent",
                  strict: true,
                  schema,
                },
              },
              tools: [
                { type: "function", ...weatherTool.function, strict: true },
              ],
              tool_choice: round < 2 ? "auto" : "none",
            }),
          },
        );
        // Never include upstream bodies or authorization headers in errors/logs.
        if (!response.ok)
          throw new Error(`Reasoning provider HTTP ${response.status}`);
        const result = responseSchema.parse(await response.json());
        if (result.usage) {
          inputTokens += result.usage.input_tokens;
          outputTokens += result.usage.output_tokens;
          totalTokens += result.usage.total_tokens;
        }
        if (result.status && result.status !== "completed")
          throw new Error("Reasoning response did not complete");
        const calls = result.output
          .filter((item) => item.type === "function_call")
          .map((item) => functionCallSchema.parse(item));
        if (!calls.length) {
          const content = result.output
            .filter((item) => item.type === "message")
            .flatMap((item) => messageSchema.parse(item).content)
            .filter((part) => part.type === "output_text")
            .map((part) => part.text ?? "")
            .join("");
          return intentDecisionSchema.parse(JSON.parse(content));
        }
        if (round === 2 || calls.length > 3)
          throw new Error("Reasoning tool limit exceeded");
        // Preserve reasoning items along with calls when continuing a Responses turn.
        input.push(...result.output);
        for (const call of calls) {
          toolCalls++;
          let output: unknown;
          try {
            output =
              call.name === "get_weather"
                ? await this.weather.getWeather(JSON.parse(call.arguments))
                : { error: "Unknown tool" };
          } catch {
            output = {
              error:
                "Current weather could not be retrieved. Explain the failure; do not invent a forecast.",
            };
          }
          input.push({
            type: "function_call_output",
            call_id: call.call_id,
            output: JSON.stringify(output),
          });
        }
      }
      throw new Error("Reasoning tool limit exceeded");
    } finally {
      this.record?.({
        model: this.config.REASONING_MODEL!,
        durationMs: Math.round(performance.now() - started),
        inputTokens,
        outputTokens,
        totalTokens,
        toolCalls,
      });
    }
  }
}
