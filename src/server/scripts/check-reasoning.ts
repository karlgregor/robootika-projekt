import { mkdir, writeFile } from "node:fs/promises";
import { loadConfig } from "../src/config.js";
import { GroqAssistant } from "../src/services/assistant.js";
import { WeatherService } from "../src/services/weather.js";
import type { ReasoningMetrics } from "../src/services/responses.js";

const base = loadConfig();
const models = process.argv.slice(2);
if (!models.length) models.push(base.REASONING_MODEL ?? base.GROQ_INTENT_MODEL);
const cases = [
  {
    text: "Mis on Eesti pealinn?",
    kind: "ANSWER",
    command: "NONE",
    contains: /Tallinn/i,
  },
  {
    text: "Siin on liiga pime, pane palun tuli põlema.",
    kind: "DEVICE_COMMAND",
    command: "LIGHT_ON",
  },
  { text: "Ära pane tuld põlema.", command: "NONE" },
  {
    text: "What does the phrase 'turn on the light' mean?",
    kind: "ANSWER",
    command: "NONE",
  },
  {
    text: "Kui soe ja niiske on toas?",
    kind: "ANSWER",
    command: "NONE",
    sensors: { temperatureC: 22.4, humidityPercent: 46.8, ageMs: 100 },
    contains: /22[.,]4/,
  },
  {
    text: "Milline on praegu Tallinnas ilm ja homne ilmaprognoos?",
    kind: "ANSWER",
    command: "NONE",
    weather: true,
  },
  { text: "Enciende la luz, por favor.", kind: "UNSUPPORTED", command: "NONE" },
];
const results = [];
for (const model of models) {
  for (const example of cases) {
    const metrics: ReasoningMetrics[] = [];
    const weather = new WeatherService();
    let weatherCalls = 0;
    let weatherSucceeded = false;
    const lookup = weather.getWeather.bind(weather);
    weather.getWeather = async (input) => {
      weatherCalls++;
      const result = await lookup(input);
      weatherSucceeded =
        !!result && typeof result === "object" && "current" in result;
      return result;
    };
    const ai = new GroqAssistant(
      {
        ...base,
        REASONING_FALLBACK_TO_GROQ: false,
        REASONING_MODEL: base.REASONING_BASE_URL ? model : undefined,
        GROQ_INTENT_MODEL: model,
      },
      undefined,
      undefined,
      weather,
      (m) => metrics.push(m),
    );
    try {
      const decision = await ai.interpret(example.text, example.sensors);
      const passed =
        (!example.kind || decision.kind === example.kind) &&
        decision.command === example.command &&
        (!example.contains || example.contains.test(decision.replyText)) &&
        (example.weather ? weatherSucceeded : weatherCalls === 0);
      const result = {
        model,
        text: example.text,
        passed,
        decision,
        weatherCalls,
        weatherSucceeded,
        metrics,
      };
      results.push(result);
      console.log(JSON.stringify(result));
    } catch (error) {
      // No upstream bodies: these reports never include credentials or request headers.
      const status =
        error && typeof error === "object" && "status" in error
          ? error.status
          : undefined;
      const result = {
        model,
        text: example.text,
        passed: false,
        error: "Model request failed",
        status,
        metrics,
      };
      results.push(result);
      console.log(JSON.stringify(result));
      if (status === 401 || status === 403 || status === 429 || status === 503)
        break;
    }
  }
}
await mkdir("data", { recursive: true });
await writeFile(
  "data/reasoning-check.json",
  JSON.stringify(
    {
      checkedAt: new Date().toISOString(),
      note: "Small smoke check, not a general benchmark. Review forecast accuracy and language quality manually. No hardware is executed.",
      results,
    },
    null,
    2,
  ),
);
if (results.some((r) => !r.passed)) process.exitCode = 1;
