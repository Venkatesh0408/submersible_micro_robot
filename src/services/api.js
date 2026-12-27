const BASE_URL = "";
const REQUEST_TIMEOUT_MS = 8000;
const ANALYZE_TIMEOUT_MS = 45000;

export const AUTH_EXPIRED_EVENT = "vsty:auth-expired";

export function getAuthToken() {
    try {
        return localStorage.getItem("token");
    } catch {
        return null;
    }
}

export function isGuestToken(token) {
    return typeof token === "string" && token.startsWith("guest-");
}

export function getAuthHeaders(extraHeaders = {}) {
    const headers = { ...(extraHeaders || {}) };
    const token = getAuthToken();
    if (token && !headers["Authorization"] && !headers["authorization"]) {
        headers["Authorization"] = `Bearer ${token}`;
    }
    return headers;
}

function notifyIfSessionExpired(resStatus, sentToken) {
    if (
        resStatus === 401 &&
        sentToken &&
        !isGuestToken(sentToken) &&
        getAuthToken() === sentToken &&
        typeof window !== "undefined"
    ) {
        window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
    }
}

export async function authFetch(url, options = {}) {
    const { timeoutMs, signal: externalSignal, headers: extraHeaders, credentials, ...rest } = options;
    const controller = timeoutMs || externalSignal ? new AbortController() : null;
    let timeoutId = null;

    if (controller) {
        if (timeoutMs) {
            timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        }
        if (externalSignal) {
            if (externalSignal.aborted) controller.abort();
            else externalSignal.addEventListener("abort", () => controller.abort(), { once: true });
        }
    }

    const token = getAuthToken();
    try {
        const res = await fetch(url, {
            ...rest,
            headers: getAuthHeaders(extraHeaders),
            credentials: credentials ?? "include",
            ...(controller ? { signal: controller.signal } : {})
        });
        notifyIfSessionExpired(res.status, token);
        return res;
    } finally {
        if (timeoutId) clearTimeout(timeoutId);
    }
}

export async function safeFetchJson(url, options = {}) {
    try {
        const res = await authFetch(url, {
            timeoutMs: REQUEST_TIMEOUT_MS,
            ...options
        });
        const contentType = res.headers.get("content-type") || "";
        if (!contentType.includes("application/json")) {
            return null;
        }
        const text = await res.text();
        if (!text || text.trim().startsWith("<")) {
            return null;
        }
        return JSON.parse(text);
    } catch (err) {
        console.warn(`safeFetchJson failed for ${url}:`, err);
        return null;
    }
}

// De-duplicate identical in-flight GETs: if several components hit the same
// read endpoint on the same tick, they share one request/response for a short
// TTL. A cancellable caller (passes a signal) opts out so its abort is honored.
const _getCache = new Map(); // url -> { time, promise }
const GET_TTL_MS = 1500;

function cachedGet(url, options) {
    if (options && options.signal) {
        return safeFetchJson(url, options);
    }
    const now = Date.now();
    const hit = _getCache.get(url);
    if (hit && now - hit.time < GET_TTL_MS) {
        return hit.promise;
    }
    const promise = safeFetchJson(url);
    _getCache.set(url, { time: now, promise });
    setTimeout(() => {
        if (_getCache.get(url)?.promise === promise) _getCache.delete(url);
    }, GET_TTL_MS);
    return promise;
}

// ======================================================
// MEDIA STORAGE
// ======================================================

export async function fetchMedia() {
    try {
        return await safeFetchJson(`${BASE_URL}/api/media`);
    } catch (err) {
        console.error("fetchMedia error:", err);
        return [];
    }
}

export async function uploadMedia(name, fileData) {
    let base64Content = fileData;
    if (fileData.includes("base64,")) {
        base64Content = fileData.split("base64,")[1];
    }
    
    // Chunk size: 500KB of base64 string
    const chunkSize = 500 * 1024;
    const totalChunks = Math.ceil(base64Content.length / chunkSize);
    
    let lastResult = null;
    for (let i = 0; i < totalChunks; i++) {
        const chunk = base64Content.slice(i * chunkSize, (i + 1) * chunkSize);
        lastResult = await safeFetchJson(`${BASE_URL}/api/media/upload-chunk`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ name, chunk, index: i, total: totalChunks })
        });
        if (!lastResult || !lastResult.success) {
            throw new Error(lastResult?.message || "Upload failed during chunking");
        }
    }
    return lastResult;
}

export async function deleteMedia(filename) {
    return await safeFetchJson(`${BASE_URL}/api/media/${encodeURIComponent(filename)}`, {
        method: "DELETE"
    });
}

export async function pingEspCam() {
    return await safeFetchJson(`${BASE_URL}/api/esp-ping`);
}

export async function pingRaspberryPi() {
    return await pingEspCam();
}

export async function captureEspSnapshot(filename) {
    return await safeFetchJson(`${BASE_URL}/api/camera/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename })
    });
}

export async function captureRpiSnapshot(filename) {
    return await captureEspSnapshot(filename);
}

export async function getCameraConfig() {
    return await safeFetchJson(`${BASE_URL}/api/camera/config`);
}

export async function getCameraStatus(quick = true) {
    return await safeFetchJson(`${BASE_URL}/api/camera/status?quick=${quick ? "true" : "false"}`);
}

export async function updateCameraConfig(config) {
    return await safeFetchJson(`${BASE_URL}/api/camera/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config)
    });
}

export async function getDeviceRelayToken() {
    return await safeFetchJson(`${BASE_URL}/api/device/relay-token`);
}

// Persistent User Robot & Dynamic Camera Configuration APIs
export async function getRobotConfig() {
    return await safeFetchJson(`${BASE_URL}/api/robot/config`);
}

export async function saveRobotConfig(config) {
    return await safeFetchJson(`${BASE_URL}/api/robot/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config)
    });
}

export async function testCameraConnection(params = {}) {
    return await safeFetchJson(`${BASE_URL}/api/camera/test-connection`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params)
    });
}

// ======================================================
// HARDWARE CONTROLS & DIAGNOSTICS (HAL)
// ======================================================

export async function getHardwareStatus() {
    return await safeFetchJson(`${BASE_URL}/api/hardware/status`);
}

export async function armPropulsion() {
    return await safeFetchJson(`${BASE_URL}/api/hardware/arm`, { method: "POST" });
}

export async function disarmPropulsion() {
    return await safeFetchJson(`${BASE_URL}/api/hardware/disarm`, { method: "POST" });
}

export async function clearEstop() {
    return await safeFetchJson(`${BASE_URL}/api/hardware/clear-estop`, { method: "POST" });
}

export async function testMotor(channel = 1, pwm = 90, durationMs = 500) {
    return await safeFetchJson(`${BASE_URL}/api/hardware/motor-test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel, pwm, durationMs })
    });
}

export async function testServo(channel = 1, angleDeg = 90) {
    return await safeFetchJson(`${BASE_URL}/api/hardware/servo-test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel, angleDeg })
    });
}

// ======================================================
// NODEMCU ESP8266 L298N MOTOR CONTROLLER (/api/motors/*)
// ======================================================

export async function getNodeMcuMotorStatus(quick = false) {
    return await safeFetchJson(`${BASE_URL}/api/motors/status?quick=${quick ? "true" : "false"}`, {
        timeoutMs: 4500
    });
}

export async function sendNodeMcuMotorCommand(command) {
    return await safeFetchJson(`${BASE_URL}/api/motors/command`, {
        method: "POST",
        timeoutMs: 4000,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command })
    });
}

export async function updateNodeMcuMotorConfig(ipOrUrl) {
    const trimmed = String(ipOrUrl || "").trim();
    const body = /^https?:\/\//i.test(trimmed) ? { targetUrl: trimmed } : { ip: trimmed };
    return await safeFetchJson(`${BASE_URL}/api/motors/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
}

// ======================================================
// LIVE SENSOR ESP (/api/sensors/live/*)
// ======================================================

export async function getLiveSensorStatus(quick = false) {
    return await safeFetchJson(`${BASE_URL}/api/sensors/live/status?quick=${quick ? "true" : "false"}`, {
        timeoutMs: 5000
    });
}

export async function updateLiveSensorConfig(ipOrUrl, path = "") {
    const trimmed = String(ipOrUrl || "").trim();
    const body = /^https?:\/\//i.test(trimmed)
        ? { targetUrl: trimmed, path: String(path || "").trim() }
        : { ip: trimmed, path: String(path || "").trim() };
    return await safeFetchJson(`${BASE_URL}/api/sensors/live/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
}

// ======================================================
// SENSOR
// ======================================================

export async function getSensorData(options) {
    return await cachedGet(`${BASE_URL}/api/sensors`, options);
}

// ======================================================
// ROBOT STATUS
// ======================================================

export async function getRobotStatus(options){
    return await cachedGet(`${BASE_URL}/api/status`, options).catch(() => ({ status: "READY" }));
}

// ======================================================
// TELEMETRY
// ======================================================

export async function getTelemetry(options){
    return await cachedGet(`${BASE_URL}/api/telemetry`, options);
}

// ======================================================
// GPS
// ======================================================

export async function getGPS(){
    return await safeFetchJson(`${BASE_URL}/api/gps`);
}

export async function updateGpsPosition(data){
    return await safeFetchJson(`${BASE_URL}/api/gps`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data)
    });
}

export async function searchMapsGrounding(query, latitude, longitude) {
    return await safeFetchJson(`${BASE_URL}/api/maps-grounding`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, latitude, longitude })
    });
}

// ======================================================
// AI DETECTION
// ======================================================

export async function getDetections(){
    return await safeFetchJson(`${BASE_URL}/api/detections`);
}

export async function runAI(){
    return await safeFetchJson(`${BASE_URL}/api/detect`);
}

export async function analyzeImage({ image, missionName, inspectionArea, source }) {
    const res = await authFetch(`${BASE_URL}/api/analyze-image`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image, missionName, inspectionArea, source }),
        timeoutMs: ANALYZE_TIMEOUT_MS
    });
    const contentType = res.headers.get("content-type") || "";
    const text = await res.text();
    let data = null;
    if (contentType.includes("application/json") && text && !text.trim().startsWith("<")) {
        try {
            data = JSON.parse(text);
        } catch {
            data = null;
        }
    }
    return {
        ok: res.ok,
        status: res.status,
        data,
        contentType,
        isHtml: Boolean(text && text.trim().startsWith("<")),
        message: data?.message || null
    };
}

export async function saveAnalysisHistory(reportData) {
    return await authFetch(`${BASE_URL}/api/analysis-history`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reportData)
    });
}

export async function deleteAnalysisHistory(id) {
    return await authFetch(`${BASE_URL}/api/analysis-history/${encodeURIComponent(id)}`, {
        method: "DELETE"
    });
}

// ======================================================
// CAMERA
// ======================================================

export async function captureImage(){
    return await safeFetchJson(`${BASE_URL}/capture`, {
        method: "POST"
    });
}

// ======================================================
// HEALTH
// ======================================================

export async function getHealth(){
    return await safeFetchJson(`${BASE_URL}/api/health`);
}

// ======================================================
// ROBOT CONTROLS
// ======================================================

export async function startMission(){
    return await safeFetchJson(`${BASE_URL}/api/start`, { method: "POST" });
}

export async function pauseMission(){
    return await safeFetchJson(`${BASE_URL}/api/pause`, { method: "POST" });
}

export async function resumeMission(){
    return await safeFetchJson(`${BASE_URL}/api/resume`, { method: "POST" });
}

export async function stopMission(){
    return await safeFetchJson(`${BASE_URL}/api/stop`, { method: "POST" });
}

export async function returnHome(){
    return await safeFetchJson(`${BASE_URL}/api/home`, { method: "POST" });
}

// ======================================================
// WAYPOINTS
// ======================================================

export async function saveWaypoints(waypoints){
    return await safeFetchJson(`${BASE_URL}/api/waypoints`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ waypoints })
    });
}

export async function emergencyStopMission(){
    return await safeFetchJson(`${BASE_URL}/api/emergency-stop`, {
        method: "POST"
    });
}
