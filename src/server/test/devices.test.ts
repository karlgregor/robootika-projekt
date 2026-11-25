import { describe, expect, it, vi } from "vitest";
import { Control, allowedCommands } from "../src/control.js";
import { configurationCommand, hardwareCommand } from "../src/domain/devices.js";
import { decisionJsonSchema } from "../src/domain/commands.js";
import { buildApp } from "../src/app.js";
import { buildSystemPrompt } from "../src/services/assistant.js";

const device = { id: "desk", name: "Desk lamp", description: "Turn on when it is too dark to read", controller: "uno" as const, type: "on-off" as const, pin: 6, activeLow: true, enabled: true };
const decision = { kind: "DEVICE_COMMAND" as const, command: "DEVICE:desk:ON", replyText: "Turning the desk lamp on." };

describe("configurable devices", () => {
  it("migrates old settings and rejects duplicate, reserved and invalid assignments", async () => {
    const control = new Control();
    const { devices, ...old } = control.get();
    expect((await control.save(old)).devices).toEqual([]);
    for (const pin of [0, 1, 2, 13, 14, 3.5])
      await expect(control.save({ ...old, devices: [{ ...device, pin }] })).rejects.toThrow();
    await expect(control.save({ ...old, devices: [device, { ...device, id: "other" }] })).rejects.toThrow("pin");
    await expect(control.save({ ...old, devices: [device, { ...device, pin: 7 }] })).rejects.toThrow("IDs");
  });
  it("uses contextual descriptions, allows custom rules, and blocks unknown or disabled devices", async () => {
    const control = new Control();
    const settings = { ...control.get(), devices: [device] };
    settings.rules.push({ phrase: "too dark", command: decision.command, replyText: "Turning on.", enabled: true });
    await control.save(settings);
    expect((await control.interpret("too dark", vi.fn())).decision.command).toBe(decision.command);
    expect(buildSystemPrompt(settings)).toContain(device.description);
    expect(decisionJsonSchema(allowedCommands(settings)).properties.command.enum).toContain(decision.command);
    expect(hardwareCommand(decision, settings)).toBe("OUTPUT 64 64 6 1");
    settings.devices[0] = { ...device, enabled: false };
    await control.save(settings);
    expect((await control.interpret("too dark", vi.fn())).decision.command).toBe("NONE");
    expect(hardwareCommand(decision, settings)).toBeUndefined();
    expect(configurationCommand(settings)).toBe("OUTPUT 0 0 0 0");
    expect((await control.interpret("other", async () => ({ ...decision, command: "DEVICE:unknown:ON" }))).decision.command).toBe("NONE");
  });
  it("queues acknowledged configuration, freezes wiring, prevents saves during execution, and releases removed pins", async () => {
    const control = new Control();
    const app = await buildApp({ control, assistant: { interpret: async () => decision, transcribe: async () => "" } });
    try {
      const settings = { ...control.get(), devices: [device] };
      const saved = await app.inject({ method: "PUT", url: "/api/v1/admin/settings", payload: settings });
      expect(saved.statusCode).toBe(200);
      const configId = saved.headers["x-configuration-execution"];
      expect(configId).toBeTruthy();
      const config = (await app.inject({ method: "POST", url: "/api/v1/device/next", payload: {} })).json().execution;
      expect(config.hardwareCommand).toBe("OUTPUT 64 64 0 0");
      const complete = async (id: string) => app.inject({ method: "POST", url: `/api/v1/device/results/${id}`, payload: { status: "succeeded", message: "UNO confirmed" } });
      expect((await complete(config.id)).statusCode).toBe(200);
      const result = (await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", payload: { text: "It is too dark to read" } })).json();
      expect(result.execution.hardwareCommand).toBe("OUTPUT 64 64 6 1");
      expect((await app.inject({ method: "PUT", url: "/api/v1/admin/settings", payload: { ...settings, devices: [] } })).statusCode).toBe(409);
      const job = (await app.inject({ method: "POST", url: "/api/v1/device/next", payload: {} })).json().execution;
      expect(job.hardwareCommand).toBe("OUTPUT 64 64 6 1");
      expect((await complete(job.id)).statusCode).toBe(200);
      expect((await app.inject({ method: "PUT", url: "/api/v1/admin/settings", payload: { ...settings, devices: [] } })).statusCode).toBe(200);
      const removal = (await app.inject({ method: "POST", url: "/api/v1/device/next", payload: {} })).json().execution;
      expect(removal.hardwareCommand).toBe("OUTPUT 0 0 0 0");
      expect((await app.inject({ method: "POST", url: `/api/v1/device/results/${removal.id}`, payload: { status: "failed", message: "UNO rejected" } })).statusCode).toBe(200);
      const retry = await app.inject({ method: "PUT", url: "/api/v1/admin/settings", payload: { ...settings, devices: [] } });
      expect(retry.statusCode).toBe(200);
      expect(retry.headers["x-configuration-execution"]).toBeTruthy();
      expect(retry.headers["x-configuration-execution"]).not.toBe(removal.id);
    } finally { await app.close(); }
  });
});
