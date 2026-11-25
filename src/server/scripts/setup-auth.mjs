import { readFile, writeFile, chmod } from "node:fs/promises";
import { randomBytes, scryptSync } from "node:crypto";
import { fileURLToPath } from "node:url";
const [passwordFile, publicOrigin] = process.argv.slice(2);
if (!passwordFile || !publicOrigin)
  throw new Error(
    "Usage: node scripts/setup-auth.mjs PRIVATE_PASSWORD_FILE https://your-server.example",
  );
const url = new URL(publicOrigin);
if (url.protocol !== "https:" || url.origin !== publicOrigin)
  throw new Error("Provide an HTTPS origin with no path or trailing slash");
const password = (await readFile(passwordFile, "utf8")).trimEnd();
if (password.length < 16 || password.length > 200)
  throw new Error("Password must have 16–200 characters");
const envPath = fileURLToPath(new URL("../.env", import.meta.url));
const firmwareDir = new URL(
  "../../firmware/heltec-api/HeltecApiTest/",
  import.meta.url,
);
const salt = randomBytes(16).toString("hex");
const passwordHash = `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
const token = randomBytes(32).toString("hex");
let env = await readFile(envPath, "utf8");
const deviceOrigin =
  /^DEVICE_ORIGIN=(.+)$/m.exec(env)?.[1]?.trim() ?? publicOrigin;
for (const [key, value] of Object.entries({
  PUBLIC_ORIGIN: publicOrigin,
  PHONE_PASSWORD_HASH: passwordHash,
  DEVICE_API_TOKEN: token,
})) {
  env = env.replace(new RegExp(`^${key}=.*\\r?\\n?`, "gm"), "");
  if (!env.endsWith("\n")) env += "\n";
  env += `${key}=${value}\n`;
}
await writeFile(envPath, env, { mode: 0o600 });
await chmod(envPath, 0o600);
const devicePath = new URL("DeviceAuth.h", firmwareDir);
await writeFile(
  devicePath,
  `#pragma once\nconstexpr char DEVICE_API_TOKEN[] = "${token}";\n`,
  { mode: 0o600 },
);
await chmod(devicePath, 0o600);
const secretsPath = new URL("secrets.h", firmwareDir);
let secrets = await readFile(secretsPath, "utf8");
if (!/API_BASE_URL\[\]\s*=\s*"[^"]*"/.test(secrets))
  throw new Error("Unrecognized API_BASE_URL in secrets.h");
secrets = secrets.replace(
  /API_BASE_URL\[\]\s*=\s*"[^"]*"/,
  `API_BASE_URL[] = "${deviceOrigin}"`,
);
await writeFile(secretsPath, secrets, { mode: 0o600 });
console.log(
  "Provisioned phone password hash, separate device token, and HTTPS firmware URL. Restart server and upload firmware. Credentials were not printed.",
);
