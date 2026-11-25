# Heltec WiFi Kit 32 V3 API / OLED test

The board sends each query typed into USB Serial Monitor to
`/api/v1/interpret-text`. There is no startup or BOOT-button AI query. The built-in
OLED displays the result and reply; long replies
advance through pages every four seconds. LIGHT_ON and LIGHT_OFF are forwarded to
a connected UNO R4 WiFi running the serial-link sketch, which controls its built-in
LED. Configured on/off outputs on UNO D3–D12 are also supported. Built-in fan,
blinds and sleep commands are not implemented.

## Configuration

Copy `HeltecApiTest/secrets.example.h` to `HeltecApiTest/secrets.h` and edit it.
**Both Arduino IDE and PlatformIO use this same configuration file.** A missing
`secrets.h` stops compilation instead of silently using placeholder settings.

- `WIFI_SSID`: the 2.4 GHz Wi-Fi network at the board's location.
- `WIFI_PASSWORD`: its password; use `""` for an open network. Browser login pages
  and enterprise Wi-Fi authentication are not supported.
- `API_BASE_URL`: the server base URL, without `/api/...`, e.g.
  `https://YOUR-DOMAIN.ngrok-free.dev` or the provisioned local device URL
  `https://SERVER-LAN-IP:3443`. Plain HTTP is refused.

For an iPhone hotspot, enable Allow Others to Join and Maximize Compatibility;
use the iPhone's name as the SSID and its hotspot password. Keep the hotspot
settings screen open while connecting. Save and upload after configuration changes.
The real secrets file is ignored by Git. Do not put the Groq API key in firmware.

## Arduino IDE on Windows

1. Copy the `HeltecApiTest` folder to Windows. Keep provisioned `DeviceAuth.h`,
   public `TrustedRoots.h`, local `DeviceTrust.h` (when provisioned) and `secrets.h` beside the `.ino`
   file; use Sketch → Show Sketch Folder to locate the correct copy. Ensure Windows
   has not named it `secrets.h.txt`.
2. In File → Preferences, add this Additional Boards Manager URL:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`.
3. In Boards Manager, install **esp32 by Espressif Systems 3.3.12**, matching the
   PlatformIO build. Select **Heltec WiFi Kit 32 (V3)**.
4. In Library Manager install **Adafruit SSD1306 2.5.13** with its dependencies
   and **ArduinoJson 7.4.2**.
5. Connect with a USB data cable. Install the
   [CP210x driver](https://www.silabs.com/developer-tools/usb-to-uart-bridge-vcp-drivers)
   if Device Manager shows CP2102 under Other devices. Select its COM port in Tools.
6. Open `HeltecApiTest/HeltecApiTest.ino` and click Upload. Leave USB CDC On Boot
   disabled if that option appears: Serial uses the CP2102 bridge.
7. Open Serial Monitor at **115200 baud** and choose **Newline** (or Both NL & CR).
   Tap RESET, type a query into the input field and press Enter/Send. Wait for
   `Ready for the next query.` before sending another. No line ending means the
   board keeps waiting; empty lines are ignored. Input is limited to 1000 UTF-8
   bytes; overlong lines are discarded entirely.

If upload cannot connect, hold BOOT, tap RESET, release BOOT and retry. Tap RESET
after upload if needed. For transfer, compress the sketch folder yourself, excluding
`secrets.h` and `DeviceAuth.h`; provision credentials on the destination.

## PlatformIO

Use PlatformIO Core **6.2.0** or newer stable (the post-release development build
`6.2.0.post1` has a platform compatibility issue). This project pins pioarduino
55.03.312 / Arduino 3.3.12 for the current TLS stack. Dependency discovery uses
`deep` so the new core's conditional Network headers are found.

Open this directory as the project. Configure `HeltecApiTest/secrets.h` as above,
then run:

```sh
pio run
pio device list
pio run -t upload --upload-port /dev/cu.YOUR_BOARD
pio device monitor --port /dev/cu.YOUR_BOARD --baud 115200
```

`src/main.cpp` includes the Arduino sketch so both tools compile the same program.
The platform and direct library versions are pinned in `platformio.ini`.

## Server and ngrok

Provision authentication using [the server guide](../../server/README.md#authentication-and-verified-https).
For the current setup, also provision [local device HTTPS](../../server/README.md#local-verified-https-for-the-esp32-current-setup),
then start the server and run `ngrok http 3000`. The phone uses the tunnel origin
as `PUBLIC_ORIGIN`; the board uses the local HTTPS origin as `API_BASE_URL`.
Keep the API, ngrok and server computer awake. A changed tunnel hostname requires
updating `PUBLIC_ORIGIN`; a changed server LAN IP requires regenerating the device
certificate and updating/re-uploading firmware.

The sketch requires ignored `DeviceAuth.h`, created by server provisioning. Every
API request sends its device bearer token; the Groq/provider keys remain only on
the server. HTTPS verifies the server identity and chain using the provisioned
local CA in `DeviceTrust.h`, or public ISRG Root X1/X2 in `TrustedRoots.h` when
no local CA is provisioned. After Wi-Fi connects, the board waits for NTP time
sync before TLS requests. It never falls back to unverified TLS or plain HTTP.

## Checking the result

The OLED initially shows Ready. Type `Mis on Prantsusmaa pealinn?` into Serial
Monitor; it should return an answer mentioning Paris without sending any UART
command. To isolate networking from the AI provider, add an exact phrase rule in
the server's localhost `/admin` panel: `oled test` → `NONE`, reply `Hello Heltec!`,
then type `oled test` in Serial Monitor. Send the text again to retry after an error.

Serial prints the board IP, HTTP status, duration and full UTF-8 response. HTTP 200
means success; connection errors suggest the URL, firewall or network; HTTP 502
needs investigation in the server terminal. Wi-Fi attempts time out after 15
seconds. HTTP responses can take 30 seconds, plus connection/TLS setup; serial input
processing pauses during a request.

The OLED font uses ASCII, so Estonian characters are transliterated. Long replies
split at character boundaries. The full original response remains in Serial.

## Hardware

Target: **WiFi Kit 32 V3 (ESP32-S3)**, `heltec_wifi_kit_32_V3`.
SSD1306 OLED: 128×64, address `0x3C`, SDA 17, SCL 18, reset 21.
Vext 36 is enabled LOW; BOOT uses GPIO 0. No extra wiring is required.

Pins follow [Heltec's board definition](https://github.com/Heltec-Aaron-Lee/WiFi_Kit_series/blob/master/variants/heltec_wifi_kit_32_V3/pins_arduino.h).

## API → UNO light control

First complete the [serial-link test](../serial-link/README.md). Keep its wiring
and the `UnoSerialTest` program on the UNO; upload this API sketch to the Heltec
instead of `HeltecSerialTest`. It uses the same GPIO4 TX / GPIO5 RX and 9600 baud.
Use the small built-in LED to check this path before adding configured outputs.

Open the Heltec Serial Monitor at 115200 baud with Newline selected and send
`Pane tuli põlema`. The API must return kind DEVICE_COMMAND and command LIGHT_ON;
the Heltec sends `LIGHT_ON\n` and waits up to two seconds for `OK LIGHT_ON`. Only
then does the OLED show `LED ON confirmed` with the API reply. Send `Kustuta tuli`
to switch off; confirmation shows `LED OFF confirmed`. No re-upload is needed when
changing the query. Send one query at a time and wait for the ready message.

Expected Serial output includes `Sent to UNO: LIGHT_ON` and `UNO: OK LIGHT_ON`.
On timeout or UNO error, `UNO unconfirmed` remains on the OLED; the API reply does
not replace this error. The LED state is unknown if an acknowledgement was lost.
There are no automatic UART retries. A manual retry repeats an idempotent LED state
command. Invalid API kind/command combinations never reach the UNO. Unsupported
built-in device commands show `Not implemented`, and ANSWER/UNSUPPORTED with NONE
only display text.

## Configured on/off outputs

Upload the current API sketch and `UnoSerialTest` controller to use configured
devices on UNO D3–D12. Add each device in the server's local `/admin` panel and
wait for configuration confirmation before sending a command. The server maps
device IDs to output pins; both boards validate the wire command and the UNO
acknowledges it. USB text and phone commands use the same output protocol.
See [device configuration](../../server/README.md#configurable-onoff-devices)
for pin assignments, active-low outputs and configuration retries.

## DHT22 readings for AI

Upload the updated `UnoSerialTest` controller, from `src/firmware/serial-link/UnoSerialTest`.
Install Adafruit DHT sensor library 1.4.6 and its Unified Sensor dependency on the
UNO. With a bare DHT22's vented front facing you and pins downward, left to right:
1 VCC → UNO 5V; 2 DATA → D2; 3 NC → disconnected; 4 GND → UNO GND. Add 10 kΩ
between pins 1 and 2. Keep the existing level converter/UART wiring unchanged.

UNO samples every 2.5 seconds and logs readings on its USB monitor. Heltec asks
`GET_STATS` before each USB text request. UNO replies `STATS <C> <RH%> <ageMs>` or
`ERR SENSOR_UNAVAILABLE`. Failed samples invalidate the previous reading.
Heltec checks range and age, adds serial round-trip time conservatively, and sends
valid readings as a structured `sensors` object. A missing/bad/stale snapshot is
omitted, and the AI is explicitly told current readings are unavailable. The
snapshot describes conditions at request submission, not after AI processing.

The updated server must be running. Ask in Heltec Serial Monitor (115200 + Newline):
`Mis on toas temperatuur ja õhuniiskus?` or `What are the current sensor readings?`.
Serial shows the snapshot sent to the AI; the OLED shows the response. The model
is instructed to answer reading questions with ANSWER/NONE. If an exact phrase rule
instead returns REPORT_TEMPERATURE, Heltec fetches and displays an actual reading
locally rather than forwarding an unsupported command. Other existing light
commands still work. Exact fixed-response phrase rules can override AI answers.

Restart the server after updating it unless it is running in watch mode.

## Phone voice bridge

The sketch now connects Wi-Fi in the background and polls the server every second
for phone commands and display-only replies. USB Serial text input remains available. Upload the current
sketch and use the server's HTTPS browser console on your phone; follow the
[phone setup and acceptance checks](../../server/README.md#phone--heltec--uno-light-control).
LIGHT_ON, LIGHT_OFF and configured on/off output commands are dispatched. No
microphone or button wiring is required. UART wiring is unchanged; both boards
need the current firmware for configured outputs.

Each claimed output command gets one UART attempt with a two-second acknowledgement
limit. The OLED displays execution/confirmation or an error. Result upload may be
retried for up to 15 seconds, without repeating the UART command. Failed polling
is retried automatically; Wi-Fi reconnect attempts run every 15 seconds without
waiting in a connection loop. HTTP operations are synchronous but bounded by
an 8-second connection timeout, a 2-second read timeout and a 10-second TLS handshake timeout. USB text
requests retain their existing longer AI timeouts, so phone work may expire while
a USB request is in progress. Send one request at a time.

The bridge assumes one controller and an in-memory server queue. Pending work
expires and uncertain work is never replayed. Verified TLS and device authentication are required as described above and in
the server guide.

General phone replies now use display-only deliveries (`task: "display"`,
`command: "NONE"`). They appear on the OLED with ANSWER/UNSUPPORTED titles and the
existing paging behavior. Confirmation means the OLED was initialized and the
reply was rendered; it does not assert a UART action or detect a disconnected
panel after startup. Update the server and sketch together.

The phone bridge also reads UNO stats roughly every five seconds, publishes fresh
DHT22 readings with its polling requests, and explicitly invalidates unavailable
readings. Sensor timeouts can add up to two seconds to a poll; result uploads take
priority over sensor sampling. No new wiring or UNO firmware change is required
if the existing DHT22/GET_STATS setup already works. USB sensor requests keep their
existing direct behavior.

## Secure connection diagnostics

`Syncing clock` means the board is waiting for internet/NTP access; it cannot
validate certificate dates yet. `Auth rejected` means HTTP 401/403: check that the
server and `DeviceAuth.h` use the same token and the server's configured public
origin matches its HTTPS URL. `Server/TLS error` means check internet, tunnel,
certificate and server availability. Result delivery retries never repeat a UART
action. On server restart, phone sessions must log in again and queued work is
not replayed. Rotate a leaked device token through the provisioning script and
re-upload. Certificate roots are public; credential headers and compiled binaries
must stay private.

For the current hotspot setup, the phone keeps using ngrok HTTPS, while the board
uses `https://SERVER-LAN-IP:3443` with a private local CA in ignored `DeviceTrust.h`.
See [local device HTTPS setup](../../server/README.md#local-verified-https-for-the-esp32-current-setup).
The header selects the local trust root instead of `TrustedRoots.h`; private keys
are never installed on the board. Keep this public CA header beside the sketch
when transferring your locally provisioned build. A changed server IP requires
regenerating the IP certificate and updating/re-uploading the board URL. Normal
certificate renewal keeps the existing CA. Direct ngrok TLS failed from the board
on this network even with the newer core; certificate checks were not bypassed.
