import { describe, expect, it, vi } from "vitest";
import { SpeechService, spokenReply } from "../src/services/speech.js";
import { ElevenSpeech } from "../src/services/eleven-speech.js";
import { Executions, type Execution } from "../src/executions.js";
import { buildApp } from "../src/app.js";
import { scryptSync } from "node:crypto";
const job: Execution = { id: "job", task: "command", kind: "DEVICE_COMMAND", command: "LIGHT_ON", replyText: "The light is already on!", status: "queued", message: "", deadline: 0 };
const audio = { buffer: Buffer.from("test-mp3"), contentType: "audio/mpeg" };

describe("safe spoken replies", () => {
  it("withholds pending command speech and never repeats a model's unconfirmed success", () => {
    expect(spokenReply(job, "en")).toBeUndefined();
    expect(spokenReply({ ...job, status: "executing" }, "et")).toBeUndefined();
    expect(spokenReply({ ...job, status: "succeeded" }, "en")).toBe("The light is on.");
    expect(spokenReply({ ...job, status: "unknown" }, "en")).toContain("state is unknown");
    expect(spokenReply({ ...job, status: "expired" }, "et")).toContain("ei saadetud");
    expect(spokenReply({ ...job, status: "failed" }, "en")).not.toContain("light is");
    expect(spokenReply({ ...job, task: "display", kind: "ANSWER", command: "NONE", status: "expired", replyText: "Paris." }, "en")).toBe("Paris.");
  });
  it("deduplicates in-flight work, caches by language and expires cached speech", async () => {
    let now = 0;
    const synthesize = vi.fn().mockResolvedValue(audio);
    const service = new SpeechService({ synthesize }, () => now);
    await Promise.all([service.speak("Hello", "en"), service.speak("Hello", "en")]);
    expect(synthesize).toHaveBeenCalledTimes(1);
    await service.speak("Hello", "en");
    expect(synthesize).toHaveBeenCalledTimes(1);
    await service.speak("Hello", "et");
    expect(synthesize).toHaveBeenCalledTimes(2);
    now = 300_001; await service.speak("Hello", "en");
    expect(synthesize).toHaveBeenCalledTimes(3);
  });
  it("bounds concurrent work and recovers from failed synthesis", async () => {
    let resolve!: (value: typeof audio) => void;
    const pending = new Promise<typeof audio>((r) => { resolve = r; });
    const service = new SpeechService({ synthesize: () => pending });
    const first = service.speak("First", "en"); const second = service.speak("Second", "en");
    await expect(service.speak("Third", "en")).rejects.toThrow("SPEECH_BUSY");
    resolve(audio); await Promise.all([first, second]);
    const synthesize = vi.fn().mockRejectedValueOnce(new Error("provider failed")).mockResolvedValue(audio);
    const recovering = new SpeechService({ synthesize });
    await expect(recovering.speak("Hello", "en")).rejects.toThrow();
    await expect(recovering.speak("Hello", "en")).resolves.toEqual(audio);
    await expect(recovering.speak("x".repeat(2001), "en")).rejects.toThrow("SPEECH_TEXT_LIMIT");
  });
  it("sends plain text with explicit Estonian/English language codes and never exposes provider errors", async () => {
    const fetcher = vi.fn().mockImplementation(async () => new Response(audio.buffer, { headers: { "content-type": "audio/mpeg" } }));
    const engine = new ElevenSpeech("private-key", "JBFqnCBsd6RMkjVDRZzb", fetcher);
    expect(await engine.synthesize('Tere <voice> & "test"', "et")).toEqual(audio);
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128");
    expect(JSON.parse(options.body)).toEqual({ text: 'Tere <voice> & "test"', model_id: "eleven_v3", language_code: "et" });
    expect(options.headers["xi-api-key"]).toBe("private-key");
    await engine.synthesize("Hello", "en");
    expect(JSON.parse(fetcher.mock.calls[1]![1].body).language_code).toBe("en");
    fetcher.mockResolvedValueOnce(new Response("private upstream error", { status: 429 }));
    await expect(engine.synthesize("Hello", "en")).rejects.toThrow("ELEVEN_SPEECH_FAILED");
    expect(() => new ElevenSpeech("key", "evil.example/path")).toThrow();
  });
  it("authenticates audio access, blocks pending confirmations and returns cached MP3 without executing commands", async () => {
    const salt = "0123456789abcdef0123456789abcdef"; const password = "test phone password 123";
    const auth = { publicOrigin: "https://control.example", deviceToken: "a".repeat(64), passwordHash: `${salt}:${scryptSync(password, salt, 64).toString("hex")}` };
    const executions = new Executions(); const command = executions.create({ kind: "DEVICE_COMMAND", command: "LIGHT_ON", replyText: "On!", inputLanguage: "en" })!;
    const synthesize = vi.fn().mockResolvedValue(audio);
    const app = await buildApp({ assistant: { transcribe: vi.fn(), interpret: vi.fn() }, executions, speech: new SpeechService({ synthesize }), auth });
    const url = `/api/v1/executions/${command.id}/speech`;
    const headers = { host: "control.example", origin: auth.publicOrigin };
    try {
      expect((await app.inject({ method: "POST", url, headers, payload: {} })).statusCode).toBe(401);
      const login = await app.inject({ method: "POST", url: "/api/v1/session/login", headers, payload: { password } });
      const session = { ...headers, cookie: login.headers["set-cookie"]!.toString().split(";", 1)[0]! };
      expect((await app.inject({ method: "POST", url, headers: session, payload: {} })).statusCode).toBe(409);
      expect(synthesize).not.toHaveBeenCalled();
      executions.claim(); executions.complete(command.id, "unknown", "No acknowledgement");
      const response = await app.inject({ method: "POST", url, headers: session, payload: {} });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe("audio/mpeg");
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.rawPayload).toEqual(audio.buffer);
      expect(synthesize.mock.calls[0]![0]).toContain("state is unknown");
      expect(executions.claim()).toBeNull();
      expect((await app.inject({ method: "POST", url, headers: session, payload: { language: "en", text: "fake success" } })).statusCode).toBe(400);
      expect((await app.inject({ method: "POST", url, headers: { ...session, origin: "https://evil.example" }, payload: {} })).statusCode).toBe(403);
    } finally { await app.close(); }
  });
  it("keeps device results intact when TTS fails and handles unavailable speech configuration", async () => {
    const executions = new Executions();
    const reply = executions.create({ kind: "ANSWER", command: "NONE", replyText: "Hello" })!;
    const assistant = { transcribe: vi.fn(), interpret: vi.fn() };
    const app = await buildApp({ assistant, executions, speech: new SpeechService({ synthesize: async () => { throw new Error("private account error"); } }) });
    const disabled = await buildApp({ assistant, executions });
    try {
      const url = `/api/v1/executions/${reply.id}/speech`;
      const failed = await app.inject({ method: "POST", url, payload: {} });
      expect(failed.statusCode).toBe(502);
      expect(failed.body).not.toContain("private account error");
      expect(executions.get(reply.id)?.status).toBe("queued");
      expect((await disabled.inject({ method: "POST", url, payload: {} })).statusCode).toBe(503);
      expect((await app.inject({ method: "POST", url: "/api/v1/executions/missing/speech", payload: {} })).statusCode).toBe(404);
    } finally { await app.close(); await disabled.close(); }
  });
  it("evicts older cache entries and rejects empty or oversized generated audio", async () => {
    const synthesize = vi.fn().mockResolvedValue(audio);
    const service = new SpeechService({ synthesize });
    for (let i = 0; i < 21; i++) await service.speak(`Reply ${i}`, "en");
    await service.speak("Reply 0", "en");
    expect(synthesize).toHaveBeenCalledTimes(22);
    for (const buffer of [Buffer.alloc(0), Buffer.alloc(5 * 1024 * 1024 + 1)]) {
      await expect(new SpeechService({ synthesize: async () => ({ buffer, contentType: "audio/mpeg" }) }).speak("Test", "en")).rejects.toThrow("SPEECH_AUDIO_LIMIT");
    }
  });

});
