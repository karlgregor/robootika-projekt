import { describe, expect, it } from "vitest";
import { Executions } from "../src/executions.js";
import { buildApp } from "../src/app.js";
import type { IntentDecision } from "../src/domain/commands.js";
const decision: IntentDecision = { kind: "DEVICE_COMMAND", command: "LIGHT_ON", replyText: "Turning on." };

describe("execution delivery", () => {
  it("claims once, rejects overlap and accepts identical result retries", () => {
    const jobs = new Executions();
    const job = jobs.create(decision)!;
    expect(() => jobs.create(decision)).toThrow("DEVICE_BUSY");
    expect(jobs.claim()?.id).toBe(job.id);
    expect(jobs.claim()).toBeNull();
    expect(jobs.complete(job.id, "succeeded", "UNO confirmed")).toBe(true);
    expect(jobs.complete(job.id, "succeeded", "UNO confirmed")).toBe(true);
    expect(jobs.complete(job.id, "failed", "different")).toBe(false);
    expect(jobs.get(job.id)?.status).toBe("succeeded");
  });
  it("expires queued work and never redelivers uncertain executions", () => {
    let now = 0;
    const jobs = new Executions(() => now);
    const first = jobs.create(decision)!;
    now = 15_000;
    expect(jobs.claim()).toBeNull();
    expect(jobs.get(first.id)?.status).toBe("expired");
    const second = jobs.create(decision)!;
    jobs.claim();
    now += 15_000;
    expect(jobs.get(second.id)?.status).toBe("unknown");
    expect(jobs.claim()).toBeNull();
    expect(jobs.complete(second.id, "succeeded", "late")).toBe(false);
  });
  it("delivers answers as display-only tasks and rejects unsupported hardware commands", () => {
    const jobs = new Executions();
    const reply = jobs.create({ kind: "ANSWER", command: "NONE", replyText: "Hello" })!;
    expect(reply.task).toBe("display");
    expect(jobs.claim()).toMatchObject({ id: reply.id, command: "NONE", kind: "ANSWER" });
    expect(jobs.complete(reply.id, "succeeded", "Displayed")).toBe(true);
    expect(jobs.create({ ...decision, command: "FAN_ON" })?.status).toBe("failed");
    expect(jobs.claim()).toBeNull();
  });
  it("connects browser opt-in, claim, result and status APIs without affecting USB", async () => {
    const app = await buildApp({ assistant: { transcribe: async () => "light on", interpret: async () => decision } });
    try {
      const plain = await app.inject({ method: "POST", url: "/api/v1/interpret-text", payload: { text: "light on" } });
      expect(plain.json().execution).toBeUndefined();
      const create = await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", payload: { text: "light on" } });
      const id = create.json().execution.id;
      const busy = await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", payload: { text: "light off" } });
      expect(busy.statusCode).toBe(409);
      const claim = await app.inject({ method: "POST", url: "/api/v1/device/next", payload: {} });
      expect(claim.json().execution.id).toBe(id);
      expect((await app.inject({ method: "POST", url: "/api/v1/device/next" })).json().execution).toBeNull();
      expect((await app.inject({ method: "POST", url: `/api/v1/device/results/${id}`, payload: { status: "succeeded", message: "UNO confirmed LIGHT_ON." } })).statusCode).toBe(200);
      expect((await app.inject(`/api/v1/executions/${id}`)).json().status).toBe("succeeded");
      expect((await app.inject({ method: "POST", url: `/api/v1/device/results/${id}`, payload: { status: "bad" } })).statusCode).toBe(400);
    } finally { await app.close(); }
  });
  it("dispatches uploaded phone audio only when explicitly requested", async () => {
    const app = await buildApp({ assistant: { transcribe: async () => "light on", interpret: async () => decision } });
    try {
      const payload = Buffer.from('--voice\r\nContent-Disposition: form-data; name="audio"; filename="phone.m4a"\r\nContent-Type: audio/mp4\r\n\r\naudio-data\r\n--voice--\r\n');
      const response = await app.inject({ method: "POST", url: "/api/v1/voice?execute=1", headers: { "content-type": "multipart/form-data; boundary=voice" }, payload });
      expect(response.statusCode).toBe(200);
      expect(response.json().execution.status).toBe("queued");
      expect(response.json().transcript).toBe("light on");
      const id = response.json().execution.id;
      expect((await app.inject({ method: "POST", url: `/api/v1/device/results/${id}`, payload: { status: "succeeded", message: "unclaimed" } })).statusCode).toBe(409);
      expect((await app.inject("/api/v1/executions/missing")).statusCode).toBe(404);
      const restarted = new Executions();
      expect(restarted.get(id)).toBeUndefined();
      expect(restarted.claim()).toBeNull();
    } finally { await app.close(); }
  });

  it("confirms general replies independently from UNO execution", async () => {
    const app = await buildApp({ assistant: { transcribe: async () => "test", interpret: async () => ({ kind: "ANSWER", command: "NONE", replyText: "Hello from OLED" }) } });
    try {
      const response = await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", payload: { text: "test" } });
      expect(response.json().execution).toMatchObject({ task: "display", status: "queued", command: "NONE" });
      const claimed = (await app.inject({ method: "POST", url: "/api/v1/device/next", payload: {} })).json().execution;
      expect(claimed.replyText).toBe("Hello from OLED");
      expect((await app.inject({ method: "POST", url: `/api/v1/device/results/${claimed.id}`, payload: { status: "succeeded", message: "Reply displayed; no hardware action." } })).statusCode).toBe(200);
      expect((await app.inject(`/api/v1/executions/${claimed.id}`)).json().message).toContain("no hardware action");
    } finally { await app.close(); }
  });

});
