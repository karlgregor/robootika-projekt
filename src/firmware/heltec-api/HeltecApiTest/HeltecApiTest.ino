#include <Arduino.h>
#include <Network.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <ArduinoJson.h>
#include <math.h>
#include <time.h>
#include "TrustedRoots.h"
#if __has_include("DeviceTrust.h")
#include "DeviceTrust.h"
#define ACTIVE_ROOT_CA DEVICE_ROOT_CA
#else
#define ACTIVE_ROOT_CA API_ROOT_CA
#endif
#include "DeviceAuth.h"
#include "SensorSnapshot.h"
#include "secrets.h"
constexpr int OLED_SDA = 17;
constexpr int OLED_SCL = 18;
constexpr int OLED_RESET = 21;
constexpr int VEXT = 36;
constexpr int UNO_RX = 5;
constexpr int UNO_TX = 4;
constexpr uint32_t UNO_ACK_TIMEOUT_MS = 2000;
const char *API_ALPN[] = {"http/1.1", nullptr};
HardwareSerial unoLink(1);
Adafruit_SSD1306 display(128, 64, &Wire, OLED_RESET);
bool displayReady = false;
uint32_t lastPageChange = 0;
String replyText;
String responseCommand;
size_t replyPage = 0;
constexpr size_t PAGE_CHARS = 21 * 5;
constexpr uint32_t WIFI_TIMEOUT_MS = 15000;
constexpr uint32_t PAGE_INTERVAL_MS = 4000;
constexpr size_t MAX_QUERY_BYTES = 1000;
String serialInput;
bool discardInputLine = false;
String oledText(String text) {
  const char *from[] = {"õ", "ä", "ö", "ü", "Õ", "Ä", "Ö", "Ü", "š", "ž", "Š", "Ž", "–", "—", "“", "”", "’"};
  const char *to[] = {"o", "a", "o", "u", "O", "A", "O", "U", "s", "z", "S", "Z", "-", "-", "\"", "\"", "'"};
  for (size_t i = 0; i < sizeof(from) / sizeof(from[0]); ++i) text.replace(from[i], to[i]);
  String ascii;
  for (size_t i = 0; i < text.length(); ++i) {
    const uint8_t c = text[i];
    if (c == '\n' || c == '\r' || c == '\t') ascii += ' ';
    else if (c >= 32 && c < 127) ascii += char(c);
    else if ((c & 0xC0) != 0x80) ascii += '?';
  }
  return ascii;
}

void showMessage(const String &title, const String &body) {
  Serial.println(title + ": " + body);
  if (!displayReady) return;
  display.clearDisplay();
  display.setCursor(0, 0);
  display.println(oledText(title).substring(0, 21));
  display.drawLine(0, 9, 127, 9, SSD1306_WHITE);
  display.setCursor(0, 16);
  display.print(oledText(body).substring(0, PAGE_CHARS));
  display.display();
}

void showReply() {
  const size_t pages = (replyText.length() + PAGE_CHARS - 1) / PAGE_CHARS;
  showMessage(responseCommand + " " + String(replyPage + 1) + "/" + String(pages),
              replyText.substring(replyPage * PAGE_CHARS, (replyPage + 1) * PAGE_CHARS));
}
bool unoRejected = false;
bool supportedOutputCommand(const String &command) {
  if (command == "LIGHT_ON" || command == "LIGHT_OFF") return true;
  unsigned int mask, low, pin, on;
  char extra;
  return command.length() < 63 &&
    sscanf(command.c_str(), "OUTPUT %u %u %u %u %c", &mask, &low, &pin, &on, &extra) == 4 &&
    !(mask & ~0x1FF8u) && !(low & ~mask) && on <= 1 && (pin == 0 ? on == 0 : (pin >= 3 && pin <= 12 && (mask & (1u << pin))));
}
bool executeOutputCommand(const String &command) {
  unoRejected = false;
  if (!supportedOutputCommand(command)) return false;
  while (unoLink.available()) unoLink.read();
  unoLink.println(command);
  Serial.println("Sent to UNO: " + command);
  const String expected = "OK " + command;
  String line;
  bool discardLine = false;
  const uint32_t started = millis();
  while (millis() - started < UNO_ACK_TIMEOUT_MS) {
    while (unoLink.available()) {
      const char c = static_cast<char>(unoLink.read());
      if (c == '\r') continue;
      if (c == '\n') {
        if (!discardLine && line.length() > 0) {
          Serial.println("UNO: " + line);
          if (line == expected) return true;
          if (line.startsWith("ERR ")) { unoRejected = true; return false; }
        }
        line = "";
        discardLine = false;
      } else if (!discardLine) {
        if (line.length() < 63) line += c;
        else discardLine = true;
      }
    }
    delay(1);
  }
  Serial.println("UNO acknowledgement timed out; output state unknown.");
  return false;
}

SensorSnapshot readSensorSnapshot() {
  SensorSnapshot result;
  while (unoLink.available()) unoLink.read();
  unoLink.println("GET_STATS");
  String line;
  bool discardLine = false;
  const uint32_t started = millis();
  while (millis() - started < UNO_ACK_TIMEOUT_MS) {
    while (unoLink.available()) {
      const char c = static_cast<char>(unoLink.read());
      if (c == '\r') continue;
      if (c == '\n') {
        if (!discardLine && line.length() > 0) {
          Serial.println("UNO: " + line);
          unsigned long age = 0;
          char extra;
          if (sscanf(line.c_str(), "STATS %f %f %lu %c", &result.temperatureC,
                     &result.humidityPercent, &age, &extra) == 3 &&
              isfinite(result.temperatureC) && isfinite(result.humidityPercent) &&
              result.temperatureC >= -40 && result.temperatureC <= 80 &&
              result.humidityPercent >= 0 && result.humidityPercent <= 100 && age <= 9000) {
            result.ageMs = age + (millis() - started);
            result.receivedAt = millis();
            result.available = result.ageMs <= 10000;
            return result;
          }
          if (line.startsWith("ERR ")) return result;
        }
        line = "";
        discardLine = false;
      } else if (!discardLine) {
        if (line.length() < 95) line += c;
        else discardLine = true;
      }
    }
    delay(1);
  }
  Serial.println("No valid sensor snapshot; AI will be told readings are unavailable.");
  return result;
}

bool connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return true;
  showMessage("WiFi", "Connecting...");
  if (WIFI_PASSWORD[0] == '\0') {
    WiFi.begin(WIFI_SSID);
  } else {
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
  const uint32_t started = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - started < WIFI_TIMEOUT_MS) delay(100);
  if (WiFi.status() != WL_CONNECTED) {
    showMessage("WiFi failed", "Check 2.4 GHz/SSID. Send text again.");
    return false;
  }
  Serial.println("Board IP: " + WiFi.localIP().toString());
  return true;
}

// Certificate validity requires a synchronized clock. Never fall back to insecure TLS.
bool tlsClockReady() {
  if (time(nullptr) >= 1735689600) return true;
  static bool attempted = false;
  static uint32_t lastAttempt = 0;
  if (!attempted || millis() - lastAttempt >= 15000) {
    configTime(0, 0, "time.cloudflare.com", "pool.ntp.org");
    attempted = true;
    lastAttempt = millis();
    replyText = "";
    showMessage("Syncing clock", "HTTPS waits for NTP. Check internet connection.");
  }
  return false;
}

void queryApi(const String &query) {
  replyText = "";
  if (!connectWifi() || !tlsClockReady()) return;
  String baseUrl = API_BASE_URL;
  const bool useTls = baseUrl.startsWith("https://");
  if (!useTls) {
    showMessage("URL error", "Verified HTTPS required. Update API_BASE_URL.");
    return;
  }
  while (baseUrl.endsWith("/")) baseUrl.remove(baseUrl.length() - 1);
  WiFiClient plainClient;
  WiFiClientSecure secureClient;
  if (useTls) {
    secureClient.setCACert(ACTIVE_ROOT_CA);
    secureClient.setAlpnProtocols(API_ALPN);
    secureClient.setHandshakeTimeout(15);
  }
  WiFiClient &client = useTls ? static_cast<WiFiClient &>(secureClient) : plainClient;
  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(30000);
  if (!http.begin(client, baseUrl + "/api/v1/interpret-text")) {
    showMessage("HTTP error", "Invalid API URL. Send text again.");
    return;
  }
  http.addHeader("Authorization", String("Bearer ") + DEVICE_API_TOKEN);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("ngrok-skip-browser-warning", "true");
  showMessage("Reading sensor", "Requesting UNO stats...");
  const SensorSnapshot sensors = readSensorSnapshot();
  JsonDocument request;
  request["text"] = query;
  const uint32_t sensorAge = sensors.ageMs + (millis() - sensors.receivedAt);
  if (sensors.available && sensorAge <= 10000) {
    request["sensors"]["temperatureC"] = sensors.temperatureC;
    request["sensors"]["humidityPercent"] = sensors.humidityPercent;
    request["sensors"]["ageMs"] = sensorAge;
    Serial.printf("Sending snapshot: %.1f C, %.1f %% RH, age %lu ms\n",
                  sensors.temperatureC, sensors.humidityPercent, static_cast<unsigned long>(sensorAge));
  } else Serial.println("Sensor unavailable; sending query without measurements.");
  String body;
  serializeJson(request, body);
  showMessage("Sending query", query);
  const uint32_t started = millis();
  const int status = http.POST(body);
  const String payload = status > 0 ? http.getString() : HTTPClient::errorToString(status);
  http.end();
  Serial.printf("HTTP %d (%lu ms)\n", status, static_cast<unsigned long>(millis() - started));
  Serial.println(payload);
  if (status != 200) {
    showMessage("HTTP " + String(status), status < 0 ? payload : "See Serial log. Send text again.");
    return;
  }
  JsonDocument response;
  if (deserializeJson(response, payload) || !response["replyText"].is<const char *>() ||
      !response["command"].is<const char *>() ||
      !response["kind"].is<const char *>()) {
    showMessage("JSON error", "Missing response fields. Send text again.");
    return;
  }
  const String kind = response["kind"].as<String>();
  const String command = response["command"].as<String>();
  const String wire = (command.startsWith("DEVICE:") || command == "CONFIGURE_OUTPUTS") ? String(response["hardwareCommand"] | "") : command;
  const String text = oledText(response["replyText"].as<String>());
  if (text.isEmpty()) {
    showMessage("Empty reply", "Send text again.");
    return;
  }
  if (kind == "DEVICE_COMMAND" && command == "REPORT_TEMPERATURE") {
    const SensorSnapshot latest = readSensorSnapshot();
    if (!latest.available) {
      showMessage("Sensor unavailable", "Check DHT22 wiring and UNO. Send text again.");
      return;
    }
    replyText = String(latest.temperatureC, 1) + " C / " + String(latest.humidityPercent, 1) + " % RH";
    responseCommand = "DHT22 reading";
    replyPage = 0;
    lastPageChange = millis();
    showReply();
    return;
  }
  if (kind == "DEVICE_COMMAND") {
    if (!supportedOutputCommand(wire)) {
      showMessage("Not implemented", command + ": unsupported output.");
      return;
    }
    showMessage("Waiting for UNO", command);
    if (!executeOutputCommand(wire)) {
      showMessage("UNO unconfirmed", "Output state unknown. Check UNO/wiring before retrying.");
      return;
    }
    responseCommand = (command.startsWith("DEVICE:") || command == "CONFIGURE_OUTPUTS") ? "Output confirmed" : (command == "LIGHT_ON" ? "LED ON confirmed" : "LED OFF confirmed");
  } else if ((kind == "ANSWER" || kind == "UNSUPPORTED") && command == "NONE") {
    responseCommand = kind;
  } else {
    showMessage("Invalid response", "Inconsistent kind/command; no action sent.");
    return;
  }
  replyText = text;
  replyPage = 0;
  lastPageChange = millis();
  showReply();
}

// Background phone bridge. One claim, one UART attempt. Result retries never
// repeat the UART command. All timings use millis(), so wall-clock sync is unnecessary.
String pendingResultId;
String pendingResultBody;
uint32_t pendingResultStarted = 0;
uint32_t lastDevicePoll = 0;
uint32_t lastWifiAttempt = 0;
bool wifiAttempted = false;
bool bridgeUnavailable = false;
SensorSnapshot bridgeSensors;
uint32_t lastSensorRead = 0;
bool sensorReadAttempted = false;

int deviceRequest(const String &path, const String &body, String &payload) {
  String base = API_BASE_URL;
  while (base.endsWith("/")) base.remove(base.length() - 1);
  const bool tls = base.startsWith("https://");
  if (!tls || !tlsClockReady()) return -1;
  WiFiClient plain;
  WiFiClientSecure secure;
  if (tls) {
    secure.setCACert(ACTIVE_ROOT_CA);
    secure.setAlpnProtocols(API_ALPN);
    secure.setHandshakeTimeout(10);
  }
  WiFiClient &client = tls ? static_cast<WiFiClient &>(secure) : plain;
  HTTPClient http;
  http.setConnectTimeout(8000);
  http.setTimeout(2000);
  if (!http.begin(client, base + path)) return -1;
  http.addHeader("Authorization", String("Bearer ") + DEVICE_API_TOKEN);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("ngrok-skip-browser-warning", "true");
  const int code = http.POST(body);
  if (code < 0) {
    char tlsError[160];
    secure.lastError(tlsError, sizeof(tlsError));
    Serial.printf("Device HTTP %d, TLS: %s, clock %lu\n", code, tlsError, static_cast<unsigned long>(time(nullptr)));
  }
  if (code > 0) payload = http.getString();
  http.end();
  return code;
}

void servicePhoneBridge() {
  if (WiFi.status() != WL_CONNECTED) {
    if (!bridgeUnavailable) {
      replyText = "";
      showMessage("WiFi offline", "Reconnecting. Phone commands may expire.");
      bridgeUnavailable = true;
    }
    if (!wifiAttempted || millis() - lastWifiAttempt >= WIFI_TIMEOUT_MS) {
      lastWifiAttempt = millis();
      wifiAttempted = true;
      WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
      Serial.println("Phone bridge: reconnecting WiFi in background.");
    }
    return;
  }
  if (!tlsClockReady()) return;
  if (millis() - lastDevicePoll < 1000) return;
  lastDevicePoll = millis();
  String payload;
  if (!pendingResultId.isEmpty()) {
    if (millis() - pendingResultStarted >= 15000) {
      Serial.println("Result delivery expired; server outcome may be unknown. No UART retry.");
      pendingResultId = "";
      pendingResultBody = "";
      return;
    }
    const int status = deviceRequest("/api/v1/device/results/" + pendingResultId, pendingResultBody, payload);
    if (status == 200 || status == 409) {
      pendingResultId = "";
      pendingResultBody = "";
    }
    return;
  }
  if (!sensorReadAttempted || millis() - lastSensorRead >= 5000) {
    bridgeSensors = readSensorSnapshot();
    lastSensorRead = millis();
    sensorReadAttempted = true;
  }
  JsonDocument poll;
  const uint32_t sensorAge = bridgeSensors.ageMs + (millis() - bridgeSensors.receivedAt);
  if (bridgeSensors.available && sensorAge <= 10000) {
    poll["sensors"]["temperatureC"] = bridgeSensors.temperatureC;
    poll["sensors"]["humidityPercent"] = bridgeSensors.humidityPercent;
    poll["sensors"]["ageMs"] = sensorAge;
  } else poll["sensors"] = nullptr;
  String pollBody;
  serializeJson(poll, pollBody);
  const uint32_t started = millis();
  const int pollStatus = deviceRequest("/api/v1/device/next", pollBody, payload);
  if (pollStatus != 200) {
    if (!bridgeUnavailable) {
      replyText = "";
      showMessage(pollStatus == 401 || pollStatus == 403 ? "Auth rejected" : "Server/TLS error", "Retrying. Check token, CA, server and URL.");
      bridgeUnavailable = true;
    }
    return;
  }
  if (bridgeUnavailable) {
    bridgeUnavailable = false;
    showMessage("Ready", "Phone bridge connected. USB text also ready.");
  }
  JsonDocument response;
  if (deserializeJson(response, payload)) return;
  JsonObject job = response["execution"].as<JsonObject>();
  if (job.isNull() || !job["id"].is<const char *>() || !job["command"].is<const char *>() ||
      !job["executeWithinMs"].is<unsigned int>()) return;
  const String id = job["id"].as<String>();
  if (id.length() != 36) return;
  const String command = job["command"].as<String>();
  const String wire = (command.startsWith("DEVICE:") || command == "CONFIGURE_OUTPUTS") ? String(job["hardwareCommand"] | "") : command;
  const String task = job["task"] | "command";
  const String kind = job["kind"] | "DEVICE_COMMAND";
  replyText = "";
  String outcome = "failed";
  String message;
  if (millis() - started >= job["executeWithinMs"].as<uint32_t>()) {
    message = "Command delivery was too slow; no UART command sent.";
    showMessage("Command expired", message);
  } else if (task == "display" && command == "NONE" && (kind == "ANSWER" || kind == "UNSUPPORTED")) {
    const String text = job["replyText"] | "";
    if (!displayReady || text.isEmpty()) {
      message = "OLED unavailable or reply empty. Reply was not displayed.";
      showMessage("Display failed", message);
    } else {
      responseCommand = kind;
      replyText = oledText(text);
      replyPage = 0;
      lastPageChange = millis();
      showReply();
      outcome = "succeeded";
      message = "Reply displayed on ESP32 OLED. No hardware action requested.";
    }
  } else if (task != "command" || kind != "DEVICE_COMMAND" || !supportedOutputCommand(wire)) {
    message = "Command not implemented; no UART command sent.";
    showMessage("Not implemented", command);
  } else {
    showMessage("Executing", command);
    if (executeOutputCommand(wire)) {
      outcome = "succeeded";
      message = "UNO confirmed " + command + ".";
      responseCommand = (command.startsWith("DEVICE:") || command == "CONFIGURE_OUTPUTS") ? "Output confirmed" : (command == "LIGHT_ON" ? "LED ON confirmed" : "LED OFF confirmed");
      replyText = oledText(job["replyText"] | "UNO confirmed.");
      replyPage = 0;
      lastPageChange = millis();
      showReply();
    } else {
      outcome = unoRejected ? "failed" : "unknown";
      message = unoRejected ? "UNO rejected the command; check the UNO firmware." : "UNO did not confirm execution. Output state unknown; check wiring before retrying.";
      showMessage(unoRejected ? "UNO rejected" : "UNO unconfirmed", message);
    }
  }
  JsonDocument result;
  result["status"] = outcome;
  result["message"] = message;
  pendingResultBody = "";
  serializeJson(result, pendingResultBody);
  pendingResultId = id;
  pendingResultStarted = millis();
}

void setup() {
  Serial.begin(115200);
  unoLink.begin(9600, SERIAL_8N1, UNO_RX, UNO_TX);
  pinMode(VEXT, OUTPUT);
  digitalWrite(VEXT, LOW);
  delay(100);
  Wire.begin(OLED_SDA, OLED_SCL);
  displayReady = display.begin(SSD1306_SWITCHCAPVCC, 0x3C, true, false);
  if (displayReady) {
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    display.setTextWrap(true);
  } else Serial.println("OLED initialization failed; continuing with Serial.");
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  serialInput.reserve(MAX_QUERY_BYTES);
  showMessage("Ready", "Phone bridge active. USB text also ready.");
  Serial.println("Enter a query and send with Newline (or Both NL & CR). No startup request.");
}

void loop() {
  while (Serial.available()) {
    const char c = static_cast<char>(Serial.read());
    if (c == '\r' || c == '\n') {
      if (discardInputLine) {
        Serial.println("Input too long (maximum 1000 UTF-8 bytes); line discarded.");
      } else {
        serialInput.trim();
        if (serialInput.length() > 0) {
          queryApi(serialInput);
          Serial.println("Ready for the next query.");
        }
      }
      serialInput = "";
      discardInputLine = false;
    } else if (!discardInputLine) {
      if (serialInput.length() < MAX_QUERY_BYTES) serialInput += c;
      else {
        serialInput = "";
        discardInputLine = true;
      }
    }
  }
  if (replyText.length() > PAGE_CHARS && millis() - lastPageChange >= PAGE_INTERVAL_MS) {
    replyPage = (replyPage + 1) % ((replyText.length() + PAGE_CHARS - 1) / PAGE_CHARS);
    lastPageChange = millis();
    showReply();
  }
  servicePhoneBridge();
  delay(10);
}
