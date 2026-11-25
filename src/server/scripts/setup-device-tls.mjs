import { readFile, writeFile, mkdir, chmod } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isIP } from "node:net";
const [address] = process.argv.slice(2);
if (isIP(address) !== 4)
  throw new Error("Usage: node scripts/setup-device-tls.mjs SERVER_LAN_IPV4");
const dir = fileURLToPath(new URL("../data/tls/", import.meta.url));
await mkdir(dir, { recursive: true, mode: 0o700 });
const run = (args) =>
  execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
try {
  await readFile(`${dir}/ca.key`);
} catch {
  run([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "3650",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-subj",
    "/CN=Kodu Device CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  ]);
}
run([
  "req",
  "-newkey",
  "rsa:2048",
  "-nodes",
  "-keyout",
  "server.key",
  "-out",
  "server.csr",
  "-subj",
  `/CN=${address}`,
]);
await writeFile(
  `${dir}/extensions.cnf`,
  `subjectAltName=IP:${address}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`,
);
run([
  "x509",
  "-req",
  "-in",
  "server.csr",
  "-CA",
  "ca.pem",
  "-CAkey",
  "ca.key",
  "-CAcreateserial",
  "-out",
  "server.pem",
  "-days",
  "365",
  "-extfile",
  "extensions.cnf",
]);
await chmod(`${dir}/ca.key`, 0o600);
await chmod(`${dir}/server.key`, 0o600);
const envPath = new URL("../.env", import.meta.url);
let env = await readFile(envPath, "utf8");
for (const [key, value] of Object.entries({
  DEVICE_ORIGIN: `https://${address}:3443`,
  TLS_CERT_FILE: `${dir}/server.pem`,
  TLS_KEY_FILE: `${dir}/server.key`,
})) {
  env = env.replace(new RegExp(`^${key}=.*\\r?\\n?`, "gm"), "");
  if (!env.endsWith("\n")) env += "\n";
  env += `${key}=${value}\n`;
}
await writeFile(envPath, env);
const firmware = new URL(
  "../../firmware/heltec-api/HeltecApiTest/",
  import.meta.url,
);
await writeFile(
  new URL("DeviceTrust.h", firmware),
  `#pragma once\n// Public local CA; regenerate through setup-device-tls.mjs when moving the server.\nconstexpr char DEVICE_ROOT_CA[] = R"PEM(${await readFile(`${dir}/ca.pem`, "utf8")})PEM";\n`,
);
const secretsPath = new URL("secrets.h", firmware);
const secrets = (await readFile(secretsPath, "utf8")).replace(
  /API_BASE_URL\[\]\s*=\s*"[^"]*"/,
  `API_BASE_URL[] = "https://${address}:3443"`,
);
await writeFile(secretsPath, secrets);
console.log(
  "Provisioned a local device CA and one-year server certificate. Phone HTTPS origin unchanged. Restart server and re-upload firmware.",
);
