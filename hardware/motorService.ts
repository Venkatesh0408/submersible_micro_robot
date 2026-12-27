import http from "http";
import https from "https";
import { validateCamUrl, CamUrlValidation } from "./cameraService.js";

export type PairDirection = "FORWARD" | "REVERSE" | "STOP";

export type MotorCommandId =
  | "p1forward"
  | "p1reverse"
  | "p1stop"
  | "p2forward"
  | "p2reverse"
  | "p2stop"
  | "allforward"
  | "allreverse"
  | "stop"
  | "left"
  | "right";

export interface MotorCommandSpec {
  id: MotorCommandId;
  path: string;
  fallbackPaths?: readonly string[];
  label: string;
  pair1?: PairDirection;
  pair2?: PairDirection;
}

export const MOTOR_COMMAND_SPECS: Readonly<Record<MotorCommandId, MotorCommandSpec>> = {
  p1forward: { id: "p1forward", path: "/p1forward", label: "Pair 1 Forward", pair1: "FORWARD" },
  p1reverse: { id: "p1reverse", path: "/p1reverse", label: "Pair 1 Reverse", pair1: "REVERSE" },
  p1stop: { id: "p1stop", path: "/p1stop", label: "Pair 1 Stopped", pair1: "STOP" },
  p2forward: { id: "p2forward", path: "/p2forward", label: "Pair 2 Forward", pair2: "FORWARD" },
  p2reverse: { id: "p2reverse", path: "/p2reverse", label: "Pair 2 Reverse", pair2: "REVERSE" },
  p2stop: { id: "p2stop", path: "/p2stop", label: "Pair 2 Stopped", pair2: "STOP" },
  allforward: {
    id: "allforward",
    path: "/allforward",
    label: "All Motors Forward",
    pair1: "FORWARD",
    pair2: "FORWARD",
  },
  allreverse: {
    id: "allreverse",
    path: "/allreverse",
    label: "All Motors Reverse",
    pair1: "REVERSE",
    pair2: "REVERSE",
  },
  stop: {
    id: "stop",
    path: "/stop",
    label: "All Motors Stopped",
    pair1: "STOP",
    pair2: "STOP",
  },
  left: {
    id: "left",
    path: "/left",
    fallbackPaths: ["/p1stop", "/p2forward"],
    label: "Turning Left (Pair 2 Forward)",
    pair1: "STOP",
    pair2: "FORWARD",
  },
  right: {
    id: "right",
    path: "/right",
    fallbackPaths: ["/p1forward", "/p2stop"],
    label: "Turning Right (Pair 1 Forward)",
    pair1: "FORWARD",
    pair2: "STOP",
  },
};

export const DEFAULT_MOTOR_URL = "http://192.168.4.1";
const MOTOR_HTTP_TIMEOUT_MS = 2500;
const MOTOR_STATUS_PROBE_TIMEOUT_MS = 1200;
const MOTOR_RESPONSE_MAX_BYTES = 4096;
const MOTOR_RELAY_STALE_MS = 10000;
const MOTOR_RELAY_COMMAND_TTL_MS = 2200;
const MOTOR_RELAY_WAIT_MS = 2600;

export interface MotorStatusSnapshot {
  online: boolean;
  mode: "DIRECT" | "RELAY";
  targetUrl: string;
  targetHost: string;
  pair1: PairDirection;
  pair2: PairDirection;
  lastCommand: string;
  lastLatencyMs: number | null;
  lastUpdatedAtMs: number | null;
  relayLastSeenAtMs: number | null;
  lastError: string | null;
}

export interface MotorCommandResult {
  success: boolean;
  command: MotorCommandId;
  mode: "DIRECT" | "RELAY";
  responseText: string;
  pair1: PairDirection;
  pair2: PairDirection;
  targetHost: string;
  queued?: boolean;
  message: string;
}

interface QueuedRelayCommand {
  seq: number;
  command: MotorCommandId;
  paths: readonly string[];
  fallbackPaths?: readonly string[];
  label: string;
  createdAtMs: number;
  expiresAtMs: number;
  dispatched: boolean;
  waiters: Array<(res: MotorCommandResult) => void>;
}

export function isValidMotorCommand(raw: string): raw is MotorCommandId {
  return Object.prototype.hasOwnProperty.call(MOTOR_COMMAND_SPECS, raw);
}

/**
 * Normalize an IP, host:port, or URL string and validate it with the SSRF guard.
 */
export function normalizeAndValidateMotorUrl(
  rawInput: string,
  opts?: { allowLoopback?: boolean }
): CamUrlValidation & { normalizedUrl?: string } {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) {
    return { ok: false, reason: "Motor controller IP or URL is required" };
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const validation = validateCamUrl(withScheme, opts);
  if (!validation.ok || !validation.parsedUrl) {
    return validation;
  }
  const parsed = validation.parsedUrl;
  const originOnly = `${parsed.protocol}//${parsed.host}`;
  return {
    ok: true,
    parsedUrl: parsed,
    normalizedUrl: originOnly,
  };
}

interface HttpTextResponse {
  statusCode: number;
  body: string;
}

function fetchControllerText(urlStr: string, timeoutMs = MOTOR_HTTP_TIMEOUT_MS): Promise<HttpTextResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err: Error | null, res?: HttpTextResponse) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(res!);
    };

    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      return done(err instanceof Error ? err : new Error("Invalid URL"));
    }

    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      parsed,
      {
        method: "GET",
        timeout: timeoutMs,
        headers: { Connection: "close", Accept: "application/json, text/plain, */*" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on("data", (chunk: Buffer) => {
          if (totalBytes < MOTOR_RESPONSE_MAX_BYTES) {
            const slice = chunk.subarray(0, MOTOR_RESPONSE_MAX_BYTES - totalBytes);
            chunks.push(slice);
            totalBytes += slice.length;
          }
        });
        res.on("end", () => {
          done(null, {
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8").trim(),
          });
        });
        res.on("error", (err) => done(err));
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`NodeMCU request timed out after ${timeoutMs}ms`));
    });
    req.on("error", (err) => done(err));
    req.end();
  });
}

export class NodeMcuMotorService {
  private targetUrl: string;
  private pair1: PairDirection = "STOP";
  private pair2: PairDirection = "STOP";
  private lastCommand = "Ready to control motors";
  private lastLatencyMs: number | null = null;
  private lastUpdatedAtMs: number | null = null;
  private lastSuccessAtMs: number | null = null;
  private lastError: string | null = null;

  private relayLastSeenAtMs: number | null = null;
  private relaySeq = 0;
  private relayQueue: QueuedRelayCommand[] = [];

  constructor(initialUrl?: string, opts?: { allowLoopback?: boolean }) {
    const candidate = initialUrl || process.env.MOTOR_CONTROLLER_URL || DEFAULT_MOTOR_URL;
    const check = normalizeAndValidateMotorUrl(candidate, opts);
    this.targetUrl = check.ok && check.normalizedUrl ? check.normalizedUrl : DEFAULT_MOTOR_URL;
  }

  public getTargetHost(): string {
    try {
      return new URL(this.targetUrl).host;
    } catch {
      return "192.168.4.1";
    }
  }

  public getTargetUrl(): string {
    return this.targetUrl;
  }

  public updateConfig(
    rawInput: string,
    opts?: { allowLoopback?: boolean }
  ): { ok: boolean; targetUrl: string; targetHost: string; reason?: string } {
    const check = normalizeAndValidateMotorUrl(rawInput, opts);
    if (!check.ok || !check.normalizedUrl) {
      return {
        ok: false,
        targetUrl: this.targetUrl,
        targetHost: this.getTargetHost(),
        reason: check.reason || "Invalid motor controller IP/URL",
      };
    }
    this.targetUrl = check.normalizedUrl;
    this.lastLatencyMs = null;
    this.lastError = null;
    return {
      ok: true,
      targetUrl: this.targetUrl,
      targetHost: this.getTargetHost(),
    };
  }

  private applyPairState(spec: MotorCommandSpec, responseText?: string): void {
    if (spec.pair1) this.pair1 = spec.pair1;
    if (spec.pair2) this.pair2 = spec.pair2;
    this.lastCommand = responseText || spec.label;
    const now = Date.now();
    this.lastUpdatedAtMs = now;
    this.lastSuccessAtMs = now;
    this.lastError = null;
  }

  private isRelayOnline(nowMs = Date.now()): boolean {
    return Boolean(this.relayLastSeenAtMs && nowMs - this.relayLastSeenAtMs <= MOTOR_RELAY_STALE_MS);
  }

  public getSnapshot(isCloud: boolean): MotorStatusSnapshot {
    const now = Date.now();
    const directRecent = Boolean(this.lastSuccessAtMs && now - this.lastSuccessAtMs <= 15000);
    const relayOnline = this.isRelayOnline(now);
    const useRelay = isCloud || (!directRecent && relayOnline);
    return {
      online: useRelay ? relayOnline : directRecent,
      mode: useRelay ? "RELAY" : "DIRECT",
      targetUrl: this.targetUrl,
      targetHost: this.getTargetHost(),
      pair1: this.pair1,
      pair2: this.pair2,
      lastCommand: this.lastCommand,
      lastLatencyMs: this.lastLatencyMs,
      lastUpdatedAtMs: this.lastUpdatedAtMs,
      relayLastSeenAtMs: this.relayLastSeenAtMs,
      lastError: this.lastError,
    };
  }

  public async checkStatus(isCloud: boolean): Promise<MotorStatusSnapshot> {
    if (isCloud || this.isRelayOnline()) {
      return this.getSnapshot(true);
    }

    try {
      const probeStart = Date.now();
      const statusRes = await fetchControllerText(`${this.targetUrl}/status`, MOTOR_STATUS_PROBE_TIMEOUT_MS);
      this.lastLatencyMs = Date.now() - probeStart;
      if (statusRes.statusCode >= 200 && statusRes.statusCode < 300) {
        try {
          const parsed = JSON.parse(statusRes.body) as {
            pair1?: PairDirection;
            pair2?: PairDirection;
            lastCommand?: string;
          };
          if (parsed.pair1 === "FORWARD" || parsed.pair1 === "REVERSE" || parsed.pair1 === "STOP") {
            this.pair1 = parsed.pair1;
          }
          if (parsed.pair2 === "FORWARD" || parsed.pair2 === "REVERSE" || parsed.pair2 === "STOP") {
            this.pair2 = parsed.pair2;
          }
          if (typeof parsed.lastCommand === "string" && parsed.lastCommand) {
            this.lastCommand = parsed.lastCommand;
          }
        } catch {
          // Non-JSON /status still means device responded cleanly
        }
        this.lastSuccessAtMs = Date.now();
        this.lastError = null;
        return { ...this.getSnapshot(false), online: true };
      }

      // Original motors.ino serves HTML on "/" instead of "/status"
      const rootStart = Date.now();
      const rootRes = await fetchControllerText(`${this.targetUrl}/`, MOTOR_STATUS_PROBE_TIMEOUT_MS);
      this.lastLatencyMs = Date.now() - rootStart;
      if (rootRes.statusCode >= 200 && rootRes.statusCode < 400) {
        this.lastSuccessAtMs = Date.now();
        this.lastError = null;
        return { ...this.getSnapshot(false), online: true };
      }

      this.lastError = `NodeMCU returned HTTP ${rootRes.statusCode}`;
      return { ...this.getSnapshot(false), online: false };
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : "NodeMCU unreachable";
      return { ...this.getSnapshot(false), online: false };
    }
  }

  public async executeCommand(cmd: MotorCommandId, isCloud: boolean): Promise<MotorCommandResult> {
    if (isCloud || this.isRelayOnline()) {
      return this.enqueueRelayCommand(cmd);
    }
    return this.executeDirectCommand(cmd);
  }

  private async executeDirectCommand(cmd: MotorCommandId): Promise<MotorCommandResult> {
    const spec = MOTOR_COMMAND_SPECS[cmd];
    try {
      const cmdStart = Date.now();
      const primary = await fetchControllerText(`${this.targetUrl}${spec.path}`);
      this.lastLatencyMs = Date.now() - cmdStart;
      if (primary.statusCode >= 200 && primary.statusCode < 300) {
        const text = primary.body || spec.label;
        this.applyPairState(spec, text);
        return {
          success: true,
          command: cmd,
          mode: "DIRECT",
          responseText: text,
          pair1: this.pair1,
          pair2: this.pair2,
          targetHost: this.getTargetHost(),
          message: text,
        };
      }

      // Graceful compatibility with original motors.ino that lacks /left and /right routes
      if (primary.statusCode === 404 && spec.fallbackPaths && spec.fallbackPaths.length > 0) {
        for (const subPath of spec.fallbackPaths) {
          const subRes = await fetchControllerText(`${this.targetUrl}${subPath}`);
          if (subRes.statusCode < 200 || subRes.statusCode >= 300) {
            throw new Error(`Fallback route ${subPath} returned HTTP ${subRes.statusCode}`);
          }
        }
        this.applyPairState(spec, spec.label);
        return {
          success: true,
          command: cmd,
          mode: "DIRECT",
          responseText: spec.label,
          pair1: this.pair1,
          pair2: this.pair2,
          targetHost: this.getTargetHost(),
          message: spec.label,
        };
      }

      throw new Error(`NodeMCU returned HTTP ${primary.statusCode}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to reach NodeMCU";
      this.lastError = msg;
      return {
        success: false,
        command: cmd,
        mode: "DIRECT",
        responseText: "Connection Error",
        pair1: this.pair1,
        pair2: this.pair2,
        targetHost: this.getTargetHost(),
        message: `NodeMCU unreachable at ${this.getTargetHost()}: ${msg}`,
      };
    }
  }

  private pruneExpiredQueue(now = Date.now()): void {
    if (this.relayQueue.length === 0) return;
    const kept: QueuedRelayCommand[] = [];
    for (const item of this.relayQueue) {
      if (item.expiresAtMs > now) {
        kept.push(item);
      } else {
        const timeoutResult: MotorCommandResult = {
          success: false,
          command: item.command,
          mode: "RELAY",
          responseText: "Gateway Timeout",
          pair1: this.pair1,
          pair2: this.pair2,
          targetHost: this.getTargetHost(),
          queued: true,
          message: this.isRelayOnline(now)
            ? "Laptop gateway did not confirm the motor command in time."
            : "Motor relay is offline. Connect to Servo Control Wi-Fi (192.168.4.1) and start the laptop gateway.",
        };
        item.waiters.forEach((resolve) => resolve(timeoutResult));
      }
    }
    this.relayQueue = kept;
  }

  private enqueueRelayCommand(cmd: MotorCommandId): Promise<MotorCommandResult> {
    const now = Date.now();
    this.pruneExpiredQueue(now);
    const spec = MOTOR_COMMAND_SPECS[cmd];
    const seq = ++this.relaySeq;

    // Keep queue bounded; emergency stop clears older un-dispatched moves
    if (cmd === "stop") {
      this.relayQueue = this.relayQueue.filter((item) => {
        if (!item.dispatched) {
          item.waiters.forEach((resolve) =>
            resolve({
              success: false,
              command: item.command,
              mode: "RELAY",
              responseText: "Superseded by Stop",
              pair1: this.pair1,
              pair2: this.pair2,
              targetHost: this.getTargetHost(),
              message: "Superseded by emergency stop",
            })
          );
          return false;
        }
        return true;
      });
    } else if (this.relayQueue.length >= 10) {
      const dropIdx = this.relayQueue.findIndex((item) => !item.dispatched);
      const targetIdx = dropIdx >= 0 ? dropIdx : 0;
      const [dropped] = this.relayQueue.splice(targetIdx, 1);
      if (dropped) {
        dropped.waiters.forEach((resolve) =>
          resolve({
            success: false,
            command: dropped.command,
            mode: "RELAY",
            responseText: "Queue Full",
            pair1: this.pair1,
            pair2: this.pair2,
            targetHost: this.getTargetHost(),
            message: "Superseded by newer motor command",
          })
        );
      }
    }

    const entry: QueuedRelayCommand = {
      seq,
      command: cmd,
      paths: [spec.path],
      fallbackPaths: spec.fallbackPaths,
      label: spec.label,
      createdAtMs: now,
      expiresAtMs: now + MOTOR_RELAY_COMMAND_TTL_MS,
      dispatched: false,
      waiters: [],
    };
    this.relayQueue.push(entry);

    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({
          success: false,
          command: cmd,
          mode: "RELAY",
          responseText: this.isRelayOnline() ? "Gateway Timeout" : "Relay Offline",
          pair1: this.pair1,
          pair2: this.pair2,
          targetHost: this.getTargetHost(),
          queued: true,
          message: this.isRelayOnline()
            ? "Motor command queued, awaiting laptop gateway confirmation."
            : "Laptop motor gateway is offline. Run start_gateway.ps1 with -MotorIP 192.168.4.1.",
        });
      }, MOTOR_RELAY_WAIT_MS);

      entry.waiters.push((result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  public pollRelayCommands(): {
    serverTimeMs: number;
    targetUrl: string;
    commands: Array<{
      seq: number;
      command: MotorCommandId;
      path: string;
      fallbackPaths: readonly string[];
    }>;
  } {
    const now = Date.now();
    this.relayLastSeenAtMs = now;
    this.pruneExpiredQueue(now);

    const pending = this.relayQueue
      .filter((item) => !item.dispatched)
      .map((item) => {
        item.dispatched = true;
        return {
          seq: item.seq,
          command: item.command,
          path: item.paths[0],
          fallbackPaths: item.fallbackPaths ?? [],
        };
      });

    return {
      serverTimeMs: now,
      targetUrl: this.targetUrl,
      commands: pending,
    };
  }

  public ackRelayCommand(params: {
    seq: number;
    success: boolean;
    responseText?: string;
    error?: string;
  }): MotorCommandResult | null {
    const now = Date.now();
    this.relayLastSeenAtMs = now;
    const idx = this.relayQueue.findIndex((item) => item.seq === params.seq);
    if (idx === -1) {
      return null;
    }
    const [entry] = this.relayQueue.splice(idx, 1);
    const spec = MOTOR_COMMAND_SPECS[entry.command];

    if (params.success) {
      const text = (params.responseText || "").trim() || spec.label;
      this.applyPairState(spec, text);
      const result: MotorCommandResult = {
        success: true,
        command: entry.command,
        mode: "RELAY",
        responseText: text,
        pair1: this.pair1,
        pair2: this.pair2,
        targetHost: this.getTargetHost(),
        message: text,
      };
      entry.waiters.forEach((resolve) => resolve(result));
      return result;
    }

    const errMsg = (params.error || "NodeMCU unreachable").trim();
    this.lastError = errMsg;
    const failResult: MotorCommandResult = {
      success: false,
      command: entry.command,
      mode: "RELAY",
      responseText: "Connection Error",
      pair1: this.pair1,
      pair2: this.pair2,
      targetHost: this.getTargetHost(),
      message: errMsg,
    };
    entry.waiters.forEach((resolve) => resolve(failResult));
    return failResult;
  }
}
