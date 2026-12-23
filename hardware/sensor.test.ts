import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import {
  EspSensorService,
  SENSOR_HISTORY_MAX,
  normalizeAndValidateSensorUrl,
  normalizeSensorPath,
  parseSensorPayload,
} from "./sensorService.js";

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: unknown) {
    failed++;
    console.error(`  [FAIL] ${name}:`, err instanceof Error ? err.message : String(err));
  }
}

async function main() {
  console.log("==========================================================");
  console.log("VSTY SENSOR ESP SERVICE TEST SUITE");
  console.log("==========================================================\n");

  await runTest("Validates private LAN sensor URLs and blocks unsafe SSRF targets", () => {
    const okLan = normalizeAndValidateSensorUrl("10.89.228.84");
    assert.equal(okLan.ok, true);
    assert.equal(okLan.normalizedUrl, "http://10.89.228.84");

    const okWithPath = normalizeAndValidateSensorUrl("http://10.89.228.84/data");
    assert.equal(okWithPath.ok, true);
    assert.equal(okWithPath.normalizedUrl, "http://10.89.228.84");
    assert.equal(okWithPath.extractedPath, "/data");

    assert.equal(normalizeAndValidateSensorUrl("http://169.254.169.254/latest").ok, false);
    assert.equal(normalizeAndValidateSensorUrl("http://127.0.0.1/data").ok, false);
    assert.equal(normalizeAndValidateSensorUrl("https://example.com/data").ok, false);
    assert.equal(normalizeAndValidateSensorUrl("").ok, false);
  });

  await runTest("Normalizes sensor endpoint paths and rejects traversal", () => {
    assert.equal(normalizeSensorPath("data").path, "/data");
    assert.equal(normalizeSensorPath("").path, "");
    assert.equal(normalizeSensorPath("/../secret").ok, false);
    assert.equal(normalizeSensorPath("http://evil.local/x").ok, false);
  });

  await runTest("Parses JSON aliases, nested data wrapper, and custom numeric fields", () => {
    const payload = JSON.stringify({
      online: true,
      uptimeMs: 12345,
      data: {
        tempC: 36.2,
        ph: 7.15,
        turbidity: 18,
        depth_m: 1.4,
        batteryVoltage: 11.4,
        salinity: 3.2,
      },
    });
    const parsed = parseSensorPayload(payload, "application/json");
    assert.equal(parsed.parsedFormat, "json");
    const byKey = new Map(parsed.readings.map((r) => [r.key, r]));
    assert.equal(byKey.get("temperature")?.value, 36.2);
    assert.equal(byKey.get("temperature")?.status, "WARN");
    assert.equal(byKey.get("ph")?.value, 7.15);
    assert.equal(byKey.get("ph")?.status, "LIVE");
    assert.equal(byKey.get("turbidity")?.unit, "NTU");
    assert.equal(byKey.get("depth")?.unit, "m");
    assert.equal(byKey.get("voltage")?.value, 11.4);
    assert.equal(byKey.get("salinity")?.value, 3.2);
    assert.equal(byKey.has("uptimems"), false);
  });

  await runTest("Parses HTML/plain-text sensor fallback pages cleanly", () => {
    const html = `
      <html><head><style>body{color:red}</style></head><body>
        <h1>Sensor Node</h1>
        <p>Temperature: 28.4 °C</p>
        <p>pH Level: 6.1</p>
        <p>Turbidity: 112 NTU</p>
      </body></html>
    `;
    const parsed = parseSensorPayload(html, "text/html");
    assert.equal(parsed.parsedFormat, "text");
    const byKey = new Map(parsed.readings.map((r) => [r.key, r]));
    assert.equal(byKey.get("temperature")?.value, 28.4);
    assert.equal(byKey.get("ph")?.status, "WARN");
    assert.equal(byKey.get("turbidity")?.status, "CRITICAL");
  });

  await runTest("Auto-probes /data (404) -> / (200) against mock HTTP sensor server", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/data" || req.url === "/sensors" || req.url === "/status") {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ temperature: 27.5, ph: 7.2 }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    try {
      const svc = new EspSensorService(`http://127.0.0.1:${port}`, "", { allowLoopback: true });
      const snap = await svc.checkStatus(false);
      assert.equal(snap.online, true);
      assert.equal(snap.resolvedPath, "/");
      assert.equal(snap.readings.length, 2);
      assert.equal(snap.history.length, 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  await runTest("Reports honest offline state and never fabricates readings on error", async () => {
    const server = http.createServer((_req, res) => res.end("ok"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const closedPort = (server.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));

    const svc = new EspSensorService(`http://127.0.0.1:${closedPort}`, "", { allowLoopback: true });
    const snap = await svc.checkStatus(false);
    assert.equal(snap.online, false);
    assert.equal(snap.readings.length, 0);
    assert.ok(snap.lastError);
  });

  await runTest("Bounds relay history ring buffer and surfaces relay error honestly", () => {
    const svc = new EspSensorService("http://10.89.228.84");
    for (let i = 0; i < SENSOR_HISTORY_MAX + 10; i++) {
      svc.ingestRelayReading({
        rawBody: JSON.stringify({ temperature: 20 + i * 0.1 }),
        contentType: "application/json",
        sourcePath: "/data",
        latencyMs: 18,
      });
    }
    const okSnap = svc.getSnapshot(true);
    assert.equal(okSnap.online, true);
    assert.equal(okSnap.mode, "RELAY");
    assert.equal(okSnap.history.length, SENSOR_HISTORY_MAX);
    assert.equal(okSnap.latencyMs, 18);

    const errSnap = svc.ingestRelayReading({
      rawBody: "",
      error: "Sensor ESP timeout",
    });
    assert.equal(errSnap.online, false);
    assert.equal(errSnap.lastError, "Sensor ESP timeout");
  });

  console.log(`\nSENSOR SERVICE TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("SENSOR TEST FATAL:", err);
  process.exit(1);
});
