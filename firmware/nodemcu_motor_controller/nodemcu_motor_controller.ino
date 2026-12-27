/*
 * ============================================================================
 * VSTY — Submersible Micro Robot (Project Aqua)
 * NodeMCU ESP8266 + L298N Dual-Pair (4-Motor) Wi-Fi Controller Firmware
 * ============================================================================
 *
 * HARDWARE WIRING (Preserved from motors.ino):
 * - Pair 1 (Motors 1 & 2): IN1 = D0, IN2 = D7
 * - Pair 2 (Motors 3 & 4): IN3 = D3, IN4 = D4
 *
 * WI-FI MODES:
 * - Default AP Mode: SSID "Servo Control" / Password "12345678" -> IP 192.168.4.1
 * - Optional STA with AP fallback: Set USE_STATION_WIFI = true to join a shared
 *   2.4 GHz hotspot first, falling back to SoftAP if unreachable.
 *
 * HTTP ENDPOINTS (Port 80, CORS enabled):
 * - GET /              : Standalone mobile/desktop controller page
 * - GET /status        : JSON telemetry (pair1, pair2, ip, mode, uptimeMs)
 * - GET /p1forward     : Pair 1 Forward
 * - GET /p1reverse     : Pair 1 Reverse
 * - GET /p1stop        : Pair 1 Stop
 * - GET /p2forward     : Pair 2 Forward
 * - GET /p2reverse     : Pair 2 Reverse
 * - GET /p2stop        : Pair 2 Stop
 * - GET /allforward    : All Four Motors Forward
 * - GET /allreverse    : All Four Motors Reverse
 * - GET /left          : Turn Left (Pair 2 Forward, Pair 1 Stop)
 * - GET /right         : Turn Right (Pair 1 Forward, Pair 2 Stop)
 * - GET /stop          : Emergency / All Motors Stop
 * ============================================================================
 */

#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecureBearSSL.h>

// L298N Motor Driver Pins (NodeMCU ESP8266)
#define IN1 D0
#define IN2 D7
#define IN3 D3
#define IN4 D4

// Default SoftAP Configuration (IP: 192.168.4.1)
const char* AP_SSID     = "Servo Control";
const char* AP_PASSWORD = "12345678";

// Optional Station (Hotspot/Router) mode: keep false to boot directly to 192.168.4.1
const bool  USE_STATION_WIFI = false;
const char* STA_SSID         = "YOUR_WIFI_SSID";
const char* STA_PASSWORD     = "YOUR_WIFI_PASSWORD";

// Optional Direct-to-Cloud Relay (no laptop Python gateway needed when USE_STATION_WIFI = true)
// Paste your 30-day token from Dashboard -> 30d ESP Token
const bool  DIRECT_CLOUD_RELAY = false;
const char* CLOUD_SERVER_URL   = "https://submersible-micro-robot.onrender.com";
const char* CLOUD_RELAY_TOKEN  = "PASTE_30D_ESP_TOKEN_HERE";
const unsigned long CLOUD_POLL_INTERVAL_MS = 250;

// Optional Dead-Man Safety Timeout (ms). Set > 0 to auto-stop if idle; 0 disables auto-stop (latch mode).
const unsigned long MOTOR_SAFETY_TIMEOUT_MS = 0;

ESP8266WebServer server(80);

const char* pair1State = "STOP";
const char* pair2State = "STOP";
const char* lastStatusMessage = "Ready to control motors";
unsigned long lastCommandAtMs = 0;

// -----------------------------
// MOTOR HELPERS
// -----------------------------
void setPairPins(uint8_t pinA, uint8_t pinB, bool highA, bool highB) {
  digitalWrite(pinA, highA ? HIGH : LOW);
  digitalWrite(pinB, highB ? HIGH : LOW);
}

void pair1Forward() { setPairPins(IN1, IN2, true, false);  pair1State = "FORWARD"; }
void pair1Reverse() { setPairPins(IN1, IN2, false, true);  pair1State = "REVERSE"; }
void pair1Stop()    { setPairPins(IN1, IN2, false, false); pair1State = "STOP"; }

void pair2Forward() { setPairPins(IN3, IN4, true, false);  pair2State = "FORWARD"; }
void pair2Reverse() { setPairPins(IN3, IN4, false, true);  pair2State = "REVERSE"; }
void pair2Stop()    { setPairPins(IN3, IN4, false, false); pair2State = "STOP"; }

void allForward()   { pair1Forward(); pair2Forward(); }
void allReverse()   { pair1Reverse(); pair2Reverse(); }
void turnLeft()     { pair1Stop();    pair2Forward(); }
void turnRight()    { pair1Forward(); pair2Stop();    }
void stopAll()      { pair1Stop();    pair2Stop(); }

void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "*");
}

void sendCorsPreflight() {
  sendCorsHeaders();
  server.send(204, "text/plain", "");
}

void sendMotorResponse(const char* text) {
  lastStatusMessage = text;
  lastCommandAtMs = millis();
  sendCorsHeaders();
  server.send(200, "text/plain", text);
}

void registerMotorRoute(const char* uri, void (*action)(), const char* label) {
  server.on(uri, HTTP_ANY, [action, label]() {
    if (server.method() == HTTP_OPTIONS) {
      sendCorsPreflight();
      return;
    }
    action();
    sendMotorResponse(label);
  });
}

void handleStatus() {
  if (server.method() == HTTP_OPTIONS) {
    sendCorsPreflight();
    return;
  }
  bool staReady = (WiFi.getMode() == WIFI_STA && WiFi.status() == WL_CONNECTED);
  IPAddress activeIp = staReady ? WiFi.localIP() : WiFi.softAPIP();
  const char* modeName = staReady ? "STA" : "AP";
  char json[256];
  snprintf(json, sizeof(json),
           "{\"online\":true,\"controller\":\"nodemcu-esp8266-l298n\",\"mode\":\"%s\",\"ip\":\"%s\",\"pair1\":\"%s\",\"pair2\":\"%s\",\"lastCommand\":\"%s\",\"uptimeMs\":%lu}",
           modeName,
           activeIp.toString().c_str(),
           pair1State,
           pair2State,
           lastStatusMessage,
           millis());
  sendCorsHeaders();
  server.send(200, "application/json", json);
}

// -----------------------------
// STANDALONE WEB CONTROLLER
// -----------------------------
static const char INDEX_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>DC Motor Controller</title>
  <style>
    body { font-family: Arial; text-align: center; background: #eef2f7; margin: 0; padding: 15px; }
    h2 { color: #172554; }
    .card { background: white; padding: 18px; margin: 15px auto; max-width: 400px; border-radius: 15px; box-shadow: 0 3px 10px #ccc; }
    button { width: 30%; padding: 14px 5px; margin: 4px 1%; border: none; border-radius: 9px; color: white; font-size: 13px; font-weight: bold; cursor: pointer; }
    .forward { background: #16a34a; }
    .reverse { background: #dc2626; }
    .stop { background: #475569; }
    .all { background: #2563eb; }
    #status { color: #172554; font-weight: bold; margin: 20px; }
  </style>
</head>
<body>
  <h2>DC MOTOR CONTROLLER</h2>
  <div class="card">
    <h3>PAIR 1 - MOTOR 1 &amp; 2</h3>
    <button class="forward" onclick="control('p1forward')">FORWARD</button>
    <button class="reverse" onclick="control('p1reverse')">REVERSE</button>
    <button class="stop" onclick="control('p1stop')">STOP</button>
  </div>
  <div class="card">
    <h3>PAIR 2 - MOTOR 3 &amp; 4</h3>
    <button class="forward" onclick="control('p2forward')">FORWARD</button>
    <button class="reverse" onclick="control('p2reverse')">REVERSE</button>
    <button class="stop" onclick="control('p2stop')">STOP</button>
  </div>
  <div class="card">
    <h3>ALL FOUR MOTORS</h3>
    <button class="all" onclick="control('allforward')">FORWARD</button>
    <button class="reverse" onclick="control('allreverse')">REVERSE</button>
    <button class="stop" onclick="control('stop')">STOP ALL</button>
  </div>
  <p id="status">Ready to control motors</p>
  <script>
    function control(command) {
      fetch('/' + command)
        .then(response => response.text())
        .then(data => { document.getElementById('status').innerHTML = data; })
        .catch(() => { document.getElementById('status').innerHTML = 'Connection Error'; });
    }
  </script>
</body>
</html>
)rawliteral";

void handleRoot() {
  if (server.method() == HTTP_OPTIONS) {
    sendCorsPreflight();
    return;
  }
  sendCorsHeaders();
  server.send_P(200, "text/html", INDEX_HTML);
}

void setupWiFi() {
  if (USE_STATION_WIFI) {
    WiFi.mode(WIFI_STA);
    WiFi.begin(STA_SSID, STA_PASSWORD);
    Serial.printf("Connecting to WiFi '%s'", STA_SSID);
    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 25) {
      delay(400);
      Serial.print(".");
      attempts++;
    }
    Serial.println();
    if (WiFi.status() == WL_CONNECTED) {
      Serial.print("STA IP Address: ");
      Serial.println(WiFi.localIP());
      return;
    }
    Serial.println("STA failed; starting SoftAP fallback...");
  }

  WiFi.mode(WIFI_AP);
  WiFi.softAP(AP_SSID, AP_PASSWORD);
  Serial.println("WiFi AP Started");
  Serial.print("IP Address: ");
  Serial.println(WiFi.softAPIP());
}

void setup() {
  Serial.begin(115200);

  pinMode(IN1, OUTPUT);
  pinMode(IN2, OUTPUT);
  pinMode(IN3, OUTPUT);
  pinMode(IN4, OUTPUT);
  stopAll();

  setupWiFi();

  server.on("/", HTTP_ANY, handleRoot);
  server.on("/status", HTTP_ANY, handleStatus);

  registerMotorRoute("/p1forward",  pair1Forward, "Pair 1 Forward");
  registerMotorRoute("/p1reverse",  pair1Reverse, "Pair 1 Reverse");
  registerMotorRoute("/p1stop",     pair1Stop,    "Pair 1 Stopped");

  registerMotorRoute("/p2forward",  pair2Forward, "Pair 2 Forward");
  registerMotorRoute("/p2reverse",  pair2Reverse, "Pair 2 Reverse");
  registerMotorRoute("/p2stop",     pair2Stop,    "Pair 2 Stopped");

  registerMotorRoute("/allforward", allForward,   "All Motors Forward");
  registerMotorRoute("/allreverse", allReverse,   "All Motors Reverse");
  registerMotorRoute("/left",       turnLeft,     "Turning Left");
  registerMotorRoute("/right",      turnRight,    "Turning Right");
  registerMotorRoute("/stop",       stopAll,      "All Motors Stopped");

  server.begin();
  Serial.println("Web Server Started on Port 80");
}

void executeMotorRouteName(const String& route) {
  if (route == "/p1forward")       { pair1Forward(); lastStatusMessage = "Pair 1 Forward"; }
  else if (route == "/p1reverse")  { pair1Reverse(); lastStatusMessage = "Pair 1 Reverse"; }
  else if (route == "/p1stop")     { pair1Stop();    lastStatusMessage = "Pair 1 Stopped"; }
  else if (route == "/p2forward")  { pair2Forward(); lastStatusMessage = "Pair 2 Forward"; }
  else if (route == "/p2reverse")  { pair2Reverse(); lastStatusMessage = "Pair 2 Reverse"; }
  else if (route == "/p2stop")     { pair2Stop();    lastStatusMessage = "Pair 2 Stopped"; }
  else if (route == "/allforward") { allForward();   lastStatusMessage = "All Motors Forward"; }
  else if (route == "/allreverse") { allReverse();   lastStatusMessage = "All Motors Reverse"; }
  else if (route == "/left")       { turnLeft();     lastStatusMessage = "Turning Left"; }
  else if (route == "/right")      { turnRight();    lastStatusMessage = "Turning Right"; }
  else if (route == "/stop")       { stopAll();      lastStatusMessage = "All Motors Stopped"; }
  lastCommandAtMs = millis();
}

void pollCloudRelayIfEnabled() {
  if (!DIRECT_CLOUD_RELAY || !USE_STATION_WIFI || WiFi.status() != WL_CONNECTED) return;
  static unsigned long lastPollMs = 0;
  if (millis() - lastPollMs < CLOUD_POLL_INTERVAL_MS) return;
  lastPollMs = millis();

  std::unique_ptr<BearSSL::WiFiClientSecure> client(new BearSSL::WiFiClientSecure);
  client->setInsecure();
  HTTPClient http;
  String pollUrl = String(CLOUD_SERVER_URL) + "/api/motors/relay/poll";
  if (!http.begin(*client, pollUrl)) return;
  http.setTimeout(2500);
  http.addHeader("Authorization", String("Bearer ") + CLOUD_RELAY_TOKEN);
  int code = http.GET();
  if (code != 200) {
    http.end();
    return;
  }
  String body = http.getString();
  http.end();

  // Lightweight parse for {"commands":[{"seq":123,"paths":["/allforward"]}]}
  int pos = 0;
  while (true) {
    int seqIdx = body.indexOf("\"seq\":", pos);
    if (seqIdx < 0) break;
    long seq = body.substring(seqIdx + 6).toInt();
    int pIdx = body.indexOf("\"paths\":[", seqIdx);
    if (pIdx < 0) break;
    int arrEnd = body.indexOf("]", pIdx);
    if (arrEnd < 0) break;
    String pathsChunk = body.substring(pIdx + 9, arrEnd);

    int qStart = 0;
    while (true) {
      int s1 = pathsChunk.indexOf("\"", qStart);
      if (s1 < 0) break;
      int s2 = pathsChunk.indexOf("\"", s1 + 1);
      if (s2 < 0) break;
      executeMotorRouteName(pathsChunk.substring(s1 + 1, s2));
      qStart = s2 + 1;
    }

    if (seq > 0) {
      HTTPClient ackHttp;
      String ackUrl = String(CLOUD_SERVER_URL) + "/api/motors/relay/ack";
      if (ackHttp.begin(*client, ackUrl)) {
        ackHttp.setTimeout(2000);
        ackHttp.addHeader("Content-Type", "application/json");
        ackHttp.addHeader("Authorization", String("Bearer ") + CLOUD_RELAY_TOKEN);
        ackHttp.POST("{\"seq\":" + String(seq) + ",\"success\":true,\"responseText\":\"OK\"}");
        ackHttp.end();
      }
    }
    pos = arrEnd + 1;
  }
}

void loop() {
  server.handleClient();
  pollCloudRelayIfEnabled();

  if (MOTOR_SAFETY_TIMEOUT_MS > 0 &&
      (strcmp(pair1State, "STOP") != 0 || strcmp(pair2State, "STOP") != 0) &&
      (millis() - lastCommandAtMs > MOTOR_SAFETY_TIMEOUT_MS)) {
    stopAll();
    lastStatusMessage = "Safety Timeout Stop";
  }
}
