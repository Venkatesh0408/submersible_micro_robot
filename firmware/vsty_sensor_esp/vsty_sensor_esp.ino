/*
 * ============================================================================
 * VSTY — Submersible Micro Robot (Project Aqua)
 * ESP32 / ESP8266 Live Sensor Telemetry Node (Local HTTP + Direct-to-Cloud)
 * ============================================================================
 *
 * WORKS BOTH WAYS (NO PYTHON GATEWAY NEEDED):
 * 1. Localhost (http://localhost:3000): Serves JSON on GET /data (Port 80).
 * 2. Render Cloud (https://submersible-micro-robot.onrender.com):
 *    Set DIRECT_CLOUD_RELAY = true and paste your 30-day token from
 *    Dashboard -> 30d ESP Token to push readings directly over hotspot Wi-Fi.
 * ============================================================================
 */

#ifdef ESP32
  #include <WiFi.h>
  #include <WebServer.h>
  #include <HTTPClient.h>
  #include <WiFiClientSecure.h>
  WebServer server(80);
#else
  #include <ESP8266WiFi.h>
  #include <ESP8266WebServer.h>
  #include <ESP8266HTTPClient.h>
  #include <WiFiClientSecureBearSSL.h>
  ESP8266WebServer server(80);
#endif

// 1. Wi-Fi Credentials (same hotspot as laptop/dashboard)
const char* WIFI_SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

// 2. Direct-to-Render Cloud Relay (set true to skip laptop gateway)
const bool  DIRECT_CLOUD_RELAY = false;
const char* CLOUD_SERVER_URL   = "https://submersible-micro-robot.onrender.com";
const char* CLOUD_RELAY_TOKEN  = "PASTE_30D_ESP_TOKEN_HERE";
const unsigned long PUSH_INTERVAL_MS = 1500;

// Example sensor pins (adjust to match your wired sensors)
const int ANALOG_PIN = A0;

String buildSensorJson() {
  int rawAdc = analogRead(ANALOG_PIN);
  float voltage = (rawAdc / 1023.0f) * 3.3f;
  float turbidity = max(0.0f, (3.3f - voltage) * 300.0f);

  // Replace placeholder formulas with your actual DS18B20 / pH / depth sensors
  String json = "{";
  json += "\"turbidity\":" + String(turbidity, 1) + ",";
  json += "\"voltage\":" + String(voltage, 2) + ",";
  json += "\"rawAdc\":" + String(rawAdc) + ",";
  json += "\"rssi\":" + String(WiFi.RSSI());
  json += "}";
  return json;
}

void handleData() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.send(200, "application/json", buildSensorJson());
}

void pushToCloudIfEnabled() {
  if (!DIRECT_CLOUD_RELAY || WiFi.status() != WL_CONNECTED) return;
  static unsigned long lastPush = 0;
  if (millis() - lastPush < PUSH_INTERVAL_MS) return;
  lastPush = millis();

  String rawJson = buildSensorJson();
  rawJson.replace("\"", "\\\"");
  String payload = "{\"rawBody\":\"" + rawJson + "\",\"contentType\":\"application/json\",\"sourcePath\":\"/data\",\"httpStatus\":200}";

#ifdef ESP32
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  if (http.begin(client, String(CLOUD_SERVER_URL) + "/api/sensors/live/relay/push")) {
    http.setTimeout(3000);
    http.addHeader("Content-Type", "application/json");
    http.addHeader("Authorization", String("Bearer ") + CLOUD_RELAY_TOKEN);
    http.POST(payload);
    http.end();
  }
#else
  std::unique_ptr<BearSSL::WiFiClientSecure> client(new BearSSL::WiFiClientSecure);
  client->setInsecure();
  HTTPClient http;
  if (http.begin(*client, String(CLOUD_SERVER_URL) + "/api/sensors/live/relay/push")) {
    http.setTimeout(3000);
    http.addHeader("Content-Type", "application/json");
    http.addHeader("Authorization", String("Bearer ") + CLOUD_RELAY_TOKEN);
    http.POST(payload);
    http.end();
  }
#endif
}

void setup() {
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting to Wi-Fi");
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.print("\nSensor ESP IP: ");
  Serial.println(WiFi.localIP());

  server.on("/", HTTP_GET, handleData);
  server.on("/data", HTTP_GET, handleData);
  server.begin();
}

void loop() {
  server.handleClient();
  pushToCloudIfEnabled();
}
