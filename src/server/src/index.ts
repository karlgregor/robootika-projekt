import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Control } from "./control.js";
import { GroqAssistant } from "./services/assistant.js";
import { ElevenSpeech } from "./services/eleven-speech.js";
import { SpeechService } from "./services/speech.js";

async function start(): Promise<void> {
  const config = loadConfig();
  if (
    !config.PUBLIC_ORIGIN ||
    !config.PHONE_PASSWORD_HASH ||
    !config.DEVICE_API_TOKEN
  )
    throw new Error(
      "Authentication setup required: set PUBLIC_ORIGIN, PHONE_PASSWORD_HASH and DEVICE_API_TOKEN. See README.",
    );
  const control = new Control(
    fileURLToPath(new URL("../data/settings.json", import.meta.url)),
  );
  await control.load();
  const assistant = new GroqAssistant(
    config,
    undefined,
    () => control.get(),
    undefined,
    (metrics) => control.record({ event: "reasoning", ...metrics }),
    undefined,
    (metrics) => control.record({ event: "speech-provider", ...metrics }),
  );
  const tlsConfiguration = [
    config.DEVICE_ORIGIN,
    config.TLS_CERT_FILE,
    config.TLS_KEY_FILE,
  ];
  if (tlsConfiguration.some(Boolean) && !tlsConfiguration.every(Boolean))
    throw new Error(
      "Set DEVICE_ORIGIN, TLS_CERT_FILE and TLS_KEY_FILE together",
    );
  const tls =
    config.TLS_CERT_FILE && config.TLS_KEY_FILE
      ? {
          cert: await readFile(config.TLS_CERT_FILE, "utf8"),
          key: await readFile(config.TLS_KEY_FILE, "utf8"),
        }
      : undefined;
  const speech = config.ELEVENLABS_API_KEY
    ? new SpeechService(
        new ElevenSpeech(config.ELEVENLABS_API_KEY, config.ELEVENLABS_VOICE_ID),
      )
    : undefined;
  const app = await buildApp({
    assistant,
    ...(speech ? { speech } : {}),
    control,
    logger: true,
    ...(tls ? { tls } : {}),
    auth: {
      publicOrigin: config.PUBLIC_ORIGIN,
      passwordHash: config.PHONE_PASSWORD_HASH,
      deviceToken: config.DEVICE_API_TOKEN,
      ...(config.DEVICE_ORIGIN ? { deviceOrigin: config.DEVICE_ORIGIN } : {}),
    },
  });

  const tunnelServer = tls
    ? createServer((request, reply) => app.routing(request, reply))
    : undefined;
  const close = async (signal: string): Promise<void> => {
    app.log.info({ signal }, "Shutting down");
    if (tunnelServer)
      await new Promise<void>((resolve, reject) =>
        tunnelServer.close((error) => (error ? reject(error) : resolve())),
      );
    await app.close();
    process.exit(0);
  };

  process.once("SIGINT", () => void close("SIGINT"));
  process.once("SIGTERM", () => void close("SIGTERM"));

  await app.listen({
    host: config.HOST,
    port: config.DEVICE_ORIGIN
      ? Number(new URL(config.DEVICE_ORIGIN).port || 443)
      : config.PORT,
  });
  if (tunnelServer)
    await new Promise<void>((resolve, reject) => {
      tunnelServer.once("error", reject);
      tunnelServer.listen(config.PORT, "127.0.0.1", resolve);
    });
}

start().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
