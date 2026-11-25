# Häälassistendi server

Fastify server töötleb eesti- ja ingliskeelseid teksti- ja häälepäringuid,
edastab lubatud käsud Heltecile ning jälgib UNO kinnitust. Groq tuvastab kõne;
teksti tõlgendamiseks saab valida eraldi AI-teenuse.

## Käivitamine

Vajalik on Node.js 22 või uuem versioon. Kopeeri näidisfail ja määra `.env` failis
`GROQ_API_KEY`.

```bash
cd src/server
cp .env.example .env
npm ci
```

Serveri HTTP-port on vaikimisi `3000`. Autentimise ja seadme kohaliku HTTPS-i
seadistus on kirjeldatud allpool; käivita server pärast nende seadistamist.

Brauseripõhine teksti- ja mikrofonitest on aadressil:

```text
http://localhost:3000
```

Mikrofoni kasutamiseks ava leht samas arvutis `localhost` aadressiga või kasuta
HTTPS-i. Brauserid ei luba mikrofoni ebaturvalisel tavalisel LAN-i HTTP-aadressil.

## Authentication and verified HTTPS

Production startup requires `PUBLIC_ORIGIN`, `PHONE_PASSWORD_HASH` and
`DEVICE_API_TOKEN`; missing configuration stops startup. `buildApp` may omit auth
only in isolated unit tests. Keep ngrok forwarding to the local HTTP port;
`PUBLIC_ORIGIN` must be its exact **HTTPS origin**, without a trailing slash.

First copy the firmware's `HeltecApiTest/secrets.example.h` to `secrets.h` and
configure Wi-Fi. Provision from a private password file (16–200 characters):

```sh
cd src/server
node scripts/setup-auth.mjs /path/to/private-password-file https://YOUR-DOMAIN.ngrok-free.dev
npm run dev
```

Provisioning stores a salted scrypt password hash in ignored `.env`, creates a
separate random device token in `.env` and ignored firmware `DeviceAuth.h`, and
sets the firmware URL in ignored `secrets.h`. It never prints credentials. Delete
your private password file when finished. Rerunning rotates credentials: restart
the server and re-upload the firmware together. Do not commit `.env`, `secrets.h`,
`DeviceAuth.h`, or a compiled firmware binary containing credentials.

Open the HTTPS origin on your phone and sign in. Sessions expire after eight
hours or server restart. Sign out revokes the session. Cookies are HttpOnly,
SameSite=Strict, host-only, and Secure on the public HTTPS origin (with a
`__Host-` cookie prefix). Mutating browser
requests require an exact matching Origin; cross-site requests are rejected.
Login attempts are limited globally to ten per minute (including through a tunnel,
whose client IP headers are not trusted). This small household service does not
provide account recovery or individual user accounts.

Device routes require `Authorization: Bearer <DEVICE_API_TOKEN>`. The token also
permits direct interpretation-only text/audio requests for USB/onboard voice;
it cannot submit phone execution requests or access admin settings. Phone sessions
cannot claim device work or publish device results/sensors. Execution status and
all AI requests require authentication. `/health` and login/static assets are public.
The curl examples use the device Authorization header without `execute=1`.
Browser execution requests require an authenticated session.

For admin settings, sign in separately at `http://localhost:3000/login` on the
server computer, then open `/admin`. Local cookies omit Secure for loopback HTTP.
Public-domain requests cannot access admin routes, even though ngrok connects
through a loopback socket. Bindings/hosts and proxy headers are checked; forwarded
headers are never used to grant localhost privileges.

Heltec builds now pin Arduino 3.3.12 (pioarduino 55.03.312) and require stable
PlatformIO Core 6.2.0 or newer. Direct ESP32-to-ngrok TLS did not complete on
either tested core in this network; the provisioned device path uses local HTTPS.

Without a provisioned `DeviceTrust.h`, firmware trusts public ISRG Root X1/X2
certificates from
[Let's Encrypt](https://letsencrypt.org/certificates/). It synchronizes its clock
using NTP before TLS, validates the hostname and certificate chain, and refuses
plain HTTP. Root changes or other hosting providers require a reviewed trust-root
update and re-upload. Do not bypass a TLS error with `setInsecure()`. The public
certificate header contains no secret. Session handling follows the
[OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet/).

Acceptance checks: an unsigned device poll must return 401; wrong device credentials
must not consume queued work; a phone must log in before submitting audio; logout
must revoke its session; cross-origin writes must return 403. Restarting drops
sessions and the in-memory queue. If OLED says `Syncing clock`, check hotspot
internet/NTP access. `Auth rejected` means token/origin configuration needs checking;
`Server/TLS error` can indicate connectivity, an invalid certificate or CA/URL mismatch.

## Local verified HTTPS for the ESP32 (current setup)

The phone still uses `PUBLIC_ORIGIN` through ngrok. The ESP32 uses a separate LAN
HTTPS listener, avoiding the direct ngrok TLS handshake failure observed on this
hotspot. Both paths enforce authentication. No private certificate needs installing
on the phone.

After provisioning authentication, run:

```sh
cd src/server
node scripts/setup-device-tls.mjs 172.20.10.2
```

Use the server computer's actual hotspot/LAN IPv4 address. This generates a private
CA and a one-year server certificate with that IP in its SAN, writes ignored
firmware `DeviceTrust.h`, sets `DEVICE_ORIGIN=https://172.20.10.2:3443`, and points
`secrets.h` at that HTTPS endpoint. `TLS_CERT_FILE` and `TLS_KEY_FILE` point to
ignored `data/tls/` files. Restart the server and upload the firmware after setup.
The CA public certificate is embedded in the board; private CA/server keys remain
on the Mac with restricted permissions. Never copy private keys into firmware.

The HTTPS listener uses `HOST` on port 3443. The HTTP listener for ngrok and local
admin binds **127.0.0.1 only**, on `PORT` (3000). Keep `ngrok http 3000` running.
Requests claiming the device's HTTPS Host over plain HTTP are rejected. The board
checks certificate chain, IP identity and dates before sending its bearer token.

Keep the Mac and ESP32 on the same LAN. If the Mac's IP changes, rerun this setup,
restart and re-upload. Renew the server certificate before its one-year expiry;
the CA is reused, so ordinary renewal needs a server restart but no new board
trust root. Rotating the CA requires re-uploading. Authentication rotation preserves
an already configured device origin. For a different deployment that uses public
HTTPS directly, remove local TLS configuration and `DeviceTrust.h` together and
use reviewed public roots; do not turn off verification.

## Tekstiga proovimine

Näited eeldavad, et seadistatud `DEVICE_API_TOKEN` on ka shelli keskkonnamuutuja.
Token on serveri kohalikus `.env` failis. Need päringud ainult tõlgendavad sisendit;
telefoni juhtimispäringud kasutavad sisselogimisseanssi ja `execute=1` parameetrit.

```bash
curl http://localhost:3000/api/v1/interpret-text \
  -H "Authorization: Bearer ${DEVICE_API_TOKEN}" \
  -H 'content-type: application/json' \
  -d '{"text":"Siin on liiga pime"}'
```

## Helifailiga proovimine

```bash
curl http://localhost:3000/api/v1/voice \
  -H "Authorization: Bearer ${DEVICE_API_TOKEN}" \
  -F 'audio=@recording.wav'
```

Näidisvastus:

```json
{
  "transcript": "Siin on liiga pime",
  "kind": "DEVICE_COMMAND",
  "command": "LIGHT_ON",
  "replyText": "Panen tule põlema."
}
```

Üldiste küsimuste puhul on `command` alati `NONE`, seega ei saadeta küsimust
kogemata riistvarale:

```json
{
  "transcript": "Mis on Prantsusmaa pealinn?",
  "kind": "ANSWER",
  "command": "NONE",
  "replyText": "Prantsusmaa pealinn on Pariis."
}
```

## Juhtpaneel

„Household context” võimaldab lisada taustainfot ja eelistusi, mis saadetakse
iga AI-päringuga kaasa. See ei ole vestlusmälu ega reaalajas andurite info.
Reegli „Meaning / hint (AI)” korral kirjelda kavatsust, nt „Kasutaja vihjab,
et õhk on umbne või soovib tuuleõhku” → `FAN_ON`. AI saab rakendada sama reeglit
erineva sõnastuse korral. Vastuse tekst toimib eeskujuna ning kohandatakse kasutaja
keelele. Tähenduspõhised reeglid nõuavad sisselülitatud AI-d; nende tuvastus pole
deterministlik. Olemasolevad fraasireeglid jäävad vaikimisi täpseks vasteks.

Ava `http://localhost:3000/admin`, et muuta fraasireegleid, käskude kirjeldusi
ja silumisseadeid. Muudatused rakenduvad salvestamisel ilma serveri taaskäivituseta.
Fraasireeglid rakenduvad enne AI-d; võrdlus eirab tähesuurust, tavalisi kirjavahemärke
ja liigseid tühikuid. `NONE` võimaldab määrata fikseeritud tekstivastuse.

Käsu keelamine blokeerib nii AI kui ka fraasireegli valitud käsu. Paneelis saab lisada
UNO D3–D12 sisse- ja väljalülitatavaid seadmeid ning nende kirjeldusi. Muud
juhtimisviisid, näiteks PWM või servo liikumine, nõuavad serveri ja püsivara muutmist.
„Try a phrase” test tõlgendab päringut ilma riistvara käivitamata; väljundite
seadistuse salvestamine saadab UNO-le konfiguratsioonikäsu.

Seaded säilivad failis `src/server/data/settings.json` (Gitist välja jäetud). Viimased
200 logikirjet säilivad mälus ja kaovad taaskäivitamisel. Transkriptide logimist
saab välja lülitada; varasemate transkriptide eemaldamiseks kasuta „Clear logs”.
Adminiliides ja selle API on lubatud ainult localhostilt ning sama päritoluga
päringutele. Testkonsool ja hääl-API nõuavad nüüd sisselogimist; seadme API nõuab eraldi tokenit.

## Configurable on/off devices

Open `/admin` locally and use **Devices → Add device**. Give the device a unique
ID, a name, a description of its purpose/contextual hints, and a pin on the
Arduino Uno R4 WiFi. D3–D12 are supported; D0/D1 are reserved for Serial1, D2
for the DHT22, and D13 for the existing built-in LED commands. Each pin can be
assigned only once, including disabled devices. Select active-high or active-low
according to the attached driver/relay. This configures a logic output, not a
power supply for motors or lamps.

Save settings and wait for the Uno confirmation shown in the admin page. Saving
wiring changes queues a configuration-only operation through the existing
single-controller execution queue. New outputs start off; removed/disabled
outputs are set inactive and released to input mode. Unchanged outputs retain
their state. Use suitable external biasing if a relay input must stay inactive
while the board boots or a pin is released. Turn a device off with its old
settings before physically moving its wire. Saves are blocked while an operation
is pending. If configuration delivery fails or expires, check the controller and
save again to queue another configuration attempt. The queue and confirmation
history are in memory, so an unknown result after restart requires checking the
hardware; it is not proof that an output is off.

Descriptions accompany AI requests. For example, name an output “Desk lamp” and
describe it as “Turn on when I say it is too dark to read.” For a specific custom
meaning or deterministic phrase, select the device's Turn on / Turn off action
in the existing rule editor. Disabled or unknown devices are blocked by the
server even if the model selects them. “Try a phrase” interprets saved settings
without operating the hardware; use the main console to execute.

The model selects `DEVICE:<id>:ON` or `DEVICE:<id>:OFF`, never a pin. The server
maps that action to a validated snapshot of the output assignments. The serial
protocol is `OUTPUT <assigned-bitmask> <active-low-bitmask> <pin> <on:0|1>`;
pin `0` with state `0` applies configuration only and never operates D0. Both
boards validate reserved pins and the Uno acknowledges the exact line with
`OK <line>`. An acknowledgement confirms the GPIO write/configuration, not the
physical operation of the connected appliance. Both the Heltec API firmware and
the Uno firmware must be rebuilt and uploaded for custom devices to work.

This first version supports one Uno and one digital output per item. PWM,
multiple-pin devices, scenes and autonomous sensor rules are not implemented.

## DHT22 näidud ESP32-lt

`POST /api/v1/interpret-text` võtab vastu valikulise `sensors` objekti:

```json
{
  "text": "Mis on toas temperatuur ja õhuniiskus?",
  "sensors": { "temperatureC": 22.4, "humidityPercent": 46.8, "ageMs": 1200 }
}
```

Temperatuur peab olema −40…80 °C, suhteline õhuniiskus 0…100% ning näidu vanus
päringu saatmisel 0…10000 ms. Vigane objekt annab HTTP 400. Näidud saadetakse
AI-le selle päringu kontekstis. Need otsesed näidud ei uuenda serveri ühist
andurinäitu. Ilma näitudeta tõlgendamispäringu puhul öeldakse AI-le, et
hetkenäidud puuduvad. Tegemist on
seadme esitatud väärtustega, mitte serveri sõltumatult kontrollitud mõõtmisega.
Täpsed fraasireeglid rakenduvad endiselt enne AI-d ega kasuta dünaamilisi näite;
küsi teise sõnastusega või eemalda vastav fikseeritud reegel, et proovida AI vastust.
Uuendatud Heltec avaldab UNO näite ka serverile: brauseri teksti- ja
häälepäringud saavad kasutada värskeid näite. Helteci USB-tekstipäring saadab
endiselt enda päringupõhise näidu. Seadistus ja juhtmestik: `src/firmware/heltec-api/README.md`.

## Phone → Heltec → UNO light control

The browser console now **operates real light commands**. Upload the current
`heltec-api` firmware, keep the UNO serial-link sketch and wiring, and configure
both devices to reach the same running server. Open the server's HTTPS URL on your
phone (for a temporary test, the existing `ngrok http 3000` setup works). Grant
microphone permission, record “Pane tuli põlema”, then stop. Watch **Execution**:
`queued` → `executing` → `succeeded` means the UNO acknowledged the command.
The Heltec OLED also shows confirmation. Text submissions in the console use the
same delivery path. Questions and unsupported-request replies are delivered to
the OLED as display-only tasks; their success confirms OLED delivery. Configured
on/off devices use the same queue. Built-in fan, blinds and sleep commands return
an explicit not-implemented result.

Protocol for this single-controller prototype:

- `POST /api/v1/voice?execute=1` or `/api/v1/interpret-text?execute=1`
  opts into delivery and returns an `execution` object with `task: "command"`
  for device actions or `task: "display"` for general replies.
  Without the query parameter, existing interpretation-only and USB callers
  behave as before.
- Heltec polls `POST /api/v1/device/next` once per second when idle. A claim returns
  a command or reply once only, with its ID and a 5-second delivery budget. Slow delivery
  is rejected by the board without a UART attempt.
- `POST /api/v1/device/results/:id` accepts `status` (`succeeded`, `failed`,
  `unknown`) and `message`. Identical result retries are safe; UART execution is
  never retried automatically.
- `GET /api/v1/executions/:id` supplies the phone's status. Uncollected commands
  expire after 15 seconds. Collected commands without a result become `unknown`
  after 15 seconds. A second outstanding command returns HTTP 409.

Execution history is bounded to 200 entries and kept only in memory. Restarting
clears the queue: pending commands are not replayed, and a missing status means
an unknown outcome. Lost claim responses also end as unknown. Check the physical
output before manually retrying an uncertain action. Run **one Heltec controller**;
there is no device routing yet. Device requests require a separate bearer token;
phone control requires a login session. Firmware requires verified HTTPS.
Optional phone audio is configured under [spoken replies](#spoken-replies-on-the-phone).

### Hardware acceptance checks

1. Submit `Pane tuli põlema`, then `Kustuta tuli`: verify the actual UNO LED, OLED
   confirmation and phone `succeeded` status.
2. Disconnect UNO UART: submit a light command; expect `unknown`, never success.
   Restore UART and explicitly submit another command to confirm recovery.
3. Turn off Heltec: submit a light command; expect `expired` after 15 seconds.
   Power it back on and verify that command does not execute.
4. Stop/restart the server or interrupt Wi-Fi: the browser must stop waiting with
   an unavailable/unknown result; after connectivity returns, a fresh request works.
5. Send a USB text query: the existing direct interpretation, sensor lookup and
   acknowledged light execution must still work.

## OLED replies and phone sensor context

After updating **both server and Heltec firmware**, say “test” or ask a general
question on the phone. The reply should appear on the OLED (long replies page
through automatically). Its delivery result says “Reply displayed on ESP32 OLED.
No hardware action requested.” Display tasks never send a UART command. An
unavailable OLED returns `failed`; missing delivery confirmation returns `unknown`
without implying that a physical output changed. Unsupported hardware commands
remain blocked before delivery.

The Heltec samples UNO stats in the background about every five seconds and
includes its latest snapshot in `POST /api/v1/device/next` as `sensors`. It sends
`sensors: null` when readings are unavailable. Old clients may omit the field.
The server validates ranges, adds time since receipt to `ageMs`, and omits readings
older than ten seconds. Age is device-reported and does not independently measure
network transit time. Readings are stored only in memory for this one controller.

Browser text/voice requests (`execute=1`) use this published snapshot; voice checks
freshness **after transcription**. Explicit text-request readings take precedence.
Interpretation-only requests retain their previous request-scoped behavior and do
not inherit the shared device snapshot. Phrase rules still return their configured
fixed replies; use the AI path for dynamic temperature/humidity answers.

Test “Mis on toas temperatuur ja õhuniiskus?” from the phone and compare with UNO
readings. Then disconnect DHT22, wait for a failed sample/publication, and ask
again: the AI must say readings are unavailable. With Heltec off, allow more than
ten seconds for cached readings to expire. A normal question should display even
when UNO is disconnected; a light command should still require UNO confirmation.

## Estonian and English speech recognition

The local setup uses full `whisper-large-v3` with automatic input-language
detection and Estonian/English vocabulary context. This lets each phone request
use either language. Short utterances can be harder to classify; check accuracy
with recordings from your microphone.

```dotenv
GROQ_TRANSCRIPTION_MODEL=whisper-large-v3
GROQ_TRANSCRIPTION_LANGUAGE=auto
```

Use `et` or `en` to force a language for sessions where all speech uses that
language. This is an input-language hint, not a request
to translate. If the setting is omitted, language detection remains automatic.
Restart after changing `.env`. Text requests and Qwen reasoning are independent
of this speech setting. Groq's full model may be slower than Turbo and has its own
speech quota. See <https://console.groq.com/docs/speech-to-text>.

### Whisper availability fallback

The local setup enables `qwen-audio-3.1-asr-flash` as a speech fallback, using the
existing Singapore QwenCloud key. Configure it independently of reasoning:

```dotenv
QWENCLOUD_API_KEY=YOUR_QWENCLOUD_SINGAPORE_KEY
QWEN_ASR_FALLBACK_ENABLED=true
QWEN_ASR_MODEL=qwen-audio-3.1-asr-flash
```

Whisper remains first. A connection error, timeout, HTTP 402, 408, 429, or 5xx
switches the same recording to Qwen once. Authentication and invalid-upload
errors remain errors. Successful Whisper transcripts are preserved, including an
empty transcript; this is availability failover, not automatic quality judging.
If Qwen also fails, the request fails without creating a hardware execution.

The fallback requires **ffmpeg on the server PATH** (for example, `brew install
ffmpeg` on macOS). Browser WebM/MP4, and other accepted recordings, are converted
to 16 kHz mono PCM WAV in a private temporary directory. Files are removed on
success and failure. Conversion is limited to 10 seconds and recordings up to 60
seconds. The Qwen request has a 30-second timeout and no automatic retry. The
`GROQ_TRANSCRIPTION_LANGUAGE` setting also supplies Qwen's `language_hints`.

Admin log events named `speech-provider` show provider, model, success/failure,
duration, fallback source, and Qwen token usage without including audio or text.
Keep **Free quota only** enabled for the ASR model; speech has its own allowance
and consumes tokens only when fallback is invoked. Restart after `.env` changes.
API documentation: <https://docs.qwencloud.com/api-reference/speech-recognition/qwen-audio-asr/http-api>

## Spoken replies on the phone

Use an **ElevenLabs Free** account. The current free allowance is 10,000 credits
per month; check [current pricing](https://elevenlabs.io/pricing) and your dashboard
for usage. No Azure resource is needed. This integration does not upgrade your
account or switch to a paid fallback. If the allowance runs out, speech reports
an error while text/control remain usable.

Under **Developers → API Keys**, create a key with Text to Speech access. Configure
the ignored server `.env` (never put this key in firmware/browser code):

```dotenv
ELEVENLABS_API_KEY=YOUR_ELEVENLABS_API_KEY
# Optional built-in voice; defaults to George:
ELEVENLABS_VOICE_ID=JBFqnCBsd6RMkjVDRZzb
```

Restart the server after configuring the key. The server uses `eleven_v3`, which
supports Estonian and English, with an explicit `et` or `en` language code through
the [ElevenLabs TTS API](https://elevenlabs.io/docs/api-reference/text-to-speech/convert).
No new ESP32 upload is needed. Missing speech configuration leaves text, OLED
and device control usable.

Sign in on the phone and submit a request. The AI classifies the original input
as Estonian or English in the same response as the answer. That language is
stored with the execution and selects exactly one spoken reply; there is no
separate language-detection call or voice-language selector. Exact phrase rules
and legacy providers use a local language fallback.

**Speak replies automatically** attempts playback after synthesis at 1.15× speed,
with pitch preserved. If Safari blocks autoplay,
tap play in the native audio player; **Play reply / Replay reply** lets you retry
or repeat it. Native controls provide pause and seek. Starting a new request,
recording, leaving the page or signing out stops and discards the old audio.
Speech failure never replaces the text reply or hardware execution status.

`POST /api/v1/executions/:id/speech` accepts an empty object `{}` (or no body).
Language overrides are rejected. It requires a phone session and same-origin protection;
no public audio links or provider credentials are returned. It synthesizes the
stored reply, not arbitrary client-supplied text. MP3 is sent directly with
`Cache-Control: private, no-store`. Audio stays in a bounded five-minute in-memory
cache (20 entries, 20 MiB); identical in-flight requests share one provider call.
There are at most two simultaneous syntheses, a 15-second provider timeout, a
2,000-character text limit and a 5 MiB audio limit. Provider failures return a
safe error without leaking account details. Playback retries cannot execute commands.

General answers are spoken regardless of OLED delivery state. For device actions,
speech is withheld while queued/executing. After execution the server generates a
fixed confirmation from the recorded result: confirmed lights, failed/unsupported,
expired without dispatch, or explicitly unknown output state. It does not speak
the model's intended-action text as proof of success.
The phone checks execution results every 500 ms; Heltec continues its existing
one-second idle polling interval. Device confirmations and failure announcements
use short, fixed phrases.

Test English and Estonian answers, deny autoplay and use native play, submit a new
request while speech is preparing, and verify an unplugged UNO produces an unknown
execution announcement. A wrong key or exhausted free quota should leave the text
reply intact with an actionable playback error. Audio output is AI-generated.

## Live weather and a separate reasoning provider

The assistant can call a read-only weather tool to look up current outdoor weather
and a seven-day forecast through [Open-Meteo](https://open-meteo.com/). No weather
API key is required for this non-commercial prototype. Locations are resolved by
Open-Meteo geocoding; the model receives the resolved city, forecast timestamps,
units and source. Failed lookups return an explicit error rather than a forecast.
Weather codes follow Open-Meteo's WMO interpretation. Tool rounds and HTTP timeouts
are bounded; weather data is fetched on demand, not stored as household sensor data.

Groq continues to transcribe audio. To use AgentRouter or another OpenAI-compatible
provider for reasoning, set all three variables in the local, Git-ignored `.env`:
`REASONING_BASE_URL`, `REASONING_API_KEY`, and `REASONING_MODEL`. Use the exact base
URL and model identifier from your provider. Restart the server after changing them.
Set `REASONING_API=responses` for a Responses endpoint (as used by AgentRouter),
or `chat` for Chat Completions (the default). `REASONING_EFFORT=high` configures
Responses reasoning effort; medium is the default. The selected endpoint/model
must support function tools and strict JSON-schema responses together. Responses
requests record cumulative token usage, model latency and tool count in admin logs;
provider pricing is needed to calculate actual cost. Without these settings, reasoning still uses Groq.
Hardware actions continue through the existing allow-list and execution queue.
This adds live weather, not unrestricted web search or conversation memory.

## QwenCloud Singapore setup

The current local reasoning provider is QwenCloud, using a Singapore
Pay-As-You-Go API key and the model `qwen4-max`. Groq still handles Whisper
transcription and the optional fallback for upstream HTTP 429/503 errors.

```dotenv
REASONING_BASE_URL=https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1
REASONING_API_KEY=YOUR_QWENCLOUD_API_KEY
REASONING_API=chat
REASONING_MODEL=qwen4-max
REASONING_FAST_MODE=true
REASONING_FALLBACK_TO_GROQ=true
```

Fast mode disables Qwen thinking for ordinary requests and combines the answer
and input-language classification in one call. A local filter checks for possible
weather queries; these retain the separate tool-selection and schema calls so
answers use live data. The filter only controls whether to offer the read-only
weather tool; it never chooses a hardware command. Ordinary requests use the
decision schema with no tools. All decisions are validated by the server; boundary
Markdown fences from this endpoint are tolerated, while surrounding prose and
invalid commands are rejected. Other providers keep
their separate tool-selection and schema calls. Set `REASONING_FAST_MODE=false`
to restore that compatibility path for Qwen too. Replies normally use one short
sentence; explicit requests for detail can receive longer answers.

Leave `REASONING_EFFORT` unset for this setup. Credentials and base URLs are
region-specific. Create a Pay-As-You-Go key in Singapore, not a dedicated Token
Plan key. In the QwenCloud Free Tier console, enable **Free quota only** for each
model used. Without that setting, calls beyond the allowance may incur charges.
The console is authoritative for remaining tokens, expiry dates and model access;
quotas are separate per model and do not automatically transfer between models.

`qwen3.8-flash` is another candidate to compare with the existing checks:

```bash
npm run check:reasoning -- qwen4-max qwen3.8-flash
```

This uses model tokens but does not execute hardware. The comparison disables the
Groq fallback so results cannot accidentally be attributed to the wrong model.
The existing server-side decision schema and command allow-list still apply.
Restart the server after editing `.env`.

Endpoint documentation: <https://docs.qwencloud.com/developer-guides/getting-started/regions>
Free quota: <https://docs.qwencloud.com/resources/free-quota>

## Gemini setup and model checks

Create a free-tier API key in [Google AI Studio](https://aistudio.google.com/api-keys).
Keep Groq's existing key for Whisper transcription. To activate Gemini reasoning,
set these local `.env` values (never commit actual API keys):

```dotenv
REASONING_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
REASONING_API_KEY=YOUR_GEMINI_API_KEY
REASONING_API=chat
REASONING_MODEL=gemini-3.5-flash-lite
REASONING_EFFORT=low
```

`gemini-4-hydrogen` and `gemini-3.8-flash` are alternative models to evaluate when
available to your project. The initial setup uses Flash-Lite because the stronger
models returned HTTP 503 (high demand) during setup. Model listing does not ensure
that inference capacity or free quota is available. No paid billing is needed for
this setup; free quotas are controlled by Google. The compatible chat client
retries a transient provider error once. Optional `REASONING_FALLBACK_TO_GROQ=true`
uses Groq reasoning if Gemini returns 429 (quota/rate limit) or 503 (high demand).
Fallback is limited to interpretation; it never retries hardware execution, and the
reasoning log records `fallbackFrom` with the actual model used. Model comparison
checks disable it so a Groq answer cannot be counted as a Gemini result.

Restart the server after `.env` changes. Test the configured model with:

```bash
npm run check:reasoning
# Explicitly compare models (consumes your provider quota):
npm run check:reasoning -- gemini-4-hydrogen gemini-3.8-flash
```

The check covers Estonian factual answers, light-command interpretation, negation,
quoted requests, indoor readings, live Tallinn weather, and unsupported languages.
It does not execute hardware. Results are saved in ignored
`data/reasoning-check.json`; review language and forecast accuracy manually.
Chat reasoning logs now include model, latency, cumulative input/output/total token
usage and weather tool calls. Speech transcription still uses Groq separately.

## Kontrollid

```bash
npm test
npm run typecheck
npm run build
```
