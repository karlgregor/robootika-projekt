import { scryptSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { Executions } from "../src/executions.js";
import { DeviceSensors } from "../src/domain/sensors.js";
const password = "test phone password 12345";
const salt = "0123456789abcdef0123456789abcdef";
const auth = { publicOrigin: "https://control.example", deviceToken: "a".repeat(64), passwordHash: `${salt}:${scryptSync(password, salt, 64).toString("hex")}` };
const assistant = { transcribe: vi.fn(), interpret: vi.fn().mockResolvedValue({ kind: "ANSWER", command: "NONE", replyText: "Hello" }) };
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
async function create() { const app = await buildApp({ assistant, auth }); apps.push(app); return app; }
const host = { host: "control.example" };
const browser = { ...host, origin: auth.publicOrigin };
async function login(app: Awaited<ReturnType<typeof buildApp>>) {
  const response = await app.inject({ method: "POST", url: "/api/v1/session/login", headers: browser, payload: { password } });
  expect(response.statusCode).toBe(200);
  return { response, cookie: response.headers["set-cookie"]!.toString().split(";", 1)[0]! };
}
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(apps.splice(0).map((app) => app.close())); });

describe("authenticated phone and device control", () => {
  it("rejects unauthenticated requests before interpretation or device mutation", async () => {
    const app = await create();
    for (const url of ["/api/v1/device/next", "/api/v1/device/results/fake", "/api/v1/interpret-text?execute=1", "/api/v1/voice"]) {
      expect((await app.inject({ method: "POST", url, headers: host, payload: {} })).statusCode).toBe(401);
    }
    expect((await app.inject({ url: "/api/v1/executions/id", headers: host })).statusCode).toBe(401);
    expect((await app.inject({ url: "/", headers: host })).headers.location).toBe("/login");
    expect((await app.inject({ url: "/login", headers: host })).statusCode).toBe(200);
    expect((await app.inject({ url: "/health", headers: host })).statusCode).toBe(200);
  });
  it("uses secure HttpOnly cookies, rejects CSRF and separates phone from device permissions", async () => {
    const app = await create();
    const { response, cookie } = await login(app);
    expect(response.headers["set-cookie"]).toContain("HttpOnly; SameSite=Strict");
    expect(response.headers["set-cookie"]).toContain("; Secure");
    expect(response.headers["set-cookie"]).toMatch(/^__Host-/);
    expect((await app.inject({ url: "/", headers: { ...host, cookie: `other=value; ${cookie}` } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", headers: { ...browser, cookie }, payload: { text: "Hello" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", headers: { ...host, cookie, origin: "https://evil.example" }, payload: { text: "Hello" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/v1/session/logout", headers: { ...host, cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/v1/device/next", headers: { ...browser, cookie }, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/v1/interpret-text?execute=1", headers: { ...host, authorization: `Bearer ${auth.deviceToken}` }, payload: { text: "Hello" } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/admin", headers: { ...host, cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/v1/session/logout", headers: { ...browser, cookie } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/v1/executions/id", headers: { ...host, cookie } })).statusCode).toBe(401);
  });
  it("prevents a rejected device token from consuming work or altering sensor context", async () => {
    const executions = new Executions(); const deviceSensors = new DeviceSensors();
    executions.create({ kind: "DEVICE_COMMAND", command: "LIGHT_ON", replyText: "On" });
    const app = await buildApp({ assistant, auth, executions, deviceSensors }); apps.push(app);
    const body = { sensors: { temperatureC: 22, humidityPercent: 50, ageMs: 0 } };
    expect((await app.inject({ method: "POST", url: "/api/v1/device/next", headers: { ...host, authorization: "Bearer invalid" }, payload: body })).statusCode).toBe(401);
    expect(deviceSensors.get()).toBeUndefined();
    const claimed = await app.inject({ method: "POST", url: "/api/v1/device/next", headers: { ...host, authorization: `Bearer ${auth.deviceToken}` }, payload: body });
    expect(claimed.json().execution.command).toBe("LIGHT_ON");
    expect(deviceSensors.get()?.temperatureC).toBe(22);
    expect((await app.inject({ method: "POST", url: "/api/v1/interpret-text", headers: { ...host, authorization: `Bearer ${auth.deviceToken}` }, payload: { text: "USB query" } })).statusCode).toBe(200);
  });
  it("rejects login CSRF, spoofed hosts and expired sessions", async () => {
    const app = await create();
    expect((await app.inject({ method: "POST", url: "/api/v1/session/login", headers: { ...host, origin: "https://evil.example" }, payload: { password } })).statusCode).toBe(403);
    expect((await app.inject({ url: "/login", headers: { host: "evil.example" } })).statusCode).toBe(403);
    expect((await app.inject({ url: "/login", headers: { host: "localhost:3000", "x-forwarded-host": "evil.example" } })).statusCode).toBe(403);
    const { cookie } = await login(app);
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 8 * 60 * 60 * 1000 + 1);
    expect((await app.inject({ url: "/api/v1/executions/id", headers: { ...host, cookie } })).statusCode).toBe(401);
  });
  it("throttles guessing without trusting forwarded client IPs", async () => {
    const app = await create();
    for (let i = 0; i < 10; i++) expect((await app.inject({ method: "POST", url: "/api/v1/session/login", headers: { ...browser, "x-forwarded-for": `1.2.3.${i}` }, payload: { password: "incorrect password!" } })).statusCode).toBe(401);
    const blocked = await app.inject({ method: "POST", url: "/api/v1/session/login", headers: browser, payload: { password } });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers["retry-after"]).toBe("60");
  });
  it("allows separately authenticated loopback admin and refuses incomplete provisioning", async () => {
    const app = await create();
    const local = { host: "localhost:3000", origin: "http://localhost:3000" };
    const response = await app.inject({ method: "POST", url: "/api/v1/session/login", headers: local, payload: { password } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["set-cookie"]).not.toContain("; Secure");
    const cookie = response.headers["set-cookie"]!.toString().split(";", 1)[0]!;
    expect((await app.inject({ url: "/admin", headers: { ...local, cookie } })).statusCode).toBe(200);
    await expect(buildApp({ assistant, auth: { ...auth, deviceToken: "" } })).rejects.toThrow("Provision");
    await expect(buildApp({ assistant, auth: { ...auth, publicOrigin: "http://control.example" } })).rejects.toThrow("HTTPS");
  });

  it("rejects a forged local device HTTPS host on a plain connection", async () => {
    const app = await buildApp({ assistant, auth: { ...auth, deviceOrigin: "https://192.168.1.2:3443" } }); apps.push(app);
    const response = await app.inject({ method: "POST", url: "/api/v1/device/next", headers: { host: "192.168.1.2:3443", authorization: `Bearer ${auth.deviceToken}` }, payload: {} });
    expect(response.statusCode).toBe(403);
  });

});
