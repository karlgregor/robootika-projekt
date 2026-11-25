import "dotenv/config";
import { z } from "zod";

const configSchema = z.object({
  ELEVENLABS_API_KEY: z.string().min(1).optional(),
  ELEVENLABS_VOICE_ID: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,100}$/)
    .optional(),
  QWENCLOUD_API_KEY: z.string().min(1).optional(),
  QWEN_ASR_FALLBACK_ENABLED: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  QWEN_ASR_MODEL: z.string().min(1).optional(),
  GROQ_API_KEY: z.string().min(1, "GROQ_API_KEY is required"),
  REASONING_FAST_MODE: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  REASONING_FALLBACK_TO_GROQ: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  REASONING_API: z.enum(["chat", "responses"]).optional(),
  REASONING_EFFORT: z.enum(["low", "medium", "high"]).optional(),
  REASONING_BASE_URL: z.url().optional(),
  REASONING_API_KEY: z.string().min(1).optional(),
  REASONING_MODEL: z.string().min(1).optional(),
  DEVICE_ORIGIN: z.url().optional(),
  TLS_CERT_FILE: z.string().optional(),
  TLS_KEY_FILE: z.string().optional(),
  PUBLIC_ORIGIN: z.url().optional(),
  PHONE_PASSWORD_HASH: z.string().optional(),
  DEVICE_API_TOKEN: z.string().optional(),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  GROQ_TRANSCRIPTION_MODEL: z.string().default("whisper-large-v3"),
  GROQ_TRANSCRIPTION_LANGUAGE: z.enum(["auto", "et", "en"]).optional(),
  GROQ_INTENT_MODEL: z.string().default("openai/gpt-oss-20b"),
});

export type AppConfig = z.infer<typeof configSchema>;

export function loadConfig(
  environment: NodeJS.ProcessEnv = process.env,
): AppConfig {
  const config = configSchema.parse(environment);
  if (config.QWEN_ASR_FALLBACK_ENABLED && !config.QWENCLOUD_API_KEY)
    throw new Error(
      "QWENCLOUD_API_KEY is required when Qwen speech fallback is enabled",
    );
  const reasoning = [
    config.REASONING_BASE_URL,
    config.REASONING_API_KEY,
    config.REASONING_MODEL,
  ];
  if (
    (config.REASONING_BASE_URL || config.REASONING_MODEL) &&
    !reasoning.every(Boolean)
  ) {
    throw new Error(
      "Set REASONING_BASE_URL, REASONING_API_KEY and REASONING_MODEL together",
    );
  }
  return config;
}
