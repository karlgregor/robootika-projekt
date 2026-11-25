import { describe, expect, it, vi } from "vitest";
import { DeviceSensors } from "../src/domain/sensors.js";
import { buildApp } from "../src/app.js";
const snapshot = { temperatureC: 23.4, humidityPercent: 48, ageMs: 500 };
const answer = { kind: "ANSWER", command: "NONE", replyText: "23.4 C" } as const;

describe("phone sensor context", () => {
  it("ages, expires, replaces and invalidates device snapshots", () => {
    let now = 1000;
    const sensors = new DeviceSensors(() => now);
    expect(sensors.get()).toBeUndefined();
    sensors.update(snapshot);
    now += 1000;
    expect(sensors.get()?.ageMs).toBe(1500);
    now += 9000;
    expect(sensors.get()).toBeUndefined();
    sensors.update(snapshot);
    expect(sensors.get()).toEqual(snapshot);
    sensors.update(null);
    expect(sensors.get()).toBeUndefined();
  });
  it("uses fresh published readings for phone text/audio, preserves USB isolation and clears failed readings", async () => {
    const deviceSensors = new DeviceSensors(() => 0);
    const interpret = vi.fn().mockResolvedValue(answer);
    const app = await buildApp({ deviceSensors, assistant: { interpret, transcribe: async () => "Temperature?" } });
    try {
      const publish = await app.inject({ method: "POST", url: "/api/v1/device/next", payload: { sensors: snapshot } });
      expect(publish.statusCode).toBe(200);
      await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", payload: { text: "Temperature?" } });
      expect(interpret).toHaveBeenLastCalledWith("Temperature?", snapshot);
      // Finish display delivery so another request can be queued.
      const claimed = (await app.inject({ method: "POST", url: "/api/v1/device/next" })).json().execution;
      await app.inject({ method: "POST", url: `/api/v1/device/results/${claimed.id}`, payload: { status: "succeeded", message: "Displayed" } });
      const audio = Buffer.from('--voice\r\nContent-Disposition: form-data; name="audio"; filename="phone.m4a"\r\nContent-Type: audio/mp4\r\n\r\naudio\r\n--voice--\r\n');
      const voice = await app.inject({ method: "POST", url: "/api/v1/voice?execute=1", headers: { "content-type": "multipart/form-data; boundary=voice" }, payload: audio });
      expect(voice.statusCode).toBe(200);
      expect(interpret).toHaveBeenLastCalledWith("Temperature?", snapshot);
      await app.inject({ method: "POST", url: "/api/v1/interpret-text", payload: { text: "USB" } });
      expect(interpret).toHaveBeenLastCalledWith("USB");
      await app.inject({ method: "POST", url: "/api/v1/device/next", payload: { sensors: null } });
      expect(deviceSensors.get()).toBeUndefined();
      const bad = await app.inject({ method: "POST", url: "/api/v1/device/next", payload: { sensors: { ...snapshot, temperatureC: 99 } } });
      expect(bad.statusCode).toBe(400);
    } finally { await app.close(); }
  });
  it("checks freshness after transcription, so old readings cannot enter voice interpretation", async () => {
    let now = 0;
    const deviceSensors = new DeviceSensors(() => now);
    deviceSensors.update(snapshot);
    const interpret = vi.fn().mockResolvedValue(answer);
    const app = await buildApp({ deviceSensors, assistant: { interpret, transcribe: async () => { now = 20_000; return "Temperature?"; } } });
    try {
      await app.inject({ method: "POST", url: "/api/v1/voice?execute=1", headers: { "content-type": "multipart/form-data; boundary=v" }, payload: Buffer.from('--v\r\nContent-Disposition: form-data; name="audio"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\naudio\r\n--v--\r\n') });
      expect(interpret).toHaveBeenLastCalledWith("Temperature?");
    } finally { await app.close(); }
  });
});
