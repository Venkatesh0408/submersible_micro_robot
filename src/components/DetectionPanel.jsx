import "../styles/Detection.css";

function getConditionColor(condition) {
  switch (String(condition || "").toUpperCase()) {
    case "GOOD":
      return "#22c55e";
    case "OBSERVATION":
      return "#38bdf8";
    case "CRITICAL":
      return "#ef4444";
    case "NEEDS ATTENTION":
      return "#f59e0b";
    case "ERROR":
      return "#ef4444";
    default:
      return "#94a3b8";
  }
}

function getSeverityColor(severity, fallbackColor) {
  if (typeof fallbackColor === "string" && /^#[0-9a-fA-F]{3,8}$/.test(fallbackColor)) {
    return fallbackColor;
  }
  switch (String(severity || "").toUpperCase()) {
    case "CRITICAL":
    case "HIGH":
      return "#ef4444";
    case "MEDIUM":
      return "#f59e0b";
    case "LOW":
      return "#22c55e";
    default:
      return "#38bdf8";
  }
}

export default function DetectionPanel({ data, errorMessage = "" }) {
  const detections = Array.isArray(data?.detections) ? data.detections : [];
  const analyzed = Boolean(data?.analyzed);
  const condition = errorMessage ? "ERROR" : (data?.condition || "WAITING");
  const statusBadge = errorMessage
    ? "AI ERROR"
    : analyzed
      ? (detections.length > 0 ? "ANALYZED" : "NO DEFECTS")
      : "WAITING";
  const statusBg = errorMessage
    ? "#b91c1c"
    : analyzed
      ? "#15803d"
      : "#334155";

  return (
    <div className="detect-card">
      <div className="detect-header">
        <h2>🤖 AI Visual Analysis</h2>
        <span style={{ background: statusBg }}>{statusBadge}</span>
      </div>

      {/* Statistics */}
      <div className="detect-stats">
        <div className="stat-box">
          <h3>{analyzed ? detections.length : 0}</h3>
          <p>Items Found</p>
        </div>
        <div className="stat-box">
          <h3>{analyzed ? `${data?.accuracy ?? 0}%` : "—"}</h3>
          <p>Confidence</p>
        </div>
        <div className="stat-box">
          <h3
            style={{
              color: getConditionColor(condition),
              fontSize: "16px",
              lineHeight: 1.2
            }}
          >
            {condition}
          </h3>
          <p>Condition</p>
        </div>
      </div>

      {/* Honest Error State */}
      {errorMessage && (
        <div
          style={{
            marginBottom: "16px",
            padding: "14px",
            borderRadius: "12px",
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.45)",
            color: "#fecaca",
            fontSize: "13px",
            lineHeight: 1.5
          }}
        >
          <strong style={{ display: "block", color: "#f87171", marginBottom: "4px" }}>
            AI Analysis Unavailable (No fake result shown)
          </strong>
          {errorMessage}
        </div>
      )}

      {/* What AI Sees in This Image */}
      {analyzed && (data?.summary || data?.sceneType) && (
        <div
          style={{
            marginBottom: "16px",
            padding: "14px",
            borderRadius: "12px",
            background: "rgba(56, 189, 248, 0.08)",
            border: "1px solid rgba(56, 189, 248, 0.3)"
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "6px", flexWrap: "wrap" }}>
            <strong style={{ color: "#38bdf8", fontSize: "12px", letterSpacing: "0.4px" }}>
              WHAT AI SEES IN THIS IMAGE
            </strong>
            {data?.sceneType && (
              <span
                style={{
                  fontSize: "11px",
                  fontWeight: 700,
                  color: "#e0f2fe",
                  background: "rgba(14, 165, 233, 0.25)",
                  border: "1px solid rgba(56, 189, 248, 0.4)",
                  borderRadius: "999px",
                  padding: "2px 10px"
                }}
              >
                {data.sceneType}
              </span>
            )}
          </div>
          <p style={{ margin: 0, color: "#e2e8f0", fontSize: "13.5px", lineHeight: 1.5 }}>
            {data.summary}
          </p>
        </div>
      )}

      <div className="detect-scroll-list">
        {detections.length === 0 && !errorMessage && (
          <div style={{ textAlign: "center", padding: "32px 20px", color: "#c7ddff", fontSize: "14px", lineHeight: 1.5 }}>
            {analyzed
              ? "AI analyzed this image and found no defects or notable anomalies."
              : "Capture a live video frame or upload an image to analyze exactly what is visible."}
          </div>
        )}
        {detections.map((item, index) => {
          const badgeColor = getSeverityColor(item.severity, item.color);
          const conf = Number.isFinite(Number(item.confidence)) ? Math.max(0, Math.min(100, Number(item.confidence))) : 0;
          return (
            <div className="detect-item" key={index}>
              <div className="detect-top">
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <h3 style={{ margin: 0 }}>{item.type}</h3>
                  {item.category && (
                    <span
                      style={{
                        fontSize: "10px",
                        fontWeight: 700,
                        padding: "2px 8px",
                        borderRadius: "999px",
                        background: "rgba(148, 163, 184, 0.2)",
                        color: "#cbd5e1",
                        border: "1px solid rgba(148, 163, 184, 0.35)"
                      }}
                    >
                      {item.category}
                    </span>
                  )}
                </div>
                <div className="severity" style={{ background: badgeColor }}>
                  {item.severity || "INFO"}
                </div>
              </div>
              {item.description && (
                <p style={{ margin: "0 0 10px 0", color: "#cbd5e1", fontSize: "13px", lineHeight: 1.45 }}>
                  {item.description}
                </p>
              )}
              <div className="confidence-row">
                <span>Confidence</span>
                <span>{conf}%</span>
              </div>
              <div className="progress">
                <div
                  className="fill"
                  style={{
                    width: `${conf}%`,
                    background: badgeColor
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {detections.length > 0 && (
        <div className="summary-card">
          <h3>📊 Findings Summary</h3>
          {detections.map((item, idx) => {
            const badgeColor = getSeverityColor(item.severity, item.color);
            return (
              <div className="summary-row" key={idx}>
                <span>
                  {item.type}
                  {item.category ? ` (${item.category})` : ""}
                </span>
                <strong style={{ color: badgeColor }}>{item.severity || "INFO"}</strong>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
