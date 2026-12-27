import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
    Camera,
    Cpu,
    Gauge,
    Wifi,
    AlertTriangle,
    RefreshCw,
    Copy,
    Check,
    Terminal,
    Settings,
    Loader2,
    BookOpen,
    ChevronDown,
    ChevronUp,
    Smartphone,
    KeyRound
} from "lucide-react";
import {
    getCameraStatus,
    getRobotConfig,
    saveRobotConfig,
    testCameraConnection,
    getNodeMcuMotorStatus,
    updateNodeMcuMotorConfig,
    getLiveSensorStatus,
    getDeviceRelayToken,
    updateLiveSensorConfig,
    getAuthToken,
    isGuestToken
} from "../services/api";
import { toast } from "./Toast";

const DEVICE_CONFIG_EVENT = "vsty:device-config-updated";
const DEFAULT_RENDER_URL = "https://submersible-micro-robot.onrender.com";

function extractHost(rawUrlOrIp) {
    const trimmed = String(rawUrlOrIp || "").trim();
    if (!trimmed) return "";
    return trimmed.replace(/^https?:\/\//i, "").split("/")[0].split(":")[0];
}

function ipv4Prefix(rawHost) {
    const parts = extractHost(rawHost).split(".");
    if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
        return parts.slice(0, 3).join(".");
    }
    return "";
}

function formatAge(tsMs) {
    if (!tsMs) return "never";
    const sec = Math.max(0, Math.round((Date.now() - tsMs) / 1000));
    if (sec < 2) return "just now";
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    return `${min}m ago`;
}

export default function DeviceFleetBar() {
    const navigate = useNavigate();
    const [cam, setCam] = useState({
        online: false,
        host: "",
        streamPort: 81,
        capturePort: 80,
        streamPath: "/stream",
        capturePath: "/capture",
        connectionMode: "LOCAL_GATEWAY",
        latencyMs: null,
        mode: "DIRECT",
        isCloud: false,
        lastMessage: ""
    });
    const [motor, setMotor] = useState({
        online: false,
        mode: "DIRECT",
        targetHost: "192.168.4.1",
        targetUrl: "http://192.168.4.1",
        latencyMs: null,
        lastUpdatedAtMs: null,
        lastError: null
    });
    const [sensor, setSensor] = useState({
        online: false,
        stale: false,
        mode: "DIRECT",
        targetHost: "10.89.228.84",
        targetUrl: "http://10.89.228.84",
        configuredPath: "",
        resolvedPath: "",
        readingCount: 0,
        latencyMs: null,
        lastUpdatedAtMs: null,
        lastError: null
    });

    const [editing, setEditing] = useState(null); // null | "camera" | "motor" | "sensor"
    const editingRef = useRef(null);
    editingRef.current = editing;

    const [camDraft, setCamDraft] = useState("");
    const [camStreamPort, setCamStreamPort] = useState(81);
    const [camCapturePort, setCamCapturePort] = useState(80);
    const [camStreamPath, setCamStreamPath] = useState("/stream");
    const [camCapturePath, setCamCapturePath] = useState("/capture");
    const [testingCam, setTestingCam] = useState(false);

    const [motorDraft, setMotorDraft] = useState("192.168.4.1");
    const [sensorDraft, setSensorDraft] = useState("10.89.228.84");
    const [sensorPathDraft, setSensorPathDraft] = useState("");

    const [showSetupSteps, setShowSetupSteps] = useState(false);
    const [targetServer, setTargetServer] = useState(() => {
        if (typeof window === "undefined") return "render";
        const host = window.location.hostname;
        return host === "localhost" || host === "127.0.0.1" ? "render" : "origin";
    });
    const [copied, setCopied] = useState(false);
    const [saving, setSaving] = useState(false);

    const refreshAll = useCallback(async (probeNow = false) => {
        const [camRes, cfgRes, motorRes, sensorRes] = await Promise.all([
            getCameraStatus(true).catch(() => null),
            getRobotConfig().catch(() => null),
            getNodeMcuMotorStatus(!probeNow).catch(() => null),
            getLiveSensorStatus(!probeNow).catch(() => null)
        ]);

        if (camRes?.status || cfgRes?.config) {
            const cfg = cfgRes?.config || {};
            const isOnline = Boolean(camRes?.status?.online);
            const isCloud = Boolean(camRes?.status?.isCloudEnvironment);
            setCam((prev) => ({
                online: isOnline,
                host: cfg.cameraIp ?? prev.host,
                streamPort: Number(cfg.streamPort) || prev.streamPort || 81,
                capturePort: Number(cfg.capturePort) || prev.capturePort || 80,
                streamPath: cfg.streamPath || prev.streamPath || "/stream",
                capturePath: cfg.capturePath || prev.capturePath || "/capture",
                connectionMode: cfg.connectionMode || prev.connectionMode || "LOCAL_GATEWAY",
                latencyMs: camRes?.status?.latencyMs ?? null,
                mode: isCloud ? "RELAY" : "DIRECT",
                isCloud,
                lastMessage: camRes?.status?.message || (isOnline ? "Camera reachable" : "Not reachable")
            }));
            if (editingRef.current !== "camera") {
                if (cfg.cameraIp !== undefined) setCamDraft(cfg.cameraIp || "");
                if (cfg.streamPort) setCamStreamPort(Number(cfg.streamPort) || 81);
                if (cfg.capturePort) setCamCapturePort(Number(cfg.capturePort) || 80);
                if (cfg.streamPath) setCamStreamPath(cfg.streamPath);
                if (cfg.capturePath) setCamCapturePath(cfg.capturePath);
            }
        }

        if (motorRes?.success) {
            setMotor({
                online: Boolean(motorRes.online),
                mode: motorRes.mode || "DIRECT",
                targetHost: motorRes.targetHost || "192.168.4.1",
                targetUrl: motorRes.targetUrl || "http://192.168.4.1",
                latencyMs: motorRes.lastLatencyMs ?? null,
                lastUpdatedAtMs: motorRes.lastUpdatedAtMs ?? null,
                lastError: motorRes.lastError || null
            });
            if (editingRef.current !== "motor" && motorRes.targetHost) {
                setMotorDraft(motorRes.targetHost);
            }
        }

        if (sensorRes?.success) {
            setSensor({
                online: Boolean(sensorRes.online),
                stale: Boolean(sensorRes.stale),
                mode: sensorRes.mode || "DIRECT",
                targetHost: sensorRes.targetHost || "10.89.228.84",
                targetUrl: sensorRes.targetUrl || "http://10.89.228.84",
                configuredPath: sensorRes.configuredPath || "",
                resolvedPath: sensorRes.resolvedPath || "",
                readingCount: Array.isArray(sensorRes.readings) ? sensorRes.readings.length : 0,
                latencyMs: sensorRes.latencyMs ?? null,
                lastUpdatedAtMs: sensorRes.lastUpdatedAtMs ?? null,
                lastError: sensorRes.lastError || null
            });
            if (editingRef.current !== "sensor" && sensorRes.targetHost) {
                setSensorDraft(sensorRes.targetHost);
                setSensorPathDraft(sensorRes.configuredPath || "");
            }
        }
    }, []);

    useEffect(() => {
        refreshAll(false);
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") {
                refreshAll(false);
            }
        }, 5000);
        const onConfigUpdate = () => refreshAll(false);
        window.addEventListener(DEVICE_CONFIG_EVENT, onConfigUpdate);
        return () => {
            clearInterval(timer);
            window.removeEventListener(DEVICE_CONFIG_EVENT, onConfigUpdate);
        };
    }, [refreshAll]);

    const handleCamIpInput = (val) => {
        const trimmed = val.trim();
        if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            try {
                const u = new URL(trimmed);
                setCamDraft(u.hostname);
                if (u.port) {
                    const p = Number(u.port);
                    if (p >= 1 && p <= 65535) {
                        setCamStreamPort(p);
                        setCamCapturePort(p);
                        if (p === 8080) {
                            setCamStreamPath("/video");
                            setCamCapturePath("/shot.jpg");
                        }
                    }
                }
                if (u.pathname && u.pathname !== "/") {
                    setCamStreamPath(u.pathname);
                }
                return;
            } catch {
                // Keep raw value below
            }
        }
        setCamDraft(val);
    };

    const saveCameraIp = async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
            const res = await saveRobotConfig({
                cameraIp: camDraft.trim(),
                streamPort: Number(camStreamPort) || 81,
                capturePort: Number(camCapturePort) || 80,
                streamPath: camStreamPath.trim() || "/stream",
                capturePath: camCapturePath.trim() || "/capture",
                connectionMode: cam.connectionMode || "LOCAL_GATEWAY"
            });
            if (res?.success) {
                setEditing(null);
                toast.success(`Camera ESP saved: ${camDraft.trim() || "unconfigured"}`);
                window.dispatchEvent(new CustomEvent(DEVICE_CONFIG_EVENT));
            } else {
                toast.error(res?.message || "Invalid Camera ESP IP or port");
            }
        } finally {
            setSaving(false);
        }
    };

    const handleTestCamera = async () => {
        setTestingCam(true);
        try {
            const res = await testCameraConnection({
                cameraIp: camDraft.trim(),
                streamPort: Number(camStreamPort) || 81,
                capturePort: Number(camCapturePort) || 80,
                streamPath: camStreamPath.trim() || "/stream",
                capturePath: camCapturePath.trim() || "/capture"
            });
            if (res?.success && res?.status === "Connected") {
                toast.success(res.message || "Camera ESP verified and streaming!");
                window.dispatchEvent(new CustomEvent(DEVICE_CONFIG_EVENT));
            } else {
                toast.warning(res?.message || "Camera ESP unreachable at that address.");
            }
        } finally {
            setTestingCam(false);
        }
    };

    const saveMotorIp = async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
            const res = await updateNodeMcuMotorConfig(motorDraft);
            if (res?.success) {
                setEditing(null);
                toast.success(`Motor ESP saved: ${res.targetHost}`);
                window.dispatchEvent(new CustomEvent(DEVICE_CONFIG_EVENT));
            } else {
                toast.error(res?.message || "Invalid private LAN IP for Motor ESP");
            }
        } finally {
            setSaving(false);
        }
    };

    const saveSensorIp = async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
            const res = await updateLiveSensorConfig(sensorDraft, sensorPathDraft);
            if (res?.success) {
                setEditing(null);
                toast.success(`Sensor ESP saved: ${res.targetHost}${res.configuredPath || ""}`);
                window.dispatchEvent(new CustomEvent(DEVICE_CONFIG_EVENT));
            } else {
                toast.error(res?.message || "Invalid private LAN IP/path for Sensor ESP");
            }
        } finally {
            setSaving(false);
        }
    };

    const motorPrefix = ipv4Prefix(motor.targetHost);
    const sensorPrefix = ipv4Prefix(sensor.targetHost);
    const camPrefix = ipv4Prefix(cam.host);
    const hasDualSubnetConflict = Boolean(motorPrefix && sensorPrefix && motorPrefix !== sensorPrefix);
    const hasCamSubnetWarning = Boolean(
        camPrefix && sensorPrefix && camPrefix !== sensorPrefix
    );

    const buildGatewayCommand = (includeSecretAndDefaults) => {
        const parts = ["py -u tools/camera_gateway.py"];
        if (cam.host) {
            const streamPath = cam.streamPath.startsWith("/") ? cam.streamPath : `/${cam.streamPath}`;
            parts.push(`--camera-url "http://${cam.host}:${cam.streamPort}${streamPath}"`);
        } else {
            parts.push("--no-camera");
        }
        if (motor.targetUrl) {
            parts.push(`--motor-url "${motor.targetUrl}"`);
        }
        if (sensor.targetUrl) {
            parts.push(`--sensor-url "${sensor.targetUrl}"`);
            if (sensor.configuredPath) {
                parts.push(`--sensor-path "${sensor.configuredPath}"`);
            }
        }
        const serverUrl = targetServer === "origin" && typeof window !== "undefined"
            ? window.location.origin
            : DEFAULT_RENDER_URL;
        if (targetServer === "origin" || (includeSecretAndDefaults && serverUrl !== DEFAULT_RENDER_URL)) {
            parts.push(`--server-url "${serverUrl}"`);
        }

        const rawToken = getAuthToken();
        const hasValidToken = Boolean(rawToken && !isGuestToken(rawToken));
        if (includeSecretAndDefaults) {
            parts.push(`--token "${hasValidToken ? rawToken : "<YOUR_OPERATOR_TOKEN>"}"`);
        }
        return { cmd: parts.join(" "), hasValidToken };
    };

    const previewCmd = buildGatewayCommand(false);

    const handleCopyCmd = async () => {
        const { cmd, hasValidToken } = buildGatewayCommand(true);
        try {
            await navigator.clipboard.writeText(cmd);
            setCopied(true);
            if (hasValidToken) {
                toast.success("Full CMD/PowerShell command copied (includes your private token automatically)!");
            } else {
                toast.warning("Copied with placeholder token — sign in as an operator first to include your real token.");
            }
            setTimeout(() => setCopied(false), 2200);
        } catch {
            toast.warning("Copy failed — please allow clipboard access in your browser.");
        }
    };

    const cards = [
        {
            id: "camera",
            title: "ESP #1 · Camera",
            icon: <Camera size={15} />,
            online: cam.online,
            stale: false,
            mode: cam.mode,
            host: cam.host ? `${cam.host}:${cam.streamPort}${cam.streamPath}` : "Unconfigured",
            detail: cam.latencyMs !== null
                ? `${cam.latencyMs} ms`
                : cam.lastMessage || "Click IP to set & test"
        },
        {
            id: "motor",
            title: "ESP #2 · Motors (NodeMCU)",
            icon: <Cpu size={15} />,
            online: motor.online,
            stale: false,
            mode: motor.mode,
            host: motor.targetHost,
            detail: motor.latencyMs !== null ? `${motor.latencyMs} ms` : formatAge(motor.lastUpdatedAtMs)
        },
        {
            id: "sensor",
            title: "ESP #3 · Sensors",
            icon: <Gauge size={15} />,
            online: sensor.online,
            stale: sensor.stale,
            mode: sensor.mode,
            host: `${sensor.targetHost}${sensor.resolvedPath || sensor.configuredPath || ""}`,
            detail: sensor.online
                ? `${sensor.readingCount} metrics${sensor.latencyMs !== null ? ` · ${sensor.latencyMs} ms` : ""}`
                : sensor.lastUpdatedAtMs
                    ? formatAge(sensor.lastUpdatedAtMs)
                    : "Awaiting response"
        }
    ];

    return (
        <section style={{
            background: "linear-gradient(145deg, #0f172a, #080e1a)",
            border: "1px solid rgba(34, 211, 238, 0.25)",
            borderRadius: "16px",
            padding: "12px 14px",
            marginBottom: "16px",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
            boxShadow: "0 4px 18px rgba(0, 0, 0, 0.35)"
        }}>
            <div style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
                flexWrap: "wrap"
            }}>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <Wifi size={15} style={{ color: "#22d3ee" }} />
                    <strong style={{ color: "#e2e8f0", fontSize: "13px", letterSpacing: "0.02em" }}>
                        3-ESP Device Hub
                    </strong>
                    <span style={{ fontSize: "11px", color: "#64748b" }}>
                        {cam.isCloud ? "Render Cloud Relay" : "Local LAN Direct"}
                    </span>
                </div>

                <button
                    type="button"
                    onClick={() => refreshAll(true)}
                    style={chipActionBtn}
                    title="Refresh all 3 ESP device statuses"
                >
                    <RefreshCw size={12} /> Refresh
                </button>
            </div>

            {/* All 3 ESPs side-by-side — single authoritative IP config hub */}
            <div style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: "10px"
            }}>
                {cards.map((c) => {
                    const accent = c.online ? "#4ade80" : c.stale ? "#fbbf24" : "#f87171";
                    const label = c.online ? "ONLINE" : c.stale ? "STALE" : "OFFLINE";
                    return (
                        <div
                            key={c.id}
                            style={{
                                background: "#080e1a",
                                border: `1px solid ${c.online ? "rgba(74, 222, 128, 0.35)" : "rgba(148, 163, 184, 0.16)"}`,
                                borderRadius: "12px",
                                padding: "10px 12px",
                                display: "flex",
                                flexDirection: "column",
                                gap: "5px"
                            }}
                        >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "#cbd5e1", fontSize: "12px", fontWeight: 700 }}>
                                    <span style={{ color: "#38bdf8", display: "inline-flex" }}>{c.icon}</span>
                                    {c.title}
                                </span>
                                <span style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "5px",
                                    fontSize: "10px",
                                    fontWeight: 700,
                                    color: accent,
                                    background: `${accent}1a`,
                                    border: `1px solid ${accent}66`,
                                    borderRadius: "999px",
                                    padding: "2px 7px"
                                }}>
                                    <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: accent }} />
                                    {label} · {c.mode}
                                </span>
                            </div>

                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                                <code style={{ color: "#38bdf8", fontSize: "11.5px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {c.host}
                                </code>
                                <button
                                    type="button"
                                    onClick={() => setEditing((prev) => (prev === c.id ? null : c.id))}
                                    style={{ ...chipActionBtn, padding: "2px 6px", fontSize: "10.5px" }}
                                >
                                    <Settings size={10} /> {editing === c.id ? "Close" : "IP"}
                                </button>
                            </div>

                            <div style={{ fontSize: "10.5px", color: "#94a3b8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {c.detail}
                            </div>
                        </div>
                    );
                })}
            </div>

            {editing === "camera" && (
                <form onSubmit={saveCameraIp} style={{ ...editRowStyle, flexDirection: "column", alignItems: "stretch" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#e2e8f0" }}>Camera ESP:</span>
                        <input
                            type="text"
                            value={camDraft}
                            onChange={(e) => handleCamIpInput(e.target.value)}
                            placeholder="10.41.235.60 or http://ip:port/stream"
                            style={inputStyle}
                        />
                        <button type="button" onClick={handleTestCamera} disabled={testingCam} style={chipActionBtn}>
                            {testingCam ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                            {testingCam ? "Testing..." : "Test"}
                        </button>
                        <button type="submit" disabled={saving} style={saveBtnStyle}>
                            {saving ? "Saving..." : "Save"}
                        </button>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <input
                            type="number"
                            value={camStreamPort}
                            onChange={(e) => setCamStreamPort(Number(e.target.value) || 81)}
                            placeholder="Stream Port"
                            title="Stream Port"
                            style={{ ...inputStyle, maxWidth: "90px", flex: "none" }}
                        />
                        <input
                            type="text"
                            value={camStreamPath}
                            onChange={(e) => setCamStreamPath(e.target.value)}
                            placeholder="/stream"
                            title="Stream Path"
                            style={{ ...inputStyle, maxWidth: "120px", flex: "none" }}
                        />
                        <input
                            type="number"
                            value={camCapturePort}
                            onChange={(e) => setCamCapturePort(Number(e.target.value) || 80)}
                            placeholder="Cap Port"
                            title="Capture Port"
                            style={{ ...inputStyle, maxWidth: "90px", flex: "none" }}
                        />
                        <input
                            type="text"
                            value={camCapturePath}
                            onChange={(e) => setCamCapturePath(e.target.value)}
                            placeholder="/capture"
                            title="Capture Path"
                            style={{ ...inputStyle, maxWidth: "120px", flex: "none" }}
                        />
                        <button
                            type="button"
                            onClick={() => {
                                setCamStreamPort(81);
                                setCamCapturePort(80);
                                setCamStreamPath("/stream");
                                setCamCapturePath("/capture");
                            }}
                            style={chipActionBtn}
                        >
                            ESP32-CAM
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setCamStreamPort(8080);
                                setCamCapturePort(8080);
                                setCamStreamPath("/video");
                                setCamCapturePath("/shot.jpg");
                            }}
                            style={chipActionBtn}
                        >
                            Phone Webcam
                        </button>
                    </div>
                </form>
            )}

            {editing === "motor" && (
                <form onSubmit={saveMotorIp} style={editRowStyle}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#e2e8f0" }}>Motor ESP:</span>
                    <input
                        type="text"
                        value={motorDraft}
                        onChange={(e) => setMotorDraft(e.target.value)}
                        placeholder="192.168.4.1"
                        style={inputStyle}
                    />
                    <button
                        type="button"
                        onClick={() => setMotorDraft("192.168.4.1")}
                        style={chipActionBtn}
                    >
                        AP Preset
                    </button>
                    <button type="submit" disabled={saving} style={saveBtnStyle}>
                        {saving ? "Saving..." : "Save"}
                    </button>
                </form>
            )}

            {editing === "sensor" && (
                <form onSubmit={saveSensorIp} style={editRowStyle}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#e2e8f0" }}>Sensor ESP:</span>
                    <input
                        type="text"
                        value={sensorDraft}
                        onChange={(e) => setSensorDraft(e.target.value)}
                        placeholder="10.89.228.84"
                        style={inputStyle}
                    />
                    <input
                        type="text"
                        value={sensorPathDraft}
                        onChange={(e) => setSensorPathDraft(e.target.value)}
                        placeholder="Path (auto: /data, /)"
                        style={{ ...inputStyle, maxWidth: "170px" }}
                    />
                    <button
                        type="button"
                        onClick={() => { setSensorDraft("10.89.228.84"); setSensorPathDraft(""); }}
                        style={chipActionBtn}
                    >
                        LAN Preset
                    </button>
                    <button type="submit" disabled={saving} style={saveBtnStyle}>
                        {saving ? "Saving..." : "Save"}
                    </button>
                </form>
            )}

            {(hasDualSubnetConflict || hasCamSubnetWarning) && (
                <div style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "8px",
                    padding: "9px 12px",
                    borderRadius: "10px",
                    background: "rgba(245, 158, 11, 0.12)",
                    border: "1px solid rgba(245, 158, 11, 0.45)",
                    color: "#fde68a",
                    fontSize: "11.5px",
                    lineHeight: 1.45
                }}>
                    <AlertTriangle size={16} style={{ color: "#fbbf24", flexShrink: 0, marginTop: "2px" }} />
                    <div>
                        <strong>Different Wi-Fi Subnets:</strong>{" "}
                        {hasDualSubnetConflict ? (
                            <>
                                Motors (<code>{motor.targetHost}</code>) and Sensors (<code>{sensor.targetHost}</code>) must share one hotspot (or use a 2nd Wi-Fi adapter).
                            </>
                        ) : (
                            <>
                                Camera (<code>{cam.host}</code>) and Sensors (<code>{sensor.targetHost}</code>) are on different subnets.
                            </>
                        )}
                    </div>
                </div>
            )}

            {/* Compact gateway bar: token hidden from screen, auto-included on copy */}
            <div style={{
                background: "#040812",
                border: "1px solid rgba(34, 211, 238, 0.3)",
                borderRadius: "11px",
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: "8px"
            }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11.5px", fontWeight: 700, color: "#e2e8f0" }}>
                        <Terminal size={13} style={{ color: "#22d3ee" }} />
                        Gateway Relay
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                        <button
                            type="button"
                            onClick={() => navigate("/phone-cam")}
                            style={chipActionBtn}
                            title="Open Phone / Browser Web Camera page (no IP Webcam app or Python gateway required)"
                        >
                            <Smartphone size={12} />
                            Phone Web Cam
                        </button>
                        <button
                            type="button"
                            onClick={async () => {
                                const res = await getDeviceRelayToken();
                                if (res?.success && res?.token) {
                                    await navigator.clipboard.writeText(res.token);
                                    toast.success("Copied 30-day ESP Direct-to-Cloud relay token!");
                                } else {
                                    toast.error("Sign in with an Operator account to generate a 30-day ESP token.");
                                }
                            }}
                            style={chipActionBtn}
                            title="Copy a 30-day relay token for Direct-to-Render ESP firmware"
                        >
                            <KeyRound size={12} />
                            30d ESP Token
                        </button>
                        <button
                            type="button"
                            onClick={() => setTargetServer((v) => (v === "render" ? "origin" : "render"))}
                            style={chipActionBtn}
                            title="Switch gateway target between Render Cloud and current dashboard URL"
                        >
                            Target: {targetServer === "origin" ? "This URL" : "Render"}
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowSetupSteps((v) => !v)}
                            style={chipActionBtn}
                            title="Show or hide connection setup steps"
                        >
                            <BookOpen size={12} />
                            Setup Steps
                            {showSetupSteps ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        </button>
                        <button
                            type="button"
                            onClick={handleCopyCmd}
                            style={{ ...saveBtnStyle, display: "inline-flex", alignItems: "center", gap: "5px" }}
                        >
                            {copied ? <Check size={12} /> : <Copy size={12} />}
                            {copied ? "Copied!" : "Copy Full Command"}
                        </button>
                    </div>
                </div>

                <code style={{
                    display: "block",
                    color: "#67e8f9",
                    fontSize: "11px",
                    lineHeight: 1.4,
                    overflowWrap: "anywhere",
                    background: "#02050c",
                    border: "1px solid rgba(56, 189, 248, 0.16)",
                    borderRadius: "7px",
                    padding: "6px 9px"
                }}>
                    {previewCmd.cmd}
                </code>

                {showSetupSteps ? (
                    <ol style={{
                        margin: 0,
                        padding: "8px 12px 8px 28px",
                        listStyleType: "decimal",
                        listStylePosition: "outside",
                        background: "#020611",
                        border: "1px solid rgba(56, 189, 248, 0.2)",
                        borderRadius: "8px",
                        color: "#cbd5e1",
                        fontSize: "11.5px",
                        lineHeight: 1.65
                    }}>
                        <li>Connect your laptop and all 3 ESPs to the <strong>same 2.4 GHz Wi-Fi / hotspot</strong>.</li>
                        <li>Enter &amp; <strong>Save</strong> each ESP IP in the 3 cards above.</li>
                        <li>Open CMD/PowerShell inside the folder containing <code>tools/camera_gateway.py</code> (e.g. <code>cd /d &quot;path\to\project&quot;</code>).</li>
                        <li>Click <strong>Copy Full Command</strong>, paste, and press Enter (your login token is added automatically — keep it private).</li>
                    </ol>
                ) : (
                    <div style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                        Token is hidden here and added automatically on copy. Only needed for Render — click <strong>Setup Steps</strong> for the 4-step guide.
                    </div>
                )}
            </div>
        </section>
    );
}

const chipActionBtn = {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    padding: "4px 8px",
    borderRadius: "7px",
    border: "1px solid rgba(56, 189, 248, 0.35)",
    background: "rgba(15, 23, 42, 0.9)",
    color: "#38bdf8",
    fontSize: "11px",
    fontWeight: 600,
    cursor: "pointer"
};

const editRowStyle = {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
    background: "#040812",
    padding: "8px 10px",
    borderRadius: "10px",
    border: "1px solid rgba(56, 189, 248, 0.25)"
};

const inputStyle = {
    flex: 1,
    minWidth: "140px",
    background: "#0b1222",
    border: "1px solid rgba(56, 189, 248, 0.4)",
    borderRadius: "6px",
    color: "#e2e8f0",
    padding: "5px 8px",
    fontSize: "12px",
    fontFamily: "monospace"
};

const saveBtnStyle = {
    padding: "5px 12px",
    borderRadius: "6px",
    border: "1px solid #38bdf8",
    background: "#0284c7",
    color: "#ffffff",
    fontSize: "11.5px",
    fontWeight: 700,
    cursor: "pointer"
};
