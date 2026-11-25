import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
const scrypt = promisify(scryptCallback);
export interface AuthOptions {
  passwordHash: string;
  deviceToken: string;
  publicOrigin: string;
  deviceOrigin?: string;
}
const digest = (value: string) => createHash("sha256").update(value).digest();
const equal = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));
const localIPs = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

export async function installAuth(
  app: FastifyInstance,
  options: AuthOptions,
): Promise<void> {
  const publicURL = new URL(options.publicOrigin);
  if (
    publicURL.protocol !== "https:" ||
    publicURL.origin !== options.publicOrigin
  )
    throw new Error(
      "PUBLIC_ORIGIN must be an HTTPS origin without a trailing slash or path",
    );
  if (
    options.deviceToken.length < 32 ||
    !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(options.passwordHash)
  )
    throw new Error(
      "Provision PHONE_PASSWORD_HASH and DEVICE_API_TOKEN before starting the server",
    );
  const [salt, hash] = options.passwordHash.split(":") as [string, string];
  const deviceURL = options.deviceOrigin
    ? new URL(options.deviceOrigin)
    : undefined;
  if (
    deviceURL &&
    (deviceURL.protocol !== "https:" ||
      deviceURL.origin !== options.deviceOrigin)
  )
    throw new Error("DEVICE_ORIGIN must be an HTTPS origin");
  const sessions = new Map<string, { expires: number; origin: string }>();
  let attempts = 0;
  let windowStart = Date.now();
  function originFor(request: FastifyRequest): string | undefined {
    // Never infer TLS or localhost access from proxy-supplied scheme/IP headers.
    const host = request.headers.host;
    if (host === publicURL.host) return publicURL.origin;
    if (deviceURL && host === deviceURL.host && request.protocol === "https")
      return deviceURL.origin;
    if (
      localIPs.includes(request.ip) &&
      !request.headers["x-forwarded-host"] &&
      !request.headers["x-forwarded-for"] &&
      host &&
      /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
    )
      return `http://${host}`;
  }
  function sessionID(request: FastifyRequest): string {
    const cookie = request.headers.cookie ?? "";
    const name = originFor(request)?.startsWith("https:")
      ? "__Host-kodu_session"
      : "kodu_session";
    return (
      new RegExp(`(?:^|;\\s*)${name}=([a-f0-9]{64})(?:;|$)`).exec(
        cookie,
      )?.[1] ?? ""
    );
  }
  function cookie(id: string, origin: string, maxAge: number): string {
    const name = origin.startsWith("https:")
      ? "__Host-kodu_session"
      : "kodu_session";
    return `${name}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${origin.startsWith("https:") ? "; Secure" : ""}`;
  }
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?", 1)[0]!;
    const origin = originFor(request);
    reply
      .header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "same-origin")
      .header("X-Frame-Options", "DENY")
      .header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
    if (origin === publicURL.origin)
      reply.header("Strict-Transport-Security", "max-age=31536000");
    if (!origin)
      return reply.status(403).send({ message: "Unrecognized request host." });
    if (
      ["/health", "/login", "/login.js", "/styles.css", "/app.js"].includes(
        path,
      )
    )
      return;
    if (path === "/api/v1/session/login") return;
    const deviceRoute = path.startsWith("/api/v1/device/");
    const directInterpretation =
      ["/api/v1/interpret-text", "/api/v1/voice"].includes(path) &&
      (request.query as { execute?: string }).execute !== "1";
    const device = equal(
      request.headers.authorization ?? "",
      `Bearer ${options.deviceToken}`,
    );
    if (deviceRoute) {
      if (!device)
        return reply
          .status(401)
          .send({ message: "Device authentication required." });
      return;
    }
    if (directInterpretation && device) return;
    for (const [id, session] of sessions)
      if (session.expires <= Date.now()) sessions.delete(id);
    const session = sessions.get(sessionID(request));
    if (!session || session.origin !== origin) {
      if (path === "/" || path === "/admin") return reply.redirect("/login");
      return reply
        .status(401)
        .send({ message: "Sign in to control the device." });
    }
    if (
      request.headers["sec-fetch-site"] === "cross-site" ||
      (!["GET", "HEAD"].includes(request.method) &&
        request.headers.origin !== origin)
    )
      return reply
        .status(403)
        .send({ message: "A same-origin request is required." });
    // A tunnel's loopback socket must never turn remote callers into local admins.
    if (
      (path.startsWith("/admin") || path.startsWith("/api/v1/admin")) &&
      origin === publicURL.origin
    )
      return reply
        .status(403)
        .send({ message: "Admin access requires local login." });
  });
  app.post("/api/v1/session/login", async (request, reply) => {
    const origin = originFor(request)!;
    if (
      request.headers.origin !== origin ||
      request.headers["sec-fetch-site"] === "cross-site"
    )
      return reply
        .status(403)
        .send({
          message: "Open the login page on this server before signing in.",
        });
    if (Date.now() - windowStart >= 60_000) {
      attempts = 0;
      windowStart = Date.now();
    }
    if (++attempts > 10)
      return reply
        .header("Retry-After", "60")
        .status(429)
        .send({ message: "Too many login attempts. Wait one minute." });
    const parsed = z
      .object({ password: z.string().min(16).max(200) })
      .strict()
      .safeParse(request.body);
    const candidate = parsed.success
      ? parsed.data.password
      : "invalid password";
    const derived = (await scrypt(candidate, salt, 64)) as Buffer;
    if (!parsed.success || !timingSafeEqual(derived, Buffer.from(hash, "hex")))
      return reply.status(401).send({ message: "Incorrect password." });
    sessions.delete(sessionID(request));
    if (sessions.size >= 100) sessions.delete(sessions.keys().next().value!);
    const id = randomBytes(32).toString("hex");
    sessions.set(id, { expires: Date.now() + 8 * 60 * 60 * 1000, origin });
    return reply
      .header("Set-Cookie", cookie(id, origin, 8 * 60 * 60))
      .send({ status: "ok" });
  });
  app.post("/api/v1/session/logout", async (request, reply) => {
    sessions.delete(sessionID(request));
    return reply
      .header("Set-Cookie", cookie("", originFor(request)!, 0))
      .send({ status: "ok" });
  });
}
