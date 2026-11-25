#include <Arduino.h>
#include <string.h>
#include <stdio.h>
#include <DHT.h>
constexpr unsigned long LINK_BAUD = 9600;
DHT sensor(2, DHT22);
constexpr uint32_t SAMPLE_INTERVAL_MS = 2500;
uint32_t lastSample = 0;
float temperatureC = NAN;
float humidityPercent = NAN;
bool sensorValid = false;
char command[64];
unsigned int outputMask = 0;
unsigned int activeLowMask = 0;
size_t commandLength = 0;
bool discardLine = false;

void handleCommand() {
  command[commandLength] = '\0';
  Serial.print("Received: ");
  Serial.println(command);
  if (strcmp(command, "GET_STATS") == 0) {
    if (!sensorValid || millis() - lastSample > 10000) {
      Serial1.println("ERR SENSOR_UNAVAILABLE");
    } else {
      Serial1.print("STATS ");
      Serial1.print(temperatureC, 1);
      Serial1.print(' ');
      Serial1.print(humidityPercent, 1);
      Serial1.print(' ');
      Serial1.println(millis() - lastSample);
    }
    return;
  }
  if (strncmp(command, "OUTPUT ", 7) == 0) {
    unsigned int mask, low, pin, on;
    char extra;
    // D0/D1: UART, D2: DHT22, D13: legacy LED. Reject the entire line before writes.
    if (sscanf(command, "OUTPUT %u %u %u %u %c", &mask, &low, &pin, &on, &extra) != 4 ||
        (mask & ~0x1FF8u) || (low & ~mask) || on > 1 || (pin == 0 ? on != 0 : (pin < 3 || pin > 12 || !(mask & (1u << pin))))) {
      Serial1.println("ERR INVALID_OUTPUT");
      return;
    }
    for (unsigned int p = 3; p <= 12; ++p) {
      const unsigned int bit = 1u << p;
      if ((outputMask & bit) && (!(mask & bit) || ((low ^ activeLowMask) & bit))) {
        digitalWrite(p, (activeLowMask & bit) ? HIGH : LOW);
        pinMode(p, INPUT);
      }
      if ((mask & bit) && (!(outputMask & bit) || ((low ^ activeLowMask) & bit))) {
        digitalWrite(p, (low & bit) ? HIGH : LOW);
        pinMode(p, OUTPUT);
      }
    }
    outputMask = mask;
    activeLowMask = low;
    if (pin != 0) digitalWrite(pin, (on != ((low & (1u << pin)) != 0)) ? HIGH : LOW);
    Serial1.print("OK ");
    Serial1.println(command);
    return;
  }
  if (strcmp(command, "LIGHT_ON") == 0) {
    digitalWrite(LED_BUILTIN, HIGH);
    Serial1.println("OK LIGHT_ON");
    Serial.println("LED ON; sent OK LIGHT_ON");
  } else if (strcmp(command, "LIGHT_OFF") == 0) {
    digitalWrite(LED_BUILTIN, LOW);
    Serial1.println("OK LIGHT_OFF");
    Serial.println("LED OFF; sent OK LIGHT_OFF");
  } else {
    Serial1.println("ERR UNKNOWN_COMMAND");
  }
}

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, LOW);
  Serial.begin(115200);
  Serial1.begin(LINK_BAUD);
  sensor.begin();
  lastSample = millis();
  Serial.println("UNO ready: Serial1 on D0 RX / D1 TX, 9600 baud");
}

void loop() {
  if (millis() - lastSample >= SAMPLE_INTERVAL_MS) {
    humidityPercent = sensor.readHumidity();
    temperatureC = sensor.readTemperature();
    lastSample = millis();
    sensorValid = !isnan(temperatureC) && !isnan(humidityPercent) &&
                  temperatureC >= -40 && temperatureC <= 80 &&
                  humidityPercent >= 0 && humidityPercent <= 100;
    if (sensorValid) {
      Serial.print("Temperature C: "); Serial.print(temperatureC, 1);
      Serial.print(" | Humidity %: "); Serial.println(humidityPercent, 1);
    } else Serial.println("DHT22 read failed; check sensor wiring/pull-up.");
  }
  while (Serial1.available()) {
    const char c = static_cast<char>(Serial1.read());
    if (c == '\r') continue;
    if (c == '\n') {
      if (discardLine) Serial1.println("ERR LINE_TOO_LONG");
      else if (commandLength > 0) handleCommand();
      commandLength = 0;
      discardLine = false;
    } else if (!discardLine) {
      if (commandLength < sizeof(command) - 1) command[commandLength++] = c;
      else discardLine = true;
    }
  }
}
