import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import {
  NodeMcuMotorService,
  isValidMotorCommand,
  normalizeAndValidateMotorUrl,
  DEFAULT_MOTOR_URL,
} from "./motorService.js";

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: unknown) {
    failed++;
    const message = err instanceof Error ? err.message : String(err);
    console.error(`  [FAIL] ${name}:`, message);
  }
}

async function main() {
  console.log("==========================================================");
  console.log("VSTY SUBMERSIBLE MICRO ROBOT — NODEMCU MOTOR TEST SUITE");
  console.log("==========================================================\n");

  console.log("1. Command Allowlist & SSRF URL Guard:");

  await runTest("isValidMotorCommand accepts all 11 valid NodeMCU routes and rejects unknown commands", () => {
    const valid = [
      "p1forward",
      "p1reverse",
      "p1stop",
      "p2forward",
      "p2reverse",
      "p2stop",
      "allforward",
      "allreverse",
      "stop",
      "left",
      "right",
    ];
    for (const cmd of valid) {
      assert.equal(isValidMotorCommand(cmd), true, `Expected ${cmd} to be valid`);
    }
    assert.equal(isValidMotorCommand("arbitrary/path"), false);
    assert.equal(isValidMotorCommand(""), false);
    assert.equal(isValidMotorCommand("reset"), false);
  });

  await runTest("normalizeAndValidateMotorUrl accepts private LAN IPs (including 192.168.4.1) and rejects SSRF targets", () => {
    const apCheck = normalizeAndValidateMotorUrl("192.168.4.1");
    assert.equal(apCheck.ok, true);
    assert.equal(apCheck.normalizedUrl, "http://192.168.4.1");

    const stripPath = normalizeAndValidateMotorUrl("http://192.168.1.55:8080/p1forward");
    assert.equal(stripPath.ok, true);
    assert.equal(stripPath.normalizedUrl, "http://192.168.1.55:8080");

    assert.equal(normalizeAndValidateMotorUrl("127.0.0.1").ok, false);
    assert.equal(normalizeAndValidateMotorUrl("http://169.254.169.254/latest").ok, false);
    assert.equal(normalizeAndValidateMotorUrl("http://8.8.8.8").ok, false);
    assert.equal(normalizeAndValidateMotorUrl("ftp://192.168.4.1").ok, false);
    assert.equal(normalizeAndValidateMotorUrl("").ok, false);
    assert.equal(DEFAULT_MOTOR_URL, "http://192.168.4.1");
  });

  console.log("\n2. Direct Proxy HTTP Integration & Unmodified motors.ino Fallback:");

  let emulateLegacyMotorsIno = false;
  const receivedPaths: string[] = [];

  const mockNodeMcu = http.createServer((req, res) => {
    const urlPath = req.url || "/";
    receivedPaths.push(urlPath);

    if (urlPath === "/status" && emulateLegacyMotorsIno) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }

    if (urlPath === "/status") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ online: true, pair1: "FORWARD", pair2: "STOP", lastCommand: "Pair 1 Forward" }));
      return;
    }

    if (urlPath === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><h2>DC MOTOR CONTROLLER</h2></html>");
      return;
    }

    if ((urlPath === "/left" || urlPath === "/right") && emulateLegacyMotorsIno) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }

    const responses: Record<string, string> = {
      "/p1forward": "Pair 1 Forward",
      "/p1reverse": "Pair 1 Reverse",
      "/p1stop": "Pair 1 Stopped",
      "/p2forward": "Pair 2 Forward",
      "/p2reverse": "Pair 2 Reverse",
      "/p2stop": "Pair 2 Stopped",
      "/allforward": "All Motors Forward",
      "/allreverse": "All Motors Reverse",
      "/left": "Turning Left",
      "/right": "Turning Right",
      "/stop": "All Motors Stopped",
    };

    if (responses[urlPath]) {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(responses[urlPath]);
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Unknown");
  });

  await new Promise<void>((resolve) => mockNodeMcu.listen(0, "127.0.0.1", () => resolve()));
  const port = (mockNodeMcu.address() as AddressInfo).port;
  const service = new NodeMcuMotorService(`http://127.0.0.1:${port}`, { allowLoopback: true });

  await runTest("checkStatus reads JSON /status on upgraded NodeMCU firmware", async () => {
    emulateLegacyMotorsIno = false;
    const status = await service.checkStatus(false);
    assert.equal(status.online, true);
    assert.equal(status.mode, "DIRECT");
    assert.equal(status.pair1, "FORWARD");
    assert.equal(status.pair2, "STOP");
  });

  await runTest("executeCommand sends Pair 1, Pair 2, All, and Stop routes and tracks motor state", async () => {
    receivedPaths.length = 0;

    const p1 = await service.executeCommand("p1forward", false);
    assert.equal(p1.success, true);
    assert.equal(p1.responseText, "Pair 1 Forward");
    assert.equal(p1.pair1, "FORWARD");

    const p2 = await service.executeCommand("p2reverse", false);
    assert.equal(p2.success, true);
    assert.equal(p2.pair2, "REVERSE");

    const allFwd = await service.executeCommand("allforward", false);
    assert.equal(allFwd.success, true);
    assert.equal(allFwd.pair1, "FORWARD");
    assert.equal(allFwd.pair2, "FORWARD");

    const stop = await service.executeCommand("stop", false);
    assert.equal(stop.success, true);
    assert.equal(stop.pair1, "STOP");
    assert.equal(stop.pair2, "STOP");
    assert.deepEqual(receivedPaths, ["/p1forward", "/p2reverse", "/allforward", "/stop"]);
  });

  await runTest("Falls back cleanly when talking to unmodified original motors.ino (no /status, /left, or /right)", async () => {
    emulateLegacyMotorsIno = true;
    receivedPaths.length = 0;

    const status = await service.checkStatus(false);
    assert.equal(status.online, true);

    const turnLeft = await service.executeCommand("left", false);
    assert.equal(turnLeft.success, true);
    assert.equal(turnLeft.pair1, "REVERSE");
    assert.equal(turnLeft.pair2, "FORWARD");
    assert.ok(receivedPaths.includes("/p1reverse"));
    assert.ok(receivedPaths.includes("/p2forward"));

    receivedPaths.length = 0;
    const turnRight = await service.executeCommand("right", false);
    assert.equal(turnRight.success, true);
    assert.equal(turnRight.pair1, "FORWARD");
    assert.equal(turnRight.pair2, "REVERSE");
    assert.ok(receivedPaths.includes("/p1forward"));
    assert.ok(receivedPaths.includes("/p2reverse"));
  });

  console.log("\n3. Cloud Relay Queue & Gateway Polling:");

  await runTest("Cloud relay enqueues command, dispatches once on poll, and resolves on ACK", async () => {
    const cloudService = new NodeMcuMotorService();
    const pendingPromise = cloudService.executeCommand("allforward", true);

    const poll1 = cloudService.pollRelayCommands();
    assert.equal(poll1.commands.length, 1);
    assert.equal(poll1.commands[0].command, "allforward");
    assert.equal(poll1.commands[0].path, "/allforward");

    // Second poll must not re-dispatch an already dispatched in-flight command
    const poll2 = cloudService.pollRelayCommands();
    assert.equal(poll2.commands.length, 0);

    const acked = cloudService.ackRelayCommand({
      seq: poll1.commands[0].seq,
      success: true,
      responseText: "All Motors Forward",
    });
    assert.ok(acked);

    const cmdResult = await pendingPromise;
    assert.equal(cmdResult.success, true);
    assert.equal(cmdResult.mode, "RELAY");
    assert.equal(cmdResult.pair1, "FORWARD");
    assert.equal(cmdResult.pair2, "FORWARD");

    const snap = cloudService.getSnapshot(true);
    assert.equal(snap.online, true);
  });

  await runTest("Emergency stop in cloud relay supersedes earlier un-dispatched move commands", async () => {
    const cloudService = new NodeMcuMotorService();
    const movePromise = cloudService.executeCommand("p1forward", true);
    const stopPromise = cloudService.executeCommand("stop", true);

    const poll = cloudService.pollRelayCommands();
    assert.equal(poll.commands.length, 1);
    assert.equal(poll.commands[0].command, "stop");

    cloudService.ackRelayCommand({
      seq: poll.commands[0].seq,
      success: true,
      responseText: "All Motors Stopped",
    });

    const moveRes = await movePromise;
    const stopRes = await stopPromise;
    assert.equal(moveRes.success, false);
    assert.equal(moveRes.responseText, "Superseded by Stop");
    assert.equal(stopRes.success, true);
    assert.equal(stopRes.pair1, "STOP");
    assert.equal(stopRes.pair2, "STOP");
  });

  await runTest("Failed relay ACK surfaces error message and keeps motor state safe", async () => {
    const cloudService = new NodeMcuMotorService();
    const cmdPromise = cloudService.executeCommand("p2forward", true);
    const poll = cloudService.pollRelayCommands();
    assert.equal(poll.commands.length, 1);

    cloudService.ackRelayCommand({
      seq: poll.commands[0].seq,
      success: false,
      error: "Connection refused by 192.168.4.1",
    });

    const res = await cmdPromise;
    assert.equal(res.success, false);
    assert.equal(res.responseText, "Connection Error");
    assert.match(res.message, /192\.168\.4\.1/);
    assert.equal(cloudService.getSnapshot(true).lastError, "Connection refused by 192.168.4.1");
  });

  await runTest("Queue overflow resolves dropped un-dispatched waiters while preserving dispatched in-flight entry", async () => {
    const cloudService = new NodeMcuMotorService();
    const inflightPromise = cloudService.executeCommand("p1forward", true);
    const inflightPoll = cloudService.pollRelayCommands();
    assert.equal(inflightPoll.commands.length, 1);

    const queuedPromises: Array<Promise<import("./motorService.js").MotorCommandResult>> = [];
    for (let i = 0; i < 10; i++) {
      queuedPromises.push(cloudService.executeCommand("p2forward", true));
    }

    // Oldest un-dispatched item was dropped and resolved immediately with Queue Full
    const firstQueued = await queuedPromises[0];
    assert.equal(firstQueued.success, false);
    assert.equal(firstQueued.responseText, "Queue Full");

    // Dispatched in-flight item must still resolve on ACK
    const ackInflight = cloudService.ackRelayCommand({
      seq: inflightPoll.commands[0].seq,
      success: true,
      responseText: "Pair 1 Forward",
    });
    assert.ok(ackInflight);
    const inflightRes = await inflightPromise;
    assert.equal(inflightRes.success, true);

    // Drain remaining queued items with stop so no dangling timers keep Node open
    const stopRes = await cloudService.executeCommand("stop", true).catch(() => null);
    void stopRes;
  });

  await runTest("Expired relay command is pruned before waiter timeout so late poll never runs stale motor move", async () => {
    const cloudService = new NodeMcuMotorService();
    const expiredPromise = cloudService.executeCommand("allforward", true);
    await new Promise((r) => setTimeout(r, 2300));

    // Poll happens after TTL (2200ms) but before waiter timeout (2600ms)
    const latePoll = cloudService.pollRelayCommands();
    assert.equal(latePoll.commands.length, 0);

    const res = await expiredPromise;
    assert.equal(res.success, false);
  });

  await new Promise<void>((resolve) => mockNodeMcu.close(() => resolve()));

  console.log(`\nResults: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Motor test suite crashed:", err);
  process.exit(1);
});
