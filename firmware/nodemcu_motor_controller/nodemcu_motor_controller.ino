/*
 * ============================================================================
 * VSTY — Submersible Micro Robot (Project Aqua)
 * NodeMCU ESP8266 + L298N Dual-Pair (4-Motor) Controller (Option A: Direct-to-Cloud)
 * ============================================================================
 *
 * HARDWARE WIRING (Preserved from motors.ino):
 * - Pair 1 (Motors 1 & 2): IN1 = D0, IN2 = D7
 * - Pair 2 (Motors 3 & 4): IN3 = D3, IN4 = D4
 *
 * QUICK SETUP (Option A — No Laptop Python Gateway Needed):
 * 1. Set STA_SSID and STA_PASSWORD to your 2.4 GHz phone hotspot / Wi-Fi.
 * 2. Open Render Dashboard -> 3-ESP Device Hub -> click "30d ESP Token".
 * 3. Paste that token into CLOUD_RELAY_TOKEN below.
 * 4. Upload to NodeMCU ESP8266 (115200 baud Serial Monitor to verify).
 *
 * LOCAL FALLBACK:
 * - If STA Wi-Fi fails or is left as placeholder, boots SoftAP:
 *   SSID "Servo Control" / Password "12345678" -> IP 192.168.4.1
 *
 * HTTP ENDPOINTS (Port 80, CORS enabled):
 * - GET /              : Standalone mobile/desktop controller page
 * - GET /status        : JSON telemetry (pair1, pair2, ip, mode, uptimeMs)
 * - GET /p1forward, /p1reverse, /p1stop
 * - GET /p2forward, /p2reverse, /p2stop
 * - GET /allforward, /allreverse, /left, /right, /stop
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

// Default SoftAP fallback configuration (IP: 192.168.4.1)
const char* AP_SSID     = "Servo Control";
const char* AP_PASSWORD = "12345678";

// 1. Hotspot / Router Wi-Fi (2.4 GHz — required for Direct-to-Cloud)
const bool  USE_STATION_WIFI = true;
const char* STA_SSID         = "YOUR_WIFI_SSID";
const char* STA_PASSWORD     = "YOUR_WIFI_PASSWORD";

// 2. Direct-to-Render Cloud Relay (paste token from Dashboard -> 30d ESP Token)
const bool  DIRECT_CLOUD_RELAY = true;
const char* CLOUD_SERVER_URL   = "https://submersible-micro-robot.onrender.com";
const char* CLOUD_RELAY_TOKEN  = "PASTE_30D_ESP_TOKEN_HERE";
const unsigned long CLOUD_POLL_INTERVAL_MS = 250;

// Optional Dead-Man Safety Timeout (ms). 0 disables auto-stop (latch mode).
const unsigned long MOTOR_SAFETY_TIMEOUT_MS = 0;

ESP8266WebServer server(80);
BearSSL::WiFiClientSecure cloudClient;
bool cloudClientReady = false;

const char* pair1State = "STOP";
const char* pair2State = "STOP";
const char* lastStatusMessage = "Ready to control motors";
unsigned long lastCommandAtMs = 0;
unsigned long lastReconnectAttemptMs = 0;
unsigned long lastCloudErrorLogMs = 0;
bool warnedMissingToken = false;

bool isConfigured(const char* val, const char* placeholder) {
  return val != nullptr && val[0] != '\0' && strcmp(val, placeholder) != 0;
}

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
  char json[320];
  snprintf(json, sizeof(json),
           "{\"online\":true,\"controller\":\"nodemcu-esp8266-l298n\",\"mode\":\"%s\",\"cloudRelay\":%s,\"ip\":\"%s\",\"pair1\":\"%s\",\"pair2\":\"%s\",\"lastCommand\":\"%s\",\"uptimeMs\":%lu}",
           modeName,
           (DIRECT_CLOUD_RELAY && staReady && isConfigured(CLOUD_RELAY_TOKEN, "PASTE_30D_ESP_TOKEN_HERE")) ? "true" : "false",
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
  if (USE_STATION_WIFI && isConfigured(STA_SSID, "YOUR_WIFI_SSID")) {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.persistent(false);
    WiFi.begin(STA_SSID, STA_PASSWORD);
    Serial.printf("[WiFi] Connecting to hotspot '%s'", STA_SSID);
    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 30) {
      delay(400);
      Serial.print(".");
      attempts++;
    }
    Serial.println();
    if (WiFi.status() == WL_CONNECTED) {
      Serial.print("[WiFi] Connected! Motor STA IP: ");
      Serial.println(WiFi.localIP());
      return;
    }
    Serial.println("[WiFi] Hotspot connection failed; starting SoftAP fallback...");
  } else if (USE_STATION_WIFI) {
    Serial.println("[WiFi] Set STA_SSID and STA_PASSWORD before using Direct-to-Cloud. Starting SoftAP fallback...");
  }

  WiFi.mode(WIFI_AP);
  WiFi.softAP(AP_SSID, AP_PASSWORD);
  Serial.println("[WiFi] SoftAP Started ('Servo Control')");
  Serial.print("[WiFi] AP IP Address: ");
  Serial.println(WiFi.softAPIP());
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("=== VSTY NodeMCU Motor Controller (Option A) ===");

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
  Serial.println("[HTTP] Local server started on Port 80");
}

bool executeMotorRouteName(const String& route) {
  if (route == "/p1forward" || route == "p1forward")       { pair1Forward(); lastStatusMessage = "Pair 1 Forward"; }
  else if (route == "/p1reverse" || route == "p1reverse")  { pair1Reverse(); lastStatusMessage = "Pair 1 Reverse"; }
  else if (route == "/p1stop" || route == "p1stop")        { pair1Stop();    lastStatusMessage = "Pair 1 Stopped"; }
  else if (route == "/p2forward" || route == "p2forward")  { pair2Forward(); lastStatusMessage = "Pair 2 Forward"; }
  else if (route == "/p2reverse" || route == "p2reverse")  { pair2Reverse(); lastStatusMessage = "Pair 2 Reverse"; }
  else if (route == "/p2stop" || route == "p2stop")        { pair2Stop();    lastStatusMessage = "Pair 2 Stopped"; }
  else if (route == "/allforward" || route == "allforward"){ allForward();   lastStatusMessage = "All Motors Forward"; }
  else if (route == "/allreverse" || route == "allreverse"){ allReverse();   lastStatusMessage = "All Motors Reverse"; }
  else if (route == "/left" || route == "left")            { turnLeft();     lastStatusMessage = "Turning Left"; }
  else if (route == "/right" || route == "right")          { turnRight();    lastStatusMessage = "Turning Right"; }
  else if (route == "/stop" || route == "stop")            { stopAll();      lastStatusMessage = "All Motors Stopped"; }
  else return false;
  lastCommandAtMs = millis();
  return true;
}

String extractJsonStringValue(const String& src, const char* key, int startPos) {
  String needle = String("\"") + key + "\":\"";
  int kIdx = src.indexOf(needle, startPos);
  if (kIdx < 0) return "";
  int vStart = kIdx + needle.length();
  int vEnd = src.indexOf("\"", vStart);
  if (vEnd < 0) return "";
  return src.substring(vStart, vEnd);
}

void ensureCloudClient() {
  if (!cloudClientReady) {
    cloudClient.setInsecure();
    cloudClient.setBufferSizes(1024, 512);
    cloudClientReady = true;
  }
}

void sendRelayAck(long seq, bool ok, const char* message) {
  if (seq <= 0) return;
  HTTPClient ackHttp;
  ackHttp.setReuse(true);
  String ackUrl = String(CLOUD_SERVER_URL) + "/api/motors/relay/ack";
  if (!ackHttp.begin(cloudClient, ackUrl)) return;
  ackHttp.setTimeout(2500);
  ackHttp.addHeader("Content-Type", "application/json");
  ackHttp.addHeader("Authorization", String("Bearer ") + CLOUD_RELAY_TOKEN);
  String payload = String("{\"seq\":") + seq +
                   ",\"success\":" + (ok ? "true" : "false") +
                   ",\"responseText\":\"" + String(message) + "\"}";
  int ackCode = ackHttp.POST(payload);
  if (ackCode != 200) {
    Serial.printf("[CLOUD] ACK seq=%ld failed HTTP %d\n", seq, ackCode);
  }
  ackHttp.end();
}

void pollCloudRelayIfEnabled() {
  if (!DIRECT_CLOUD_RELAY || !USE_STATION_WIFI) return;
  if (!isConfigured(CLOUD_RELAY_TOKEN, "PASTE_30D_ESP_TOKEN_HERE")) {
    if (!warnedMissingToken) {
      Serial.println("[CLOUD] Set CLOUD_RELAY_TOKEN (from Dashboard -> 30d ESP Token) to enable Render control.");
      warnedMissingToken = true;
    }
    return;
  }
  if (WiFi.status() != WL_CONNECTED) return;

  static unsigned long lastPollMs = 0;
  if (millis() - lastPollMs < CLOUD_POLL_INTERVAL_MS) return;
  lastPollMs = millis();

  ensureCloudClient();
  HTTPClient http;
  http.setReuse(true);
  String pollUrl = String(CLOUD_SERVER_URL) + "/api/motors/relay/poll";
  if (!http.begin(cloudClient, pollUrl)) return;
  http.setTimeout(3500);
  http.addHeader("Authorization", String("Bearer ") + CLOUD_RELAY_TOKEN);
  int code = http.GET();
  if (code != 200) {
    if (millis() - lastCloudErrorLogMs > 5000) {
      lastCloudErrorLogMs = millis();
      if (code == 401 || code == 403) {
        Serial.printf("[CLOUD] Poll rejected (HTTP %d). Generate a fresh 30d ESP Token in the dashboard.\n", code);
      } else {
        Serial.printf("[CLOUD] Poll failed HTTP %d (%s)\n", code, http.errorToString(code).c_str());
      }
    }
    http.end();
    return;
  }
  String body = http.getString();
  http.end();

  // Matches server.ts payload: {"commands":[{"seq":123,"command":"allforward","path":"/allforward","fallbackPaths":[]}]}
  int pos = 0;
  while (true) {
    int seqIdx = body.indexOf("\"seq\":", pos);
    if (seqIdx < 0) break;
    long seq = body.substring(seqIdx + 6).toInt();

    // Limit search window to this command object
    int objEnd = body.indexOf("}", seqIdx);
    if (objEnd < 0) objEnd = body.length();
    String itemChunk = body.substring(seqIdx, objEnd);

    String route = extractJsonStringValue(itemChunk, "path", 0);
    if (route.length() == 0) {
      route = extractJsonStringValue(itemChunk, "command", 0);
    }

    bool executed = false;
    if (route.length() > 0) {
      executed = executeMotorRouteName(route);
    } else {
      // Fallback for legacy {"paths":["/p1stop","/p2forward"]} format
      int pIdx = itemChunk.indexOf("\"paths\":[");
      if (pIdx >= 0) {
        int arrEnd = itemChunk.indexOf("]", pIdx);
        if (arrEnd > pIdx) {
          String pathsChunk = itemChunk.substring(pIdx + 9, arrEnd);
          int qStart = 0;
          while (true) {
            int s1 = pathsChunk.indexOf("\"", qStart);
            if (s1 < 0) break;
            int s2 = pathsChunk.indexOf("\"", s1 + 1);
            if (s2 < 0) break;
            if (executeMotorRouteName(pathsChunk.substring(s1 + 1, s2))) executed = true;
            qStart = s2 + 1;
          }
        }
      }
    }

    if (executed) {
      Serial.printf("[CLOUD] Executed seq=%ld -> %s (%s)\n", seq, route.c_str(), lastStatusMessage);
      sendRelayAck(seq, true, lastStatusMessage);
    } else {
      Serial.printf("[CLOUD] Unknown command payload for seq=%ld: %s\n", seq, itemChunk.c_str());
      sendRelayAck(seq, false, "Unknown motor route");
    }

    pos = objEnd + 1;
  }
}

void maintainStationWiFi() {
  if (!USE_STATION_WIFI || !isConfigured(STA_SSID, "YOUR_WIFI_SSID")) return;
  if (WiFi.getMode() != WIFI_STA) return;
  if (WiFi.status() == WL_CONNECTED) return;
  if (millis() - lastReconnectAttemptMs < 10000) return;
  lastReconnectAttemptMs = millis();
  Serial.println("[WiFi] Lost connection. Reconnecting to hotspot...");
  WiFi.reconnect();
}

void loop() {
  server.handleClient();
  maintainStationWiFi();
  pollCloudRelayIfEnabled();

  if (MOTOR_SAFETY_TIMEOUT_MS > 0 &&
      (strcmp(pair1State, "STOP") != 0 || strcmp(pair2State, "STOP") != 0) &&
      (millis() - lastCommandAtMs > MOTOR_SAFETY_TIMEOUT_MS)) {
    stopAll();
    lastStatusMessage = "Safety Timeout Stop";
  }
}
