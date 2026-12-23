import { useCallback, useEffect, useRef, useState } from "react";
import {
    Activity,
    Code2,
    Download,
    RefreshCw,
    Settings,
    WifiOff,
    AlertTriangle
} from "lucide-react";
import { getLiveSensorStatus, updateLiveSensorConfig } from "../services/api";
import { toast } from "./Toast";

const DEVICE_CONFIG_EVENT = "vsty:device-config-updated";

function Sparkline({ values, color }) {
    if (!Array.isArray(values) || values.length < 2) {
        return (
            <div style={{ height: "28px", display: "flex", alignItems: "center", fontSize: "10px", color: "#475569" }}>
                Collecting trend...
            </div>
        );
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    const width = 140;
    const height = 28;
    const points = values
        .map((v, i) => {
            const x = (i / (values.length - 1)) * width;
            const y = height - 3 - ((v - min) / range) * (height - 6);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(" ");

    return (
        <svg
            viewBox={`0 0 ${width} ${height}`}
            style={{ width: "100%", height: "28px", display: "block" }}
            aria-hidden="true"
        >
            <polyline
                fill="none"
                stroke={color}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={points}
            />
        </svg>
    );
}

function formatAge(tsMs) {
    if (!tsMs) return "No samples yet";
    const sec = Math.max(0, Math.round((Date.now() - tsMs) / 1000));
    if (sec < 2) return "Updated just now";
    if (sec < 60) return `Updated ${sec}s ago`;
    return `Updated ${Math.floor(sec / 60)}m ago`;
}

function escapeCsvCell(val) {
    const s = String(val ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default function LiveSensorPanel() {
    const [snap, setSnap] = useState({
        online: false,
        stale: false,
        mode: "DIRECT",
        targetUrl: "http://10.89.228.84",
        targetHost: "10.89.228.84",
        configuredPath: "",
        resolvedPath: "",
        contentType: "",
        parsedFormat: "none",
        httpStatus: null,
        latencyMs: null,
        readings: [],
        history: [],
        rawPreview: "",
        lastUpdatedAtMs: null,
        lastError: null
    });
    const [editing, setEditing] = useState(false);
    const editingRef = useRef(false);
    editingRef.current = editing;
    const [ipDraft, setIpDraft] = useState("10.89.228.84");
    const [pathDraft, setPathDraft] = useState("");
    const [showRaw, setShowRaw] = useState(false);
    const [saving, setSaving] = useState(false);
    const [refreshing, setRefreshing] = useState(false);

    const fetchStatus = useCallback(async (manual = false) => {
        if (manual) setRefreshing(true);
        try {
            const res = await getLiveSensorStatus(false);
            if (res && res.success) {
                setSnap({
                    online: Boolean(res.online),
                    stale: Boolean(res.stale),
                    mode: res.mode || "DIRECT",
                    targetUrl: res.targetUrl || "http://10.89.228.84",
                    targetHost: res.targetHost || "10.89.228.84",
                    configuredPath: res.configuredPath || "",
                    resolvedPath: res.resolvedPath || "",
                    contentType: res.contentType || "",
                    parsedFormat: res.parsedFormat || "none",
                    httpStatus: res.httpStatus ?? null,
                    latencyMs: res.latencyMs ?? null,
                    readings: Array.isArray(res.readings) ? res.readings : [],
                    history: Array.isArray(res.history) ? res.history : [],
                    rawPreview: res.rawPreview || "",
                    lastUpdatedAtMs: res.lastUpdatedAtMs ?? null,
                    lastError: res.lastError || null
                });
                if (!editingRef.current && res.targetHost) {
                    setIpDraft(res.targetHost);
                    setPathDraft(res.configuredPath || "");
                }
            }
        } finally {
            if (manual) setRefreshing(false);
        }
    }, []);

    useEffect(() => {
        fetchStatus(false);
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") {
                fetchStatus(false);
            }
        }, 3000);
        const onUpdate = () => fetchStatus(false);
        window.addEventListener(DEVICE_CONFIG_EVENT, onUpdate);
        return () => {
            clearInterval(timer);
            window.removeEventListener(DEVICE_CONFIG_EVENT, onUpdate);
        };
    }, [fetchStatus]);

    const handleSave = async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
            const res = await updateLiveSensorConfig(ipDraft, pathDraft);
            if (res?.success) {
                setEditing(false);
                toast.success(`Sensor ESP target set to ${res.targetHost}${res.configuredPath || ""}`);
                window.dispatchEvent(new CustomEvent(DEVICE_CONFIG_EVENT));
            } else {
                toast.error(res?.message || "Invalid Sensor ESP IP or path");
            }
        } finally {
            setSaving(false);
        }
    };

    const handleExportCsv = () => {
        const hist = snap.history;
        if (!Array.isArray(hist) || hist.length === 0) {
            toast.warning("No live sensor history available to export yet.");
            return;
        }
        const keySet = new Set();
        hist.forEach((pt) => {
            Object.keys(pt.values || {}).forEach((k) => keySet.add(k));
        });
        const keys = Array.from(keySet);
        const header = ["timestamp", ...keys].map(escapeCsvCell).join(",");
        const rows = hist.map((pt) => {
            const ts = new Date(pt.timestampMs).toISOString();
            const vals = keys.map((k) => (pt.values && pt.values[k] !== undefined ? pt.values[k] : ""));
            return [ts, ...vals].map(escapeCsvCell).join(",");
        });
        const csv = [header, ...rows].join("\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `vsty-sensors-${Date.now()}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        toast.success(`Exported ${hist.length} live sensor samples.`);
    };

    const badgeColor = snap.online ? "#4ade80" : snap.stale ? "#fbbf24" : "#f87171";
    const badgeLabel = snap.online ? `LIVE (${snap.mode})` : snap.stale ? `STALE (${snap.mode})` : `OFFLINE (${snap.mode})`;

    return (
        <section style={{
            background: "linear-gradient(145deg, #10192d, #0a101d)",
            border: "1px solid rgba(34, 211, 238, 0.25)",
            borderRadius: "18px",
            padding: "16px",
            marginBottom: 0,
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            boxShadow: "0 4px 20px rgba(0, 0, 0, 0.35)"
        }}>
            {/* Header */}
            <div style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "10px",
                flexWrap: "wrap",
                borderBottom: "1px solid rgba(34, 211, 238, 0.14)",
                paddingBottom: "10px"
            }}>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <Activity size={17} style={{ color: "#22d3ee" }} />
                    <h3 style={{ margin: 0, fontSize: "15px", fontWeight: 700, color: "#f1f5f9" }}>
                        Live Sensor ESP Telemetry
                    </h3>
                    <span style={{
                        fontSize: "10.5px",
                        fontWeight: 700,
                        color: badgeColor,
                        background: `${badgeColor}1a`,
                        border: `1px solid ${badgeColor}66`,
                        borderRadius: "999px",
                        padding: "2px 8px"
                    }}>
                        {badgeLabel}
                    </span>
                    <code style={{ fontSize: "11px", color: "#38bdf8" }}>
                        {snap.targetUrl}{snap.resolvedPath || snap.configuredPath || ""}
                    </code>
                    {snap.latencyMs !== null && (
                        <span style={{ fontSize: "11px", color: "#94a3b8" }}>
                            {snap.latencyMs} ms
                        </span>
                    )}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    <span style={{ fontSize: "11px", color: "#64748b", marginRight: "4px" }}>
                        {formatAge(snap.lastUpdatedAtMs)}
                    </span>
                    <button type="button" onClick={() => setEditing((v) => !v)} style={actionChip}>
                        <Settings size={11} /> {editing ? "Cancel" : "Set IP"}
                    </button>
                    <button type="button" onClick={() => setShowRaw((v) => !v)} style={actionChip}>
                        <Code2 size={11} /> Raw
                    </button>
                    <button
                        type="button"
                        onClick={handleExportCsv}
                        style={{ ...actionChip, opacity: snap.history.length > 0 ? 1 : 0.55 }}
                    >
                        <Download size={11} /> CSV
                    </button>
                    <button type="button" onClick={() => fetchStatus(true)} style={actionChip} disabled={refreshing}>
                        <RefreshCw size={11} />
                    </button>
                </div>
            </div>

            {editing && (
                <form onSubmit={handleSave} style={{
                    display: "flex",
                    gap: "8px",
                    alignItems: "center",
                    flexWrap: "wrap",
                    background: "#050a14",
                    padding: "10px",
                    borderRadius: "10px",
                    border: "1px solid rgba(56, 189, 248, 0.28)"
                }}>
                    <input
                        type="text"
                        value={ipDraft}
                        onChange={(e) => setIpDraft(e.target.value)}
                        placeholder="10.89.228.84"
                        style={inputStyle}
                    />
                    <input
                        type="text"
                        value={pathDraft}
                        onChange={(e) => setPathDraft(e.target.value)}
                        placeholder="Optional path (e.g. /data or /)"
                        style={{ ...inputStyle, maxWidth: "210px" }}
                    />
                    <button type="submit" disabled={saving} style={{
                        padding: "6px 12px",
                        borderRadius: "7px",
                        border: "1px solid #38bdf8",
                        background: "#0284c7",
                        color: "#fff",
                        fontSize: "11.5px",
                        fontWeight: 700,
                        cursor: "pointer"
                    }}>
                        {saving ? "Saving..." : "Save Target"}
                    </button>
                </form>
            )}

            {/* Honest readings grid OR empty/offline state */}
            {snap.readings.length === 0 ? (
                <div style={{
                    background: "#070d19",
                    border: "1px dashed rgba(148, 163, 184, 0.25)",
                    borderRadius: "12px",
                    padding: "16px",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "12px",
                    color: "#94a3b8",
                    fontSize: "12.5px"
                }}>
                    <WifiOff size={18} style={{ color: "#fbbf24", flexShrink: 0, marginTop: "2px" }} />
                    <div>
                        <strong style={{ color: "#e2e8f0", display: "block", marginBottom: "4px" }}>
                            {snap.online
                                ? "Sensor ESP responded, but no numeric readings were parsed yet."
                                : `No live readings from ${snap.targetHost} (values are never fabricated).`}
                        </strong>
                        <div>
                            {snap.lastError
                                ? `Last status: ${snap.lastError}`
                                : snap.mode === "RELAY"
                                    ? `Run .\\start_gateway.ps1 -SensorIP ${snap.targetHost} on your laptop to relay live readings to Render.`
                                    : `Ensure the Sensor ESP is on the same Wi-Fi LAN as your laptop and click Raw to inspect the response.`}
                        </div>
                    </div>
                </div>
            ) : (
                <div style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
                    gap: "10px"
                }}>
                    {snap.readings.map((item) => {
                        const isCrit = item.status === "CRITICAL";
                        const isWarn = item.status === "WARN";
                        const statusColor = !snap.online
                            ? "#94a3b8"
                            : isCrit
                                ? "#f87171"
                                : isWarn
                                    ? "#fbbf24"
                                    : "#22d3ee";
                        const sparkValues = snap.history
                            .map((pt) => pt.values?.[item.key])
                            .filter((v) => typeof v === "number" && Number.isFinite(v))
                            .slice(-40);

                        return (
                            <div
                                key={item.key}
                                style={{
                                    background: "#070d19",
                                    border: `1px solid ${statusColor}44`,
                                    borderRadius: "12px",
                                    padding: "11px 12px",
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: "6px"
                                }}
                            >
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#cbd5e1" }}>
                                        {item.label}
                                    </span>
                                    <span style={{
                                        fontSize: "9.5px",
                                        fontWeight: 700,
                                        color: statusColor,
                                        border: `1px solid ${statusColor}66`,
                                        borderRadius: "999px",
                                        padding: "1px 6px"
                                    }}>
                                        {snap.online ? item.status : "STALE"}
                                    </span>
                                </div>

                                <div style={{ display: "flex", alignItems: "baseline", gap: "4px", fontVariantNumeric: "tabular-nums" }}>
                                    <span style={{ fontSize: "24px", fontWeight: 800, color: "#f8fafc" }}>
                                        {item.value}
                                    </span>
                                    {item.unit && (
                                        <span style={{ fontSize: "12px", color: "#94a3b8", fontWeight: 600 }}>
                                            {item.unit}
                                        </span>
                                    )}
                                </div>

                                <Sparkline values={sparkValues} color={statusColor} />

                                {item.warnReason && (
                                    <div style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "10px", color: statusColor }}>
                                        <AlertTriangle size={11} />
                                        <span>{item.warnReason}</span>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            {showRaw && (
                <div style={{
                    background: "#040812",
                    border: "1px solid rgba(56, 189, 248, 0.25)",
                    borderRadius: "10px",
                    padding: "10px 12px",
                    fontSize: "11px",
                    color: "#cbd5e1",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px"
                }}>
                    <div style={{ display: "flex", gap: "14px", flexWrap: "wrap", color: "#94a3b8" }}>
                        <span>HTTP: <b style={{ color: "#e2e8f0" }}>{snap.httpStatus ?? "—"}</b></span>
                        <span>Format: <b style={{ color: "#e2e8f0" }}>{snap.parsedFormat}</b></span>
                        <span>Content-Type: <b style={{ color: "#e2e8f0" }}>{snap.contentType || "—"}</b></span>
                        <span>Samples Buffered: <b style={{ color: "#e2e8f0" }}>{snap.history.length}</b></span>
                    </div>
                    <pre style={{
                        margin: 0,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        maxHeight: "150px",
                        overflowY: "auto",
                        color: "#67e8f9",
                        fontFamily: "monospace",
                        fontSize: "11px"
                    }}>
                        {snap.rawPreview || (snap.lastError || "(No payload captured yet)")}
                    </pre>
                </div>
            )}
        </section>
    );
}

const actionChip = {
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

const inputStyle = {
    flex: 1,
    minWidth: "150px",
    background: "#0b1222",
    border: "1px solid rgba(56, 189, 248, 0.4)",
    borderRadius: "6px",
    color: "#e2e8f0",
    padding: "5px 8px",
    fontSize: "12px",
    fontFamily: "monospace"
};
