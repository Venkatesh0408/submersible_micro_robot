/*
 * ============================================================================
 * VSTY — Submersible Micro Robot (Project Aqua)
 * ESP32 / ESP8266 Live Sensor Telemetry Node (Option A: Direct-to-Cloud)
 * ============================================================================
 *
 * WORKS BOTH WAYS (NO PYTHON GATEWAY NEEDED):
 * 1. Localhost (http://localhost:3000): Serves JSON on GET / and GET /data (Port 80).
 * 2. Render Cloud (https://submersible-micro-robot.onrender.com):
 *    Pushes readings directly to /api/sensors/live/relay/push every 1.5s.
 *
 * QUICK SETUP:
 * 1. Set WIFI_SSID and WIFI_PASSWORD to your 2.4 GHz phone hotspot / Wi-Fi.
 * 2. Open Render Dashboard -> 3-ESP Device Hub -> click "30d ESP Token".
 * 3. Paste that token into CLOUD_RELAY_TOKEN below.
 * 4. Upload to your Sensor ESP32 or ESP8266 (115200 baud Serial Monitor to verify).
 * ============================================================================
 */

#ifdef ESP32
  #include <WiFi.h>
  #include <WebServer.h>
  #include <HTTPClient.h>
  #include <WiFiClientSecure.h>
  WebServer server(80);
  const int ANALOG_PIN = 34;     // ESP32 ADC1 pin (safe with Wi-Fi enabled)
  const float ADC_MAX  = 4095.0f;
#else
  #include <ESP8266WiFi.h>
  #include <ESP8266WebServer.h>
  #include <ESP8266HTTPClient.h>
  #include <WiFiClientSecureBearSSL.h>
  ESP8266WebServer server(80);
  const int ANALOG_PIN = A0;     // ESP8266 NodeMCU analog pin
  const float ADC_MAX  = 1023.0f;
#endif

// 1. Hotspot / Router Wi-Fi (2.4 GHz — same hotspot as Motor ESP)
const char* WIFI_SSID     = "Army";
const char* WIFI_PASSWORD = "123456789";

// 2. Direct-to-Render Cloud Relay (paste token from Dashboard -> 30d ESP Token)
const bool  DIRECT_CLOUD_RELAY = true;
const char* CLOUD_SERVER_URL   = "https://submersible-micro-robot.onrender.com";
const char* CLOUD_RELAY_TOKEN  = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6MSwidXNlcm5hbWUiOiJ2ZW5rYXRlc2gwNDA4IiwicGhvbmUiOm51bGwsInJvbGUiOiJvcGVyYXRvciIsInB1cnBvc2UiOiJkZXZpY2UtcmVsYXkiLCJpYXQiOjE3OTg0MTg0MjcsImV4cCI6MTgwMTAxMDQyN30.OEnTkuripdZehBDUXqGQfH6NUsonN6wVZemOuX0Xn5Y";
const unsigned long PUSH_INTERVAL_MS = 1500;

unsigned long lastReconnectAttemptMs = 0;
unsigned long lastPushMs = 0;
unsigned long lastErrorLogMs = 0;
bool warnedMissingConfig = false;
bool warnedMissingToken = false;

bool isConfigured(const char* val, const char* placeholder) {
  return val != nullptr && val[0] != '\0' && strcmp(val, placeholder) != 0;
}

// Optional HC-SR04 / JSN-SR04T Ultrasonic Sensor (set USE_ULTRASONIC = true once wired)
const bool USE_ULTRASONIC = false;
#ifdef ESP32
  const int TRIG_PIN = 5;
  const int ECHO_PIN = 18;
#else
  const int TRIG_PIN = D5;   // GPIO14 on NodeMCU ESP8266
  const int ECHO_PIN = D6;   // GPIO12 on NodeMCU ESP8266 (use voltage divider from 5V Echo!)
#endif

float readUltrasonicCm() {
  if (!USE_ULTRASONIC) return -1.0f;
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  unsigned long duration = pulseIn(ECHO_PIN, HIGH, 25000UL);
  if (duration == 0) return -1.0f;
  return (duration * 0.0343f) / 2.0f;
}

String buildSensorJson() {
  int rawAdc = analogRead(ANALOG_PIN);
  float voltage = (rawAdc / ADC_MAX) * 3.3f;
  float turbidity = (3.3f - voltage) * 300.0f;
  if (turbidity < 0.0f) turbidity = 0.0f;

  // Replace/extend with your wired DS18B20 / pH / depth / ultrasonic sensors as needed
  String json = "{";
  json += "\"turbidity\":" + String(turbidity, 1) + ",";
  json += "\"voltage\":" + String(voltage, 2) + ",";
  json += "\"rawAdc\":" + String(rawAdc) + ",";
  if (USE_ULTRASONIC) {
    float distCm = readUltrasonicCm();
    if (distCm > 0.0f) {
      json += "\"distance\":" + String(distCm, 1) + ",";
    }
  }
  json += "\"rssi\":" + String(WiFi.RSSI());
  json += "}";
  return json;
}

void handleData() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.send(200, "application/json", buildSensorJson());
}

void pushToCloudIfEnabled() {
  if (!DIRECT_CLOUD_RELAY) return;
  if (!isConfigured(CLOUD_RELAY_TOKEN, "PASTE_30D_ESP_TOKEN_HERE")) {
    if (!warnedMissingToken) {
      Serial.println("[CLOUD] Set CLOUD_RELAY_TOKEN (from Dashboard -> 30d ESP Token) to push readings to Render.");
      warnedMissingToken = true;
    }
    return;
  }
  if (WiFi.status() != WL_CONNECTED) return;
  if (millis() - lastPushMs < PUSH_INTERVAL_MS) return;
  lastPushMs = millis();

  unsigned long startMs = millis();
  String rawJson = buildSensorJson();
  String escaped = rawJson;
  escaped.replace("\"", "\\\"");
  String payload = "{\"rawBody\":\"" + escaped +
                   "\",\"contentType\":\"application/json\",\"sourcePath\":\"/data\",\"httpStatus\":200}";

  String url = String(CLOUD_SERVER_URL) + "/api/sensors/live/relay/push";
  int code = -1;
  String errText = "";

#ifdef ESP32
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  if (http.begin(client, url)) {
    http.setTimeout(4000);
    http.addHeader("Content-Type", "application/json");
    http.addHeader("Authorization", String("Bearer ") + CLOUD_RELAY_TOKEN);
    code = http.POST(payload);
    if (code < 0) errText = http.errorToString(code);
    http.end();
  }
#else
  std::unique_ptr<BearSSL::WiFiClientSecure> client(new BearSSL::WiFiClientSecure);
  client->setInsecure();
  client->setBufferSizes(1024, 1024);
  HTTPClient http;
  if (http.begin(*client, url)) {
    http.setTimeout(4000);
    http.addHeader("Content-Type", "application/json");
    http.addHeader("Authorization", String("Bearer ") + CLOUD_RELAY_TOKEN);
    code = http.POST(payload);
    if (code < 0) errText = http.errorToString(code);
    http.end();
  }
#endif

  if (code == 200) {
    Serial.printf("[CLOUD] Sensor push OK (%lums): %s\n", millis() - startMs, rawJson.c_str());
  } else if (millis() - lastErrorLogMs > 5000) {
    lastErrorLogMs = millis();
    if (code == 401 || code == 403) {
      Serial.printf("[CLOUD] Sensor push rejected (HTTP %d). Generate a fresh 30d ESP Token in the dashboard.\n", code);
    } else {
      Serial.printf("[CLOUD] Sensor push failed HTTP %d (%s)\n", code, errText.c_str());
    }
  }
}

void maintainWiFi() {
  if (!isConfigured(WIFI_SSID, "YOUR_WIFI_SSID")) return;
  if (WiFi.status() == WL_CONNECTED) return;
  if (millis() - lastReconnectAttemptMs < 10000) return;
  lastReconnectAttemptMs = millis();
  Serial.println("[WiFi] Lost connection. Reconnecting to hotspot...");
  WiFi.reconnect();
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("=== VSTY Live Sensor Node (Option A) ===");

  if (USE_ULTRASONIC) {
    pinMode(TRIG_PIN, OUTPUT);
    pinMode(ECHO_PIN, INPUT);
  }

  if (!isConfigured(WIFI_SSID, "YOUR_WIFI_SSID")) {
    Serial.println("[WiFi] Set WIFI_SSID and WIFI_PASSWORD before uploading.");
    warnedMissingConfig = true;
  } else {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.persistent(false);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    Serial.printf("[WiFi] Connecting to hotspot '%s'", WIFI_SSID);
    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 40) {
      delay(500);
      Serial.print(".");
      attempts++;
    }
    Serial.println();
    if (WiFi.status() == WL_CONNECTED) {
      Serial.print("[WiFi] Connected! Sensor ESP IP: ");
      Serial.println(WiFi.localIP());
    } else {
      Serial.println("[WiFi] Initial connection timed out; will keep retrying in loop().");
    }
  }

  server.on("/", HTTP_GET, handleData);
  server.on("/data", HTTP_GET, handleData);
  server.begin();
  Serial.println("[HTTP] Local sensor server started on Port 80 (/data)");
}

void loop() {
  server.handleClient();
  if (!warnedMissingConfig) {
    maintainWiFi();
    pushToCloudIfEnabled();
  }
}
