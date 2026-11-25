import { hardwareCommand, configurationCommand } from "./domain/devices.js";
import { fallbackInputLanguage } from "./domain/language.js";
import { SpeechService, spokenReply } from "./services/speech.js";
import { installAuth, type AuthOptions } from "./auth.js";
import { Executions } from "./executions.js";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Assistant } from "./services/assistant.js";
import {
  DeviceSensors,
  sensorSnapshotSchema,
  type SensorSnapshot,
} from "./domain/sensors.js";
import { Control, settingsSchema } from "./control.js";

const textRequestSchema = z.object({
  text: z.string().min(1).max(1_000),
  sensors: sensorSnapshotSchema.optional(),
});

const allowedAudioTypes = new Set([
  "audio/wav",
  "audio/x-wav",
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/webm",
  "audio/flac",
]);

export interface BuildAppOptions {
  assistant: Assistant;
  speech?: SpeechService;
  auth?: AuthOptions;
  tls?: { key: string; cert: string };
  logger?: boolean;
  control?: Control;
  executions?: Executions;
  deviceSensors?: DeviceSensors;
}

async function sendPublicFile(
  reply: FastifyReply,
  filename: string,
  contentType: string,
): Promise<FastifyReply> {
  const contents = await readFile(
    new URL(`../public/${filename}`, import.meta.url),
  );
  return reply
    .header("Cache-Control", "no-store")
    .type(contentType)
    .send(contents);
}

export async function buildApp(
  options: BuildAppOptions,
): Promise<FastifyInstance> {
  const app = Fastify({
    ...(options.tls ? { https: options.tls } : {}),
    logger: options.logger
      ? {
          redact: [
            "req.headers.authorization",
            "req.headers.cookie",
            'res.headers["set-cookie"]',
          ],
        }
      : false,
  });
  if (options.auth) await installAuth(app, options.auth);
  const deviceSensors = options.deviceSensors ?? new DeviceSensors();
  const executions = options.executions ?? new Executions();
  const control = options.control ?? new Control();
  let savingSettings = false;
  let configurationExecutionId: string | undefined;
  app.addHook("onRequest", async (request, reply) => {
    if (
      request.url.startsWith("/admin") ||
      request.url.startsWith("/api/v1/admin")
    ) {
      const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
        request.ip,
      );
      const origin = request.headers.origin;
      const sameOrigin =
        !origin ||
        origin === `http://${request.headers.host}` ||
        origin === `https://${request.headers.host}`;
      if (
        !local ||
        !sameOrigin ||
        request.headers["sec-fetch-site"] === "cross-site"
      )
        return reply
          .status(403)
          .send({
            message: "Admin access requires localhost and the same origin.",
          });
    }
  });
  app.addHook("onResponse", async (request, reply) => {
    if (
      !["/api/v1/voice", "/api/v1/interpret-text"].includes(
        request.url.split("?", 1)[0]!,
      )
    )
      return;
    control.record({
      requestId: request.id,
      path: request.url,
      status: reply.statusCode,
      durationMs: Math.round(reply.elapsedTime),
    });
  });
  async function interpret(
    text: string,
    requestId: string,
    sensors?: SensorSnapshot,
  ) {
    const started = performance.now();
    const { decision, source } = await control.interpret(
      text,
      () =>
        sensors
          ? options.assistant.interpret(text, sensors)
          : options.assistant.interpret(text),
      options.assistant.provider,
    );
    control.record({
      requestId,
      source,
      ...(control.get().logTranscripts
        ? { transcript: text, ...decision }
        : { kind: decision.kind, command: decision.command }),
      interpretationMs: Math.round(performance.now() - started),
    });
    return {
      ...decision,
      inputLanguage: decision.inputLanguage ?? fallbackInputLanguage(text),
    };
  }
  app.get("/login", async (_request, reply) =>
    sendPublicFile(reply, "login.html", "text/html; charset=utf-8"),
  );
  app.get("/login.js", async (_request, reply) =>
    sendPublicFile(reply, "login.js", "text/javascript; charset=utf-8"),
  );
  app.get("/admin", async (_request, reply) =>
    sendPublicFile(reply, "admin.html", "text/html; charset=utf-8"),
  );
  app.get("/admin.js", async (_request, reply) =>
    sendPublicFile(reply, "admin.js", "text/javascript; charset=utf-8"),
  );
  app.get("/api/v1/admin/settings", async () => control.get());
  app.put("/api/v1/admin/settings", async (request, reply) => {
    const parsed = settingsSchema.safeParse(request.body);
    if (!parsed.success)
      return reply
        .status(400)
        .send({
          message: parsed.error.issues.map((i) => i.message).join("; "),
        });
    if (savingSettings || executions.busy())
      return reply
        .status(409)
        .send({
          message:
            "Wait for the current device operation to finish before saving settings.",
        });
    savingSettings = true;
    try {
      const previousConfiguration = configurationExecutionId
        ? executions.get(configurationExecutionId)
        : undefined;
      const retryConfiguration =
        previousConfiguration &&
        !["queued", "executing", "succeeded"].includes(
          previousConfiguration.status,
        );
      const changed =
        configurationCommand(control.get()) !==
          configurationCommand(parsed.data) || retryConfiguration;
      const saved = await control.save(parsed.data);
      if (changed) {
        const execution = executions.create(
          {
            kind: "DEVICE_COMMAND",
            command: "CONFIGURE_OUTPUTS",
            replyText: "Applying output configuration.",
          },
          configurationCommand(saved),
        )!;
        configurationExecutionId = execution.id;
        reply.header("X-Configuration-Execution", execution.id);
        control.record({ event: "configuration-queued", execution });
      }
      control.record({ event: "settings-saved" });
      return saved;
    } finally {
      savingSettings = false;
    }
  });
  app.get("/api/v1/admin/logs", async () => control.logs);
  app.delete("/api/v1/admin/logs", async () => {
    control.logs.splice(0);
    return { status: "ok" };
  });

  await app.register(multipart, {
    limits: {
      files: 1,
      fileSize: 2 * 1024 * 1024,
      fields: 4,
    },
  });

  app.get("/", async (_request, reply) =>
    sendPublicFile(reply, "index.html", "text/html; charset=utf-8"),
  );
  app.get("/styles.css", async (_request, reply) =>
    sendPublicFile(reply, "styles.css", "text/css; charset=utf-8"),
  );
  app.get("/app.js", async (_request, reply) =>
    sendPublicFile(reply, "app.js", "text/javascript; charset=utf-8"),
  );

  app.get("/health", async () => ({ status: "ok" }));

  // Explicit opt-in keeps the USB firmware and interpretation-only callers compatible.
  function withExecution(
    decision: Awaited<ReturnType<typeof interpret>>,
    execute: boolean,
  ) {
    if (savingSettings) throw new Error("DEVICE_BUSY");
    const wire = hardwareCommand(decision, control.get());
    const execution = execute ? executions.create(decision, wire) : undefined;
    return {
      ...decision,
      ...(wire ? { hardwareCommand: wire } : {}),
      ...(execution ? { execution } : {}),
    };
  }
  app.post("/api/v1/device/next", async (request, reply) => {
    const parsed = z
      .object({ sensors: sensorSnapshotSchema.nullable().optional() })
      .strict()
      .safeParse(request.body ?? {});
    if (!parsed.success)
      return reply
        .status(400)
        .send({ message: "Invalid device sensor snapshot." });
    if (parsed.data.sensors !== undefined)
      deviceSensors.update(parsed.data.sensors);
    return reply
      .header("Cache-Control", "no-store")
      .send({ execution: executions.claim() });
  });
  app.get<{ Params: { id: string } }>(
    "/api/v1/executions/:id",
    async (request, reply) => {
      const job = executions.get(request.params.id);
      return job
        ? reply.header("Cache-Control", "no-store").send(job)
        : reply
            .status(404)
            .send({
              message:
                "Execution not found; server may have restarted. Outcome unknown.",
            });
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/v1/executions/:id/speech",
    async (request, reply) => {
      const parsed = z
        .object({})
        .strict()
        .safeParse(request.body ?? {});
      if (!parsed.success)
        return reply
          .status(400)
          .send({
            message:
              "Speech language is selected from the original request; send an empty object.",
          });
      const job = executions.get(request.params.id);
      if (!job)
        return reply
          .status(404)
          .send({
            message: "Reply no longer available. Submit a new request.",
          });
      const language = job.inputLanguage ?? "et";
      const text = spokenReply(job, language);
      if (!text)
        return reply
          .status(409)
          .send({
            message:
              "Wait for the device execution result before playing its confirmation.",
          });
      if (!options.speech)
        return reply
          .status(503)
          .send({
            message: "Spoken replies are not configured on this server.",
          });
      try {
        const audio = await options.speech.speak(text, language);
        return reply
          .header("Cache-Control", "private, no-store")
          .type(audio.contentType)
          .send(audio.buffer);
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        if (code === "SPEECH_BUSY")
          return reply
            .status(429)
            .send({
              message: "Speech is busy. Try playing the reply again shortly.",
            });
        if (code === "SPEECH_TEXT_LIMIT")
          return reply
            .status(422)
            .send({
              message:
                "This reply is too long to speak. Read the text reply instead.",
            });
        request.log.warn(
          { event: "speech-failed" },
          "Speech generation failed",
        );
        return reply
          .status(502)
          .send({
            message:
              "Speech is unavailable. Your text reply and device result are still available. Try playing again.",
          });
      }
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/v1/device/results/:id",
    async (request, reply) => {
      const parsed = z
        .object({
          status: z.enum(["succeeded", "failed", "unknown"]),
          message: z.string().min(1).max(300),
        })
        .safeParse(request.body);
      if (!parsed.success)
        return reply.status(400).send({ message: "Invalid execution result." });
      if (
        !executions.complete(
          request.params.id,
          parsed.data.status,
          parsed.data.message,
        )
      )
        return reply
          .status(409)
          .send({
            message:
              "Execution is missing, expired or already has a different result.",
          });
      return { status: "ok" };
    },
  );

  app.post("/api/v1/interpret-text", async (request, reply) => {
    const parsed = textRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "INVALID_REQUEST",
        message:
          "Body must contain non-empty text and, if supplied, valid sensor readings no older than 10000 ms.",
      });
    }

    const decision = await interpret(
      parsed.data.text,
      request.id,
      parsed.data.sensors ??
        ((request.query as { execute?: string }).execute === "1"
          ? deviceSensors.get()
          : undefined),
    );
    return {
      transcript: parsed.data.text,
      ...withExecution(
        decision,
        (request.query as { execute?: string }).execute === "1",
      ),
    };
  });

  app.post("/api/v1/voice", async (request, reply) => {
    const part = await request.file();
    if (!part) {
      return reply.status(400).send({
        error: "AUDIO_REQUIRED",
        message: "Upload one audio file in the audio form field.",
      });
    }

    if (part.fieldname !== "audio") {
      return reply.status(400).send({
        error: "INVALID_AUDIO_FIELD",
        message: "The audio file must use the audio form field.",
      });
    }

    const audioType = part.mimetype.split(";", 1)[0] ?? part.mimetype;
    if (!allowedAudioTypes.has(audioType)) {
      return reply.status(415).send({
        error: "UNSUPPORTED_AUDIO_TYPE",
        message: `Unsupported audio type: ${part.mimetype}`,
      });
    }

    const buffer = await part.toBuffer();
    if (buffer.length === 0) {
      return reply.status(400).send({
        error: "EMPTY_AUDIO",
        message: "The uploaded audio file is empty.",
      });
    }

    const transcriptionStarted = performance.now();
    const transcript = await options.assistant.transcribe({
      buffer,
      filename: part.filename || "recording.wav",
      mimetype: audioType,
    });
    control.record({
      requestId: request.id,
      event: "transcription",
      transcriptionMs: Math.round(performance.now() - transcriptionStarted),
      audioBytes: buffer.length,
    });
    const decision = await interpret(
      transcript,
      request.id,
      (request.query as { execute?: string }).execute === "1"
        ? deviceSensors.get()
        : undefined,
    );

    return {
      transcript,
      ...withExecution(
        decision,
        (request.query as { execute?: string }).execute === "1",
      ),
    };
  });

  app.setErrorHandler((error, request, reply) => {
    if (request.url.split("?", 1)[0] === "/api/v1/session/login")
      return reply.status(400).send({ message: "Invalid login request." });
    if (error instanceof Error && error.message === "DEVICE_BUSY")
      return reply
        .status(409)
        .send({
          message:
            "ESP32 already has a pending command. Wait for its result before trying again.",
        });
    request.log.error(error);
    control.record({
      requestId: request.id,
      event: "error",
      errorType: error instanceof Error ? error.name : "UnknownError",
      message: "Request failed; check the server terminal for details.",
    });

    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "FST_REQ_FILE_TOO_LARGE"
    ) {
      return reply.status(413).send({
        error: "AUDIO_TOO_LARGE",
        message: "Audio files may be at most 2 MB.",
      });
    }

    return reply.status(502).send({
      error: "ASSISTANT_SERVICE_ERROR",
      message: "The assistant could not process the request.",
    });
  });

  return app;
}
