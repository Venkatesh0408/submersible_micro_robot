import http from "http";
import https from "https";
import { validateCamUrl, CamUrlValidation } from "./cameraService.js";

export const DEFAULT_SENSOR_URL = "http://10.89.228.84";
export const SENSOR_PROBE_PATHS: readonly string[] = ["/data", "/sensors", "/status", "/"];
export const SENSOR_HTTP_TIMEOUT_MS = 1800;
export const SENSOR_RESPONSE_MAX_BYTES = 16384;
export const SENSOR_RAW_PREVIEW_MAX_CHARS = 1024;
export const SENSOR_STALE_MS = 10000;
export const SENSOR_HISTORY_MAX = 60;

export type SensorReadingStatus = "LIVE" | "WARN" | "CRITICAL";

export interface SensorReadingItem {
  key: string;
  label: string;
  value: number;
  unit: string;
  status: SensorReadingStatus;
  warnReason: string | null;
}

export interface SensorHistoryPoint {
  timestampMs: number;
  values: Record<string, number>;
}

export interface SensorStatusSnapshot {
  online: boolean;
  stale: boolean;
  mode: "DIRECT" | "RELAY";
  targetUrl: string;
  targetHost: string;
  configuredPath: string;
  resolvedPath: string;
  contentType: string;
  parsedFormat: "json" | "text" | "none";
  httpStatus: number | null;
  latencyMs: number | null;
  readings: SensorReadingItem[];
  history: SensorHistoryPoint[];
  rawPreview: string;
  lastUpdatedAtMs: number | null;
  relayLastSeenAtMs: number | null;
  lastError: string | null;
}

export interface SensorRelayPushPayload {
  rawBody: string;
  contentType?: string;
  sourcePath?: string;
  httpStatus?: number | null;
  latencyMs?: number | null;
  error?: string | null;
}

interface SensorMeta {
  key: string;
  label: string;
  unit: string;
  evaluate?: (value: number) => { status: SensorReadingStatus; warnReason: string | null };
}

const SENSOR_ALIAS_MAP: Readonly<Record<string, SensorMeta>> = {
  temp: { key: "temperature", label: "Temperature", unit: "°C", evaluate: evalTempC },
  temperature: { key: "temperature", label: "Temperature", unit: "°C", evaluate: evalTempC },
  tempc: { key: "temperature", label: "Temperature", unit: "°C", evaluate: evalTempC },
  watertemp: { key: "temperature", label: "Temperature", unit: "°C", evaluate: evalTempC },
  watertemperature: { key: "temperature", label: "Temperature", unit: "°C", evaluate: evalTempC },
  tempf: { key: "temperature_f", label: "Temperature", unit: "°F" },
  temperaturef: { key: "temperature_f", label: "Temperature", unit: "°F" },
  ph: { key: "ph", label: "pH Level", unit: "pH", evaluate: evalPh },
  phlevel: { key: "ph", label: "pH Level", unit: "pH", evaluate: evalPh },
  phvalue: { key: "ph", label: "pH Level", unit: "pH", evaluate: evalPh },
  turbidity: { key: "turbidity", label: "Turbidity", unit: "NTU", evaluate: evalTurbidity },
  ntu: { key: "turbidity", label: "Turbidity", unit: "NTU", evaluate: evalTurbidity },
  turbidityntu: { key: "turbidity", label: "Turbidity", unit: "NTU", evaluate: evalTurbidity },
  depth: { key: "depth", label: "Depth", unit: "m", evaluate: evalDepth },
  depthm: { key: "depth", label: "Depth", unit: "m", evaluate: evalDepth },
  waterdepth: { key: "depth", label: "Depth", unit: "m", evaluate: evalDepth },
  distance: { key: "distance", label: "Distance", unit: "cm" },
  distancecm: { key: "distance", label: "Distance", unit: "cm" },
  ultrasonic: { key: "distance", label: "Distance", unit: "cm" },
  ultrasoniccm: { key: "distance", label: "Distance", unit: "cm" },
  battery: { key: "battery", label: "Battery", unit: "%", evaluate: evalBatteryPct },
  batt: { key: "battery", label: "Battery", unit: "%", evaluate: evalBatteryPct },
  batterypct: { key: "battery", label: "Battery", unit: "%", evaluate: evalBatteryPct },
  batterylevel: { key: "battery", label: "Battery", unit: "%", evaluate: evalBatteryPct },
  battpct: { key: "battery", label: "Battery", unit: "%", evaluate: evalBatteryPct },
  voltage: { key: "voltage", label: "Voltage", unit: "V", evaluate: evalVoltage },
  vbat: { key: "voltage", label: "Voltage", unit: "V", evaluate: evalVoltage },
  batteryvoltage: { key: "voltage", label: "Voltage", unit: "V", evaluate: evalVoltage },
  volt: { key: "voltage", label: "Voltage", unit: "V", evaluate: evalVoltage },
  volts: { key: "voltage", label: "Voltage", unit: "V", evaluate: evalVoltage },
  humidity: { key: "humidity", label: "Humidity", unit: "%" },
  hum: { key: "humidity", label: "Humidity", unit: "%" },
  rh: { key: "humidity", label: "Humidity", unit: "%" },
  tds: { key: "tds", label: "TDS", unit: "ppm", evaluate: evalTds },
  tdsppm: { key: "tds", label: "TDS", unit: "ppm", evaluate: evalTds },
  ec: { key: "ec", label: "Conductivity", unit: "µS/cm" },
  conductivity: { key: "ec", label: "Conductivity", unit: "µS/cm" },
  pressure: { key: "pressure", label: "Pressure", unit: "hPa" },
  pressurehpa: { key: "pressure", label: "Pressure", unit: "hPa" },
  pressurebar: { key: "pressure", label: "Pressure", unit: "bar" },
  dissolvedoxygen: { key: "do", label: "Dissolved O₂", unit: "mg/L", evaluate: evalDo },
  do: { key: "do", label: "Dissolved O₂", unit: "mg/L", evaluate: evalDo },
  domgl: { key: "do", label: "Dissolved O₂", unit: "mg/L", evaluate: evalDo },
  pitch: { key: "pitch", label: "Pitch", unit: "°" },
  roll: { key: "roll", label: "Roll", unit: "°" },
  yaw: { key: "yaw", label: "Yaw", unit: "°" },
};

const IGNORED_META_KEYS = new Set([
  "online",
  "ok",
  "success",
  "status",
  "error",
  "message",
  "uptime",
  "uptimems",
  "timestamp",
  "timestampms",
  "time",
  "rssi",
  "freeheap",
  "heap",
  "id",
  "ip",
  "mode",
  "version",
  "calibrated",
]);

function evalTempC(v: number): { status: SensorReadingStatus; warnReason: string | null } {
  if (v > 40 || v < 0) return { status: "CRITICAL", warnReason: "Extreme water temperature" };
  if (v > 35) return { status: "WARN", warnReason: "Elevated temperature (>35 °C)" };
  return { status: "LIVE", warnReason: null };
}

function evalPh(v: number): { status: SensorReadingStatus; warnReason: string | null } {
  if (v < 5.5 || v > 9.5) return { status: "CRITICAL", warnReason: "Unsafe pH level" };
  if (v < 6.5 || v > 8.5) return { status: "WARN", warnReason: "Outside neutral range (6.5–8.5)" };
  return { status: "LIVE", warnReason: null };
}

function evalTurbidity(v: number): { status: SensorReadingStatus; warnReason: string | null } {
  if (v > 100) return { status: "CRITICAL", warnReason: "Very high turbidity (>100 NTU)" };
  if (v > 50) return { status: "WARN", warnReason: "Cloudy water (>50 NTU)" };
  return { status: "LIVE", warnReason: null };
}

function evalDepth(v: number): { status: SensorReadingStatus; warnReason: string | null } {
  if (v > 10) return { status: "CRITICAL", warnReason: "Depth exceeds 10 m limit" };
  if (v > 5) return { status: "WARN", warnReason: "Deep dive warning (>5 m)" };
  return { status: "LIVE", warnReason: null };
}

function evalBatteryPct(v: number): { status: SensorReadingStatus; warnReason: string | null } {
  if (v < 15) return { status: "CRITICAL", warnReason: "Critical battery (<15%)" };
  if (v < 25) return { status: "WARN", warnReason: "Low battery (<25%)" };
  return { status: "LIVE", warnReason: null };
}

function evalVoltage(v: number): { status: SensorReadingStatus; warnReason: string | null } {
  if (v < 10.2) return { status: "CRITICAL", warnReason: "Low 3S LiPo voltage (<10.2 V)" };
  if (v < 10.8) return { status: "WARN", warnReason: "Battery nearing reserve (<10.8 V)" };
  return { status: "LIVE", warnReason: null };
}

function evalTds(v: number): { status: SensorReadingStatus; warnReason: string | null } {
  if (v > 1000) return { status: "CRITICAL", warnReason: "High dissolved solids (>1000 ppm)" };
  if (v > 500) return { status: "WARN", warnReason: "Elevated TDS (>500 ppm)" };
  return { status: "LIVE", warnReason: null };
}

function evalDo(v: number): { status: SensorReadingStatus; warnReason: string | null } {
  if (v < 3) return { status: "CRITICAL", warnReason: "Hypoxic water (<3 mg/L)" };
  if (v < 5) return { status: "WARN", warnReason: "Low dissolved oxygen (<5 mg/L)" };
  return { status: "LIVE", warnReason: null };
}

function compactKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function humanizeLabel(raw: string): string {
  const spaced = raw
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!spaced) return raw;
  return spaced.replace(/\b[a-z]/g, (ch) => ch.toUpperCase()).slice(0, 32);
}

function roundValue(v: number): number {
  return Math.round(v * 100) / 100;
}

function buildReadingItem(rawKey: string, value: number, fallbackUnit = ""): SensorReadingItem {
  const norm = compactKey(rawKey);
  const meta = SENSOR_ALIAS_MAP[norm];
  const rounded = roundValue(value);
  if (meta) {
    const evalRes = meta.evaluate ? meta.evaluate(rounded) : { status: "LIVE" as const, warnReason: null };
    return {
      key: meta.key,
      label: meta.label,
      value: rounded,
      unit: meta.unit || fallbackUnit,
      status: evalRes.status,
      warnReason: evalRes.warnReason,
    };
  }
  return {
    key: norm || rawKey.toLowerCase(),
    label: humanizeLabel(rawKey),
    value: rounded,
    unit: fallbackUnit,
    status: "LIVE",
    warnReason: null,
  };
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function unwrapJsonObject(parsed: unknown): Record<string, unknown> | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  for (const wrapper of ["data", "sensors", "readings", "values"]) {
    const candidate = obj[wrapper];
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      return candidate as Record<string, unknown>;
    }
  }
  return obj;
}

export function normalizeSensorPath(rawPath?: string): { ok: boolean; path: string; reason?: string } {
  const trimmed = String(rawPath ?? "").trim();
  if (!trimmed) return { ok: true, path: "" };
  if (trimmed.length > 128) return { ok: false, path: "", reason: "Sensor endpoint path is too long (max 128 chars)." };
  if (/\s/.test(trimmed) || trimmed.includes("..") || /^https?:\/\//i.test(trimmed)) {
    return { ok: false, path: "", reason: "Sensor endpoint path must be a relative path like /data or /." };
  }
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (!/^\/[A-Za-z0-9._\-/?=&]*$/.test(normalized)) {
    return { ok: false, path: "", reason: "Sensor endpoint path contains unsupported characters." };
  }
  return { ok: true, path: normalized };
}

export function normalizeAndValidateSensorUrl(
  rawInput: string,
  opts?: { allowLoopback?: boolean }
): CamUrlValidation & { normalizedUrl?: string; extractedPath?: string } {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) {
    return { ok: false, reason: "Sensor ESP IP or URL is required" };
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const validation = validateCamUrl(withScheme, opts);
  if (!validation.ok || !validation.parsedUrl) {
    return validation;
  }
  const parsed = validation.parsedUrl;
  const originOnly = `${parsed.protocol}//${parsed.host}`;
  const extractedPath = parsed.pathname && parsed.pathname !== "/" ? `${parsed.pathname}${parsed.search}` : "";
  return {
    ok: true,
    parsedUrl: parsed,
    normalizedUrl: originOnly,
    extractedPath,
  };
}

export function parseSensorPayload(
  rawBody: string,
  contentType = ""
): { readings: SensorReadingItem[]; parsedFormat: "json" | "text" | "none" } {
  const trimmed = String(rawBody || "").trim();
  if (!trimmed) return { readings: [], parsedFormat: "none" };

  // 1. Try JSON first if header hints JSON or body starts with "{"
  if (contentType.toLowerCase().includes("json") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const root = unwrapJsonObject(parsed);
      if (root) {
        const byKey = new Map<string, SensorReadingItem>();
        for (const [k, v] of Object.entries(root)) {
          const compact = compactKey(k);
          if (!compact || IGNORED_META_KEYS.has(compact)) continue;
          const num = toFiniteNumber(v);
          if (num !== null) {
            const item = buildReadingItem(k, num);
            byKey.set(item.key, item);
          }
        }
        if (byKey.size > 0) {
          return { readings: Array.from(byKey.values()), parsedFormat: "json" };
        }
        return { readings: [], parsedFormat: "json" };
      }
    } catch {
      // Fall through to plain-text/HTML extraction
    }
  }

  // 2. Plain-text / HTML fallback (e.g. "Temperature: 28.5 °C\npH: 7.2")
  const cleaned = trimmed
    .replace(/<script[\s\S]*?<\/script>/gi, "\n")
    .replace(/<style[\s\S]*?<\/style>/gi, "\n")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&deg;/gi, "°")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#176;/g, "°");

  const lineRegex = /^\s*([A-Za-z][A-Za-z0-9 _()\-/]{1,28}?)\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*(°C|°F|NTU|ppm|mg\/L|µS\/cm|uS\/cm|hPa|mbar|bar|cm|mm|m|V|%|pH)?\s*$/i;
  const byKey = new Map<string, SensorReadingItem>();
  const lines = cleaned.split(/\r?\n/);
  for (const line of lines) {
    if (line.length > 96) continue;
    const m = lineRegex.exec(line);
    if (!m) continue;
    const rawLabel = m[1].trim();
    const compact = compactKey(rawLabel);
    if (!compact || IGNORED_META_KEYS.has(compact)) continue;
    const num = Number(m[2]);
    if (!Number.isFinite(num)) continue;
    const unit = (m[3] || "").replace("uS/cm", "µS/cm");
    const item = buildReadingItem(rawLabel, num, unit);
    if (!byKey.has(item.key)) {
      byKey.set(item.key, item);
    }
  }

  if (byKey.size > 0) {
    return { readings: Array.from(byKey.values()), parsedFormat: "text" };
  }

  return { readings: [], parsedFormat: "none" };
}

interface HttpFetchResult {
  statusCode: number;
  contentType: string;
  body: string;
  latencyMs: number;
}

function fetchSensorText(urlStr: string, timeoutMs = SENSOR_HTTP_TIMEOUT_MS): Promise<HttpFetchResult> {
  return new Promise((resolve, reject) => {
    const startMs = Date.now();
    let settled = false;
    const done = (err: Error | null, res?: HttpFetchResult) => {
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
        headers: { Connection: "close", Accept: "application/json, text/plain, text/html, */*" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on("data", (chunk: Buffer) => {
          if (totalBytes < SENSOR_RESPONSE_MAX_BYTES) {
            const slice = chunk.subarray(0, SENSOR_RESPONSE_MAX_BYTES - totalBytes);
            chunks.push(slice);
            totalBytes += slice.length;
          }
        });
        res.on("end", () => {
          done(null, {
            statusCode: res.statusCode ?? 0,
            contentType: String(res.headers["content-type"] || ""),
            body: Buffer.concat(chunks).toString("utf8"),
            latencyMs: Date.now() - startMs,
          });
        });
        res.on("error", (err) => done(err));
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Sensor ESP request timed out after ${timeoutMs}ms`));
    });
    req.on("error", (err) => done(err));
    req.end();
  });
}

export class EspSensorService {
  private targetUrl: string;
  private configuredPath: string;
  private resolvedPath = "";
  private contentType = "";
  private parsedFormat: "json" | "text" | "none" = "none";
  private httpStatus: number | null = null;
  private latencyMs: number | null = null;
  private readings: SensorReadingItem[] = [];
  private history: SensorHistoryPoint[] = [];
  private rawPreview = "";
  private lastUpdatedAtMs: number | null = null;
  private lastSuccessAtMs: number | null = null;
  private relayLastSeenAtMs: number | null = null;
  private lastError: string | null = null;

  constructor(initialUrl?: string, initialPath?: string, opts?: { allowLoopback?: boolean }) {
    const candidate = initialUrl || process.env.SENSOR_ESP_URL || DEFAULT_SENSOR_URL;
    const urlCheck = normalizeAndValidateSensorUrl(candidate, opts);
    this.targetUrl = urlCheck.ok && urlCheck.normalizedUrl ? urlCheck.normalizedUrl : DEFAULT_SENSOR_URL;

    const pathCandidate = initialPath ?? process.env.SENSOR_ESP_PATH ?? urlCheck.extractedPath ?? "";
    const pathCheck = normalizeSensorPath(pathCandidate);
    this.configuredPath = pathCheck.ok ? pathCheck.path : "";
  }

  public getTargetUrl(): string {
    return this.targetUrl;
  }

  public getTargetHost(): string {
    try {
      return new URL(this.targetUrl).host;
    } catch {
      return "10.89.228.84";
    }
  }

  public getConfiguredPath(): string {
    return this.configuredPath;
  }

  public updateConfig(
    rawUrl: string,
    rawPath?: string,
    opts?: { allowLoopback?: boolean }
  ): { ok: boolean; targetUrl: string; targetHost: string; configuredPath: string; reason?: string } {
    const urlCheck = normalizeAndValidateSensorUrl(rawUrl, opts);
    if (!urlCheck.ok || !urlCheck.normalizedUrl) {
      return {
        ok: false,
        targetUrl: this.targetUrl,
        targetHost: this.getTargetHost(),
        configuredPath: this.configuredPath,
        reason: urlCheck.reason || "Invalid sensor ESP IP/URL",
      };
    }

    const pathInput = rawPath !== undefined ? rawPath : (urlCheck.extractedPath || "");
    const pathCheck = normalizeSensorPath(pathInput);
    if (!pathCheck.ok) {
      return {
        ok: false,
        targetUrl: this.targetUrl,
        targetHost: this.getTargetHost(),
        configuredPath: this.configuredPath,
        reason: pathCheck.reason || "Invalid sensor endpoint path",
      };
    }

    const changedTarget = urlCheck.normalizedUrl !== this.targetUrl || pathCheck.path !== this.configuredPath;
    this.targetUrl = urlCheck.normalizedUrl;
    this.configuredPath = pathCheck.path;
    if (changedTarget) {
      this.resolvedPath = "";
      this.lastError = null;
      this.history = [];
    }

    return {
      ok: true,
      targetUrl: this.targetUrl,
      targetHost: this.getTargetHost(),
      configuredPath: this.configuredPath,
    };
  }

  private recordSnapshotData(params: {
    rawBody: string;
    contentType: string;
    sourcePath: string;
    httpStatus: number | null;
    latencyMs: number | null;
    nowMs: number;
  }): { readings: SensorReadingItem[]; parsedFormat: "json" | "text" | "none" } {
    const clippedBody = String(params.rawBody || "").slice(0, SENSOR_RESPONSE_MAX_BYTES);
    const { readings, parsedFormat } = parseSensorPayload(clippedBody, params.contentType);

    this.contentType = params.contentType.slice(0, 128);
    this.resolvedPath = params.sourcePath.slice(0, 128);
    this.httpStatus = params.httpStatus;
    this.latencyMs = params.latencyMs;
    this.parsedFormat = parsedFormat;
    this.rawPreview = clippedBody.slice(0, SENSOR_RAW_PREVIEW_MAX_CHARS);
    this.readings = readings;
    this.lastUpdatedAtMs = params.nowMs;
    this.lastSuccessAtMs = params.nowMs;
    this.lastError = null;

    if (readings.length > 0) {
      const values: Record<string, number> = {};
      for (const item of readings) {
        values[item.key] = item.value;
      }
      this.history.push({ timestampMs: params.nowMs, values });
      if (this.history.length > SENSOR_HISTORY_MAX) {
        this.history.splice(0, this.history.length - SENSOR_HISTORY_MAX);
      }
    }

    return { readings, parsedFormat };
  }

  private isRelayFresh(nowMs = Date.now()): boolean {
    return Boolean(this.relayLastSeenAtMs && nowMs - this.relayLastSeenAtMs <= SENSOR_STALE_MS);
  }

  public getSnapshot(isCloud: boolean): SensorStatusSnapshot {
    const now = Date.now();
    const directFresh = Boolean(this.lastSuccessAtMs && now - this.lastSuccessAtMs <= SENSOR_STALE_MS);
    const relayFresh = this.isRelayFresh(now);
    const useRelay = isCloud || (!directFresh && relayFresh);
    const isFresh = useRelay ? relayFresh : directFresh;
    const stale = Boolean(!isFresh && (useRelay ? this.relayLastSeenAtMs : this.lastSuccessAtMs));
    return {
      online: isFresh && !this.lastError,
      stale,
      mode: useRelay ? "RELAY" : "DIRECT",
      targetUrl: this.targetUrl,
      targetHost: this.getTargetHost(),
      configuredPath: this.configuredPath,
      resolvedPath: this.resolvedPath,
      contentType: this.contentType,
      parsedFormat: this.parsedFormat,
      httpStatus: this.httpStatus,
      latencyMs: this.latencyMs,
      readings: this.readings,
      history: this.history,
      rawPreview: this.rawPreview,
      lastUpdatedAtMs: this.lastUpdatedAtMs,
      relayLastSeenAtMs: this.relayLastSeenAtMs,
      lastError: this.lastError,
    };
  }

  public async checkStatus(isCloud: boolean): Promise<SensorStatusSnapshot> {
    if (isCloud || this.isRelayFresh()) {
      return this.getSnapshot(true);
    }

    const candidates: string[] = [];
    if (this.configuredPath) {
      candidates.push(this.configuredPath);
    } else {
      if (this.resolvedPath) candidates.push(this.resolvedPath);
      for (const p of SENSOR_PROBE_PATHS) {
        if (!candidates.includes(p)) candidates.push(p);
      }
    }

    let firstOkFallback: { path: string; res: HttpFetchResult } | null = null;
    let lastErrMsg: string | null = null;

    for (const candidatePath of candidates) {
      try {
        const res = await fetchSensorText(`${this.targetUrl}${candidatePath}`, SENSOR_HTTP_TIMEOUT_MS);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          const parsed = parseSensorPayload(res.body, res.contentType);
          if (parsed.readings.length > 0 || this.configuredPath) {
            this.recordSnapshotData({
              rawBody: res.body,
              contentType: res.contentType,
              sourcePath: candidatePath,
              httpStatus: res.statusCode,
              latencyMs: res.latencyMs,
              nowMs: Date.now(),
            });
            return this.getSnapshot(false);
          }
          if (!firstOkFallback) {
            firstOkFallback = { path: candidatePath, res };
          }
        } else {
          lastErrMsg = `Sensor ESP returned HTTP ${res.statusCode} on ${candidatePath}`;
        }
      } catch (err) {
        lastErrMsg = err instanceof Error ? err.message : "Sensor ESP unreachable";
        // Network error / timeout means the host itself is down — fail fast instead of waiting 4x timeouts
        break;
      }
    }

    if (firstOkFallback) {
      this.recordSnapshotData({
        rawBody: firstOkFallback.res.body,
        contentType: firstOkFallback.res.contentType,
        sourcePath: firstOkFallback.path,
        httpStatus: firstOkFallback.res.statusCode,
        latencyMs: firstOkFallback.res.latencyMs,
        nowMs: Date.now(),
      });
      return this.getSnapshot(false);
    }

    this.lastError = lastErrMsg || `Sensor ESP unreachable at ${this.getTargetHost()}`;
    return { ...this.getSnapshot(false), online: false };
  }

  public ingestRelayReading(payload: SensorRelayPushPayload): SensorStatusSnapshot {
    const now = Date.now();
    this.relayLastSeenAtMs = now;

    if (payload.error && payload.error.trim()) {
      this.lastError = payload.error.trim().slice(0, 256);
      this.httpStatus = payload.httpStatus ?? null;
      return { ...this.getSnapshot(true), online: false };
    }

    this.recordSnapshotData({
      rawBody: payload.rawBody,
      contentType: payload.contentType || "",
      sourcePath: payload.sourcePath || "/",
      httpStatus: payload.httpStatus ?? 200,
      latencyMs: typeof payload.latencyMs === "number" && Number.isFinite(payload.latencyMs)
        ? Math.max(0, Math.round(payload.latencyMs))
        : null,
      nowMs: now,
    });
    return this.getSnapshot(true);
  }
}
