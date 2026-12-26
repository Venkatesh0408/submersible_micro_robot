import { useState, useRef, useEffect, useCallback } from "react";
import TopNav from "../components/TopNav";
import { useNavigate } from "react-router-dom";
import { useMission } from "../context/MissionContext";
import { useAuth } from "../context/AuthContext";
import { analyzeImage, authFetch, getAuthToken, isGuestToken } from "../services/api";
import { generateBatchInspectionReport, generateInspectionReport } from "../utils/pdfGenerator";
import { toast } from "../components/Toast";
import Header from "../components/Header";
import DetectionPanel from "../components/DetectionPanel";
import MissionReportColumn from "../components/MissionReportColumn";
import "../styles/ImageAnalysis.css";

const MAX_STORED_IMAGE_DIM = 900;
const STORED_JPEG_QUALITY = 0.74;

function compressImageDataUrl(src, maxDim = MAX_STORED_IMAGE_DIM, quality = STORED_JPEG_QUALITY) {
  return new Promise((resolve) => {
    if (!src || typeof src !== "string") return resolve(src);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (!width || !height) return resolve(src);
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      } catch {
        resolve(src);
      }
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

function getConditionBadgeColor(condition) {
  switch (String(condition || "").toUpperCase()) {
    case "GOOD":
      return "#22c55e";
    case "OBSERVATION":
      return "#38bdf8";
    case "CRITICAL":
      return "#ef4444";
    case "NEEDS ATTENTION":
      return "#f59e0b";
    case "UNANALYZED":
    case "ERROR":
      return "#94a3b8";
    default:
      return "#64748b";
  }
}

export default function ImageAnalysis() {
  const navigate = useNavigate();
  const { missionName, inspectionArea } = useMission();
  const { guest, backendUser, session } = useAuth();
  const fileInputRef = useRef(null);
  const autoTimerRef = useRef(null);
  const inFlightRef = useRef(false);
  const autoActiveRef = useRef(false);

  const [imageSource, setImageSource] = useState("");
  const [imageOrigin, setImageOrigin] = useState("");
  const [imageTimestamp, setImageTimestamp] = useState(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisData, setAnalysisData] = useState(null);
  const [analysisError, setAnalysisError] = useState("");
  const [authErrorNotice, setAuthErrorNotice] = useState("");

  // Persisted history (from backend DB) + session captures (including frames if AI fails)
  const [history, setHistory] = useState([]);
  const [sessionFrames, setSessionFrames] = useState([]);

  // Live video auto-capture & analyze state
  const [autoCaptureOn, setAutoCaptureOn] = useState(false);
  const [intervalSec, setIntervalSec] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("vsty:ia:intervalSec"));
      return [5, 10, 30].includes(saved) ? saved : 10;
    } catch {
      return 10;
    }
  });
  const [exportingPdf, setExportingPdf] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem("vsty:ia:intervalSec", String(intervalSec));
    } catch {}
  }, [intervalSec]);

  const token = getAuthToken();
  const isGuestSession = (guest || isGuestToken(token)) && !backendUser && !session;

  const stats = analysisData || {
    analyzed: false,
    objects: 0,
    accuracy: 0,
    condition: "WAITING",
    summary: "",
    sceneType: "",
    detections: []
  };

  const fetchHistory = useCallback(async () => {
    try {
      const res = await authFetch("/api/analysis-history");
      if (!res.ok) return;
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) return;
      const text = await res.text();
      if (!text || text.trim().startsWith("<")) return;
      const data = JSON.parse(text);
      if (Array.isArray(data)) {
        setHistory(data);
      }
    } catch (e) {
      console.error("ImageAnalysis fetch history error:", e);
    }
  }, []);

  useEffect(() => {
    fetchHistory();
  }, [fetchHistory]);

  const stopAutoCapture = useCallback((reason) => {
    autoActiveRef.current = false;
    setAutoCaptureOn(false);
    if (autoTimerRef.current) {
      clearInterval(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    if (reason) {
      toast.warning(reason, { title: "Auto-Capture Stopped" });
    }
  }, []);

  useEffect(() => {
    return () => {
      autoActiveRef.current = false;
      if (autoTimerRef.current) {
        clearInterval(autoTimerRef.current);
        autoTimerRef.current = null;
      }
    };
  }, []);

  const ensureUploadableImage = useCallback(async (imgSrc) => {
    if (!imgSrc) return "";
    if (imgSrc.includes("base64,")) {
      return await compressImageDataUrl(imgSrc);
    }
    try {
      const imgRes = await fetch(imgSrc);
      if (!imgRes.ok) return imgSrc;
      const blob = await imgRes.blob();
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : imgSrc);
        reader.onerror = () => resolve(imgSrc);
        reader.readAsDataURL(blob);
      });
      return await compressImageDataUrl(dataUrl);
    } catch {
      return imgSrc;
    }
  }, []);

  const runAnalysisWithImage = useCallback(
    async (imgSrc, options = {}) => {
      const sourceLabel = options.source || "Uploaded";
      const silentErrors = Boolean(options.silent);

      if (!imgSrc) {
        if (!silentErrors) toast.warning("Capture a live frame or upload an image first.");
        return { ok: false, stopAuto: false };
      }
      if (isGuestSession) {
        const msg = "Guest mode cannot run AI image analysis. Sign in with an Operator account first.";
        setAuthErrorNotice(msg);
        if (!silentErrors) toast.warning(msg, { title: "Operator Login Required" });
        return { ok: false, stopAuto: true };
      }

      setAuthErrorNotice("");
      setAnalysisError("");
      setIsAnalyzing(true);
      const localId = `cap-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const capturedAt = new Date().toISOString();

      try {
        const preparedImage = await ensureUploadableImage(imgSrc);
        setImageSource(preparedImage);
        setImageOrigin(sourceLabel);
        setImageTimestamp(capturedAt);

        const res = await analyzeImage({
          image: preparedImage,
          missionName: missionName || "MANUAL",
          inspectionArea: inspectionArea || "Live Inspection",
          source: sourceLabel
        });

        if (!res.ok) {
          const serverMsg = res.message || `AI analysis failed (HTTP ${res.status}).`;
          if (res.status === 401 || res.status === 403) {
            const msg = `${serverMsg} Please sign in again with an Operator account.`;
            setAuthErrorNotice(msg);
            setAnalysisError(msg);
            return { ok: false, stopAuto: true };
          }
          setAnalysisData(null);
          setAnalysisError(serverMsg);
          // Still keep the captured live frame in session gallery as unanalyzed so no frame is lost
          setSessionFrames((prev) => [
            {
              id: localId,
              image: preparedImage,
              source: sourceLabel,
              timestamp: capturedAt,
              missionName: missionName || "MANUAL",
              inspectionArea: inspectionArea || "Live Inspection",
              overallCondition: "UNANALYZED",
              analysisError: serverMsg,
              detections: []
            },
            ...prev
          ].slice(0, 60));

          const isMissingKey = res.status === 503 && res.data?.code === "AI_NOT_CONFIGURED";
          if (!silentErrors || isMissingKey) {
            toast.error(serverMsg, { title: isMissingKey ? "GEMINI_API_KEY Missing" : `HTTP ${res.status}` });
          }
          return { ok: false, stopAuto: isMissingKey };
        }

        if (!res.contentType.includes("application/json") || res.isHtml) {
          const msg = "Server returned an unexpected non-JSON response.";
          setAnalysisError(msg);
          if (!silentErrors) toast.error(msg);
          return { ok: false, stopAuto: false };
        }

        const payload = res.data || {};
        if (payload.success && payload.data) {
          const d = payload.data;
          setAnalysisData({
            analyzed: true,
            objects: d.detections?.length || 0,
            accuracy: d.accuracy ?? 0,
            condition: d.overallCondition || "OBSERVATION",
            summary: d.summary || "",
            sceneType: d.sceneType || "",
            detections: Array.isArray(d.detections) ? d.detections : []
          });
          setAnalysisError("");
          const savedItem = payload.historyItem || {
            id: localId,
            image: preparedImage,
            source: sourceLabel,
            timestamp: capturedAt,
            missionName: missionName || "MANUAL",
            inspectionArea: inspectionArea || "Live Inspection",
            ...d
          };
          setSessionFrames((prev) => [savedItem, ...prev.filter((it) => it.id !== savedItem.id)].slice(0, 60));
          fetchHistory();
          return { ok: true, stopAuto: false };
        } else {
          const msg = payload.message || "AI analysis failed.";
          setAnalysisError(msg);
          if (!silentErrors) toast.error(msg);
          return { ok: false, stopAuto: false };
        }
      } catch (e) {
        console.error("Analysis error", e);
        const msg = "Failed to reach AI analysis server.";
        setAnalysisError(msg);
        if (!silentErrors) toast.error(msg);
        return { ok: false, stopAuto: false };
      } finally {
        setIsAnalyzing(false);
      }
    },
    [ensureUploadableImage, fetchHistory, inspectionArea, isGuestSession, missionName]
  );

  const captureAndAnalyzeLive = useCallback(
    async ({ silent = false } = {}) => {
      if (inFlightRef.current) return { ok: false, skipped: true };
      inFlightRef.current = true;
      try {
        const res = await authFetch("/capture", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ strict: true })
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

        if (!res.ok || !data?.success || !data?.image) {
          const msg =
            data?.message ||
            `No live camera frame available (HTTP ${res.status}). Connect ESP32-CAM/phone webcam or start the gateway first.`;
          if (!silent) toast.warning(msg, { title: "Live Camera Offline" });
          if (res.status === 401 || res.status === 403) {
            setAuthErrorNotice(msg);
            return { ok: false, stopAuto: true, reason: msg };
          }
          return { ok: false, stopAuto: false, reason: msg };
        }

        setImageSource(data.image);
        setImageOrigin("Live Video Capture");
        setImageTimestamp(new Date().toISOString());
        setAnalysisData(null);
        return await runAnalysisWithImage(data.image, {
          source: "Live Video Capture",
          silent
        });
      } catch (e) {
        console.error("Live capture error", e);
        if (!silent) toast.error("Failed to capture live video frame.");
        return { ok: false, stopAuto: false };
      } finally {
        inFlightRef.current = false;
      }
    },
    [runAnalysisWithImage]
  );

  const toggleAutoCapture = useCallback(() => {
    if (autoCaptureOn) {
      stopAutoCapture();
      return;
    }
    if (isGuestSession) {
      toast.warning("Sign in with an Operator account to run live video auto-analysis.");
      return;
    }
    autoActiveRef.current = true;
    setAutoCaptureOn(true);
    toast.success(`Live video auto-capture started (every ${intervalSec}s).`);

    // Run immediately once, then on interval without overlapping
    captureAndAnalyzeLive({ silent: false }).then((res) => {
      if (res?.stopAuto) stopAutoCapture(res.reason || "Stopped due to auth or missing API key.");
    });

    autoTimerRef.current = setInterval(async () => {
      if (!autoActiveRef.current || inFlightRef.current) return;
      const res = await captureAndAnalyzeLive({ silent: true });
      if (res?.stopAuto) {
        stopAutoCapture(res.reason || "Stopped due to auth or missing GEMINI_API_KEY.");
      }
    }, intervalSec * 1000);
  }, [autoCaptureOn, captureAndAnalyzeLive, intervalSec, isGuestSession, stopAutoCapture]);

  const handleUploadClick = () => {
    if (fileInputRef.current) fileInputRef.current.click();
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      const raw = event.target?.result;
      if (typeof raw !== "string") return;
      const compressed = await compressImageDataUrl(raw);
      setImageSource(compressed);
      setImageOrigin("Uploaded");
      setImageTimestamp(new Date().toISOString());
      setAnalysisData(null);
      setAnalysisError("");
      await runAnalysisWithImage(compressed, { source: "Uploaded" });
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const runAnalysis = () => runAnalysisWithImage(imageSource, { source: imageOrigin || "Uploaded" });

  const loadItem = (item) => {
    setImageSource(item.image || "");
    setImageOrigin(item.source || "Saved History");
    setImageTimestamp(item.timestamp || null);
    if (item.analysisError) {
      setAnalysisData(null);
      setAnalysisError(item.analysisError);
    } else {
      setAnalysisError("");
      setAnalysisData({
        analyzed: true,
        objects: item.detections?.length || 0,
        accuracy: item.accuracy ?? 0,
        condition: item.overallCondition || "OBSERVATION",
        summary: item.summary || "",
        sceneType: item.sceneType || "",
        detections: Array.isArray(item.detections) ? item.detections : []
      });
    }
  };

  // Merge session frames + backend history without duplicates (newest first)
  const allItemsMap = new Map();
  sessionFrames.forEach((it) => allItemsMap.set(it.id, it));
  history.forEach((it) => {
    if (!allItemsMap.has(it.id)) allItemsMap.set(it.id, it);
  });
  const storedItems = Array.from(allItemsMap.values()).sort(
    (a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime()
  );

  const handleExportBatchPdf = async () => {
    if (storedItems.length === 0) {
      toast.warning("No captured or analyzed images available to export yet.");
      return;
    }
    setExportingPdf(true);
    try {
      await generateBatchInspectionReport(storedItems, {
        missionName: missionName || "MANUAL",
        inspectionArea: inspectionArea || "Live Inspection"
      });
      toast.success(`Exported PDF report covering ${storedItems.length} image(s).`);
    } catch (e) {
      console.error("Batch PDF export failed:", e);
      toast.error("Failed to generate batch PDF report.");
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportSinglePdf = async () => {
    if (!imageSource || !analysisData?.analyzed) {
      toast.warning("Analyze an image first to download its single-frame report.");
      return;
    }
    try {
      await generateInspectionReport({
        id: Date.now().toString(),
        image: imageSource,
        source: imageOrigin || "Captured Image",
        missionName: missionName || "MANUAL",
        inspectionArea: inspectionArea || "Live Inspection",
        timestamp: imageTimestamp || new Date().toISOString(),
        summary: analysisData.summary,
        sceneType: analysisData.sceneType,
        overallCondition: analysisData.condition,
        accuracy: analysisData.accuracy,
        detections: analysisData.detections
      });
    } catch (e) {
      console.error("Single PDF export failed:", e);
      toast.error("Failed to generate PDF report.");
    }
  };

  const liveCapturedCount = storedItems.filter((it) => String(it.source || "").toLowerCase().includes("live")).length;
  const analyzedCount = storedItems.filter((it) => !it.analysisError && it.overallCondition && it.overallCondition !== "UNANALYZED").length;

  return (
    <div className="analysis-page">
      <TopNav />
      <Header />
      <div className="page-toolbar" style={{ margin: "20px" }}>
        <button className="back-btn" onClick={() => navigate("/dashboard")}>
          ← Back to Dashboard
        </button>
      </div>

      <div className="analysis-header">
        <h1>🤖 AI Image Inspection & Live Frame Analyzer</h1>
        <p>
          Captures and stores live video frames, analyzes only what is actually visible (not limited to cracks or algae), and exports full multi-image PDF reports.
        </p>

        {(isGuestSession || authErrorNotice) && (
          <div
            style={{
              marginTop: "14px",
              padding: "12px 16px",
              borderRadius: "12px",
              background: "rgba(255, 183, 3, 0.12)",
              border: "1px solid rgba(255, 183, 3, 0.45)",
              color: "#ffe082",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              flexWrap: "wrap"
            }}
          >
            <span>
              {authErrorNotice || "Guest Mode active: Sign in with an Operator account to run AI analysis and save inspection reports."}
            </span>
            <button
              type="button"
              onClick={() => navigate("/login")}
              style={{
                background: "linear-gradient(135deg, #22d3ee, #0a6b78)",
                color: "#fff",
                border: "none",
                borderRadius: "8px",
                padding: "8px 14px",
                fontWeight: 700,
                cursor: "pointer"
              }}
            >
              Sign In as Operator →
            </button>
          </div>
        )}

        <div style={{ display: "flex", gap: "12px", marginTop: "20px", flexWrap: "wrap", alignItems: "center" }}>
          <button
            className="start-mission"
            style={{ width: "auto", padding: "10px 18px", margin: 0, background: "linear-gradient(135deg, #06b6d4, #0e7490)" }}
            onClick={() => captureAndAnalyzeLive({ silent: false })}
            disabled={isAnalyzing}
          >
            📸 Capture & Analyze Live Frame
          </button>

          <button
            className="start-mission"
            style={{
              width: "auto",
              padding: "10px 18px",
              margin: 0,
              background: autoCaptureOn
                ? "linear-gradient(135deg, #dc2626, #991b1b)"
                : "linear-gradient(135deg, #16a34a, #15803d)"
            }}
            onClick={toggleAutoCapture}
          >
            {autoCaptureOn ? "⏹ Stop Auto-Scan" : "▶ Auto-Capture Live Video"}
          </button>

          <select
            aria-label="Auto-capture interval"
            value={intervalSec}
            onChange={(e) => setIntervalSec(Number(e.target.value))}
            disabled={autoCaptureOn}
            style={{
              background: "#0f172a",
              color: "#e2e8f0",
              border: "1px solid rgba(34, 211, 238, 0.4)",
              borderRadius: "10px",
              padding: "10px 12px",
              fontSize: "13px",
              fontWeight: 600
            }}
          >
            <option value={5}>Every 5s</option>
            <option value={10}>Every 10s</option>
            <option value={30}>Every 30s</option>
          </select>

          <button
            className="start-mission"
            style={{ width: "auto", padding: "10px 18px", margin: 0, background: "linear-gradient(135deg, #22d3ee, #0a6b78)" }}
            onClick={handleUploadClick}
          >
            📤 Upload Image
          </button>

          <button
            className="start-mission"
            style={{ width: "auto", padding: "10px 18px", margin: 0, background: "linear-gradient(135deg, #0284c7, #0369a1)" }}
            onClick={handleExportBatchPdf}
            disabled={exportingPdf || storedItems.length === 0}
          >
            {exportingPdf ? "⏳ Building PDF..." : `📄 Full Report PDF (${storedItems.length})`}
          </button>

          <button
            className="start-mission"
            style={{ width: "auto", padding: "10px 18px", margin: 0, background: "linear-gradient(135deg, #334155, #1e293b)" }}
            onClick={() => navigate("/history")}
          >
            🕒 View History
          </button>

          <input
            type="file"
            ref={fileInputRef}
            style={{ display: "none" }}
            accept="image/*"
            onChange={handleFileChange}
          />
        </div>

        <div style={{ marginTop: "12px", display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "12.5px", color: "#94a3b8" }}>
          <span>
            Status:{" "}
            <strong style={{ color: autoCaptureOn ? "#4ade80" : "#cbd5e1" }}>
              {autoCaptureOn ? `Auto-Scanning every ${intervalSec}s` : "Manual"}
            </strong>
          </span>
          <span>
            Stored Frames: <strong style={{ color: "#22d3ee" }}>{storedItems.length}</strong>
          </span>
          <span>
            Live Video Captures: <strong style={{ color: "#38bdf8" }}>{liveCapturedCount}</strong>
          </span>
          <span>
            Analyzed: <strong style={{ color: "#4ade80" }}>{analyzedCount}</strong>
          </span>
        </div>
      </div>

      {/* ================= IMAGE + AI ================= */}
      <div className="analysis-grid">
        <div className="analysis-left">
          <div className="inspection-card">
            <div className="inspection-header" style={{ flexWrap: "wrap", gap: "10px" }}>
              <h2>🖼 Current Frame</h2>
              <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                {analysisData?.analyzed && (
                  <button
                    className="start-mission"
                    style={{ width: "auto", margin: 0, padding: "8px 14px", background: "linear-gradient(135deg, #0ea5e9, #0284c7)" }}
                    onClick={handleExportSinglePdf}
                  >
                    📄 Frame PDF
                  </button>
                )}
                <button
                  className="start-mission"
                  style={{
                    width: "auto",
                    margin: 0,
                    padding: "8px 16px",
                    background: isAnalyzing || !imageSource ? "#475569" : "linear-gradient(135deg, #f1a208, #facc15)"
                  }}
                  onClick={runAnalysis}
                  disabled={isAnalyzing || !imageSource}
                >
                  {isAnalyzing ? "⏳ ANALYZING..." : "✨ RE-ANALYZE"}
                </button>
              </div>
            </div>

            <div className="inspection-image" style={{ position: "relative", overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center" }}>
              {imageSource ? (
                <img
                  src={imageSource}
                  alt="Inspection Frame"
                  style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: "12px", background: "#050911" }}
                />
              ) : (
                <div style={{ textAlign: "center", padding: "30px", color: "#94a3b8" }}>
                  <div style={{ fontSize: "40px", marginBottom: "10px" }}>📷</div>
                  <p style={{ margin: 0, fontSize: "15px", color: "#cbd5e1", fontWeight: 600 }}>No image loaded yet</p>
                  <p style={{ margin: "6px 0 0 0", fontSize: "13px" }}>
                    Click <strong>Capture & Analyze Live Frame</strong>, start <strong>Auto-Capture Live Video</strong>, or upload an image.
                  </p>
                </div>
              )}
              {isAnalyzing && (
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    background: "rgba(0,0,0,0.7)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexDirection: "column",
                    color: "#22d3ee",
                    borderRadius: "12px"
                  }}
                >
                  <div
                    className="spinner"
                    style={{
                      width: "48px",
                      height: "48px",
                      border: "4px solid #22d3ee",
                      borderTop: "4px solid transparent",
                      borderRadius: "50%",
                      animation: "spin 1s linear infinite"
                    }}
                  />
                  <style>{"@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }"}</style>
                  <h3 style={{ marginTop: "14px" }}>Analyzing image content...</h3>
                </div>
              )}
            </div>

            <div className="image-details">
              <div className="detail-box">
                <span>Mission ID</span>
                <strong>{missionName || "MANUAL"}</strong>
              </div>
              <div className="detail-box">
                <span>Source</span>
                <strong>{imageOrigin || "—"}</strong>
              </div>
              <div className="detail-box">
                <span>AI Status</span>
                <strong>
                  {analysisError ? "FAILED" : analysisData?.analyzed ? "ANALYZED" : imageSource ? "PENDING" : "IDLE"}
                </strong>
              </div>
              <div className="detail-box">
                <span>Captured Time</span>
                <strong>{imageTimestamp ? new Date(imageTimestamp).toLocaleTimeString() : "—"}</strong>
              </div>
            </div>
          </div>
        </div>

        <div className="analysis-right">
          <DetectionPanel data={stats} errorMessage={analysisError} />
        </div>
      </div>

      {/* ================= STORED LIVE CAPTURES & GALLERY ================= */}
      <div className="report-section" style={{ marginTop: "28px" }}>
        <div className="report-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap", marginBottom: "14px" }}>
            <h2 style={{ margin: 0 }}>🗂 Stored Frames & Analysis Log ({storedItems.length})</h2>
            <button
              className="start-mission"
              style={{ width: "auto", margin: 0, padding: "8px 14px", background: "linear-gradient(135deg, #0284c7, #0369a1)" }}
              onClick={handleExportBatchPdf}
              disabled={exportingPdf || storedItems.length === 0}
            >
              {exportingPdf ? "Building PDF..." : "Export All Frames to PDF"}
            </button>
          </div>
          {storedItems.length === 0 ? (
            <p style={{ color: "#94a3b8", margin: 0 }}>
              No captured frames stored yet. Captured live video frames and uploaded images will appear here and persist in your history.
            </p>
          ) : (
            <div
              className="history-scroll"
              style={{
                display: "grid",
                gridAutoFlow: "column",
                gridAutoColumns: "230px",
                gap: "14px",
                overflowX: "auto",
                paddingBottom: "10px"
              }}
            >
              {storedItems.map((item) => {
                const badgeColor = getConditionBadgeColor(item.overallCondition);
                const detCount = Array.isArray(item.detections) ? item.detections.length : 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => loadItem(item)}
                    style={{
                      textAlign: "left",
                      background: "rgba(15, 23, 42, 0.9)",
                      border: "1px solid rgba(34, 211, 238, 0.25)",
                      borderRadius: "12px",
                      padding: "8px",
                      cursor: "pointer",
                      color: "#e2e8f0",
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px"
                    }}
                  >
                    <div style={{ position: "relative", height: "120px", borderRadius: "8px", overflow: "hidden", background: "#050911" }}>
                      {item.image && (
                        <img
                          src={item.image}
                          alt={item.sceneType || "Captured frame"}
                          style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                      )}
                      <span
                        style={{
                          position: "absolute",
                          top: "6px",
                          left: "6px",
                          fontSize: "9.5px",
                          fontWeight: 700,
                          padding: "2px 6px",
                          borderRadius: "6px",
                          background: "rgba(2, 6, 23, 0.85)",
                          color: "#38bdf8"
                        }}
                      >
                        {String(item.source || "SAVED").toLowerCase().includes("live") ? "LIVE" : "UPLOAD"}
                      </span>
                      <span
                        style={{
                          position: "absolute",
                          bottom: "6px",
                          right: "6px",
                          fontSize: "9.5px",
                          fontWeight: 700,
                          padding: "2px 6px",
                          borderRadius: "6px",
                          background: "rgba(2, 6, 23, 0.85)",
                          color: badgeColor
                        }}
                      >
                        {item.overallCondition || "UNANALYZED"}
                      </span>
                    </div>
                    <div style={{ fontSize: "11px", color: "#94a3b8" }}>
                      {new Date(item.timestamp || Date.now()).toLocaleString()} · {detCount} item{detCount === 1 ? "" : "s"}
                    </div>
                    <div
                      style={{
                        fontSize: "12px",
                        color: "#e2e8f0",
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                        lineHeight: 1.35
                      }}
                    >
                      {item.summary || item.analysisError || item.sceneType || "Click to inspect"}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* ================= DETAILED NOTES REPORT ================= */}
      {analysisData?.analyzed && (analysisData.summary || analysisData.detections.length > 0) && (
        <div className="report-section" style={{ marginTop: "28px" }}>
          <div className="report-card">
            <h2>📋 AI Visual Analysis & Notes (English & Kannada)</h2>
            {analysisData.summary && (
              <p style={{ color: "#e2e8f0", marginTop: "8px", marginBottom: "18px", lineHeight: 1.55 }}>
                <strong>Scene Summary:</strong> {analysisData.summary}
              </p>
            )}
            {analysisData.detections.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                {analysisData.detections.map((det, idx) => (
                  <div
                    key={idx}
                    style={{
                      background: "rgba(34, 52, 77, 0.7)",
                      backdropFilter: "blur(5px)",
                      padding: "18px",
                      borderRadius: "12px",
                      borderLeft: `4px solid ${det.color || "#38bdf8"}`
                    }}
                  >
                    <h3 style={{ color: det.color || "#38bdf8", marginBottom: "6px" }}>
                      {det.type} {det.category ? `[${det.category}]` : ""} — {det.severity || "INFO"} ({det.confidence ?? 0}%)
                    </h3>
                    {det.description && (
                      <p style={{ color: "#cbd5e1", marginTop: 0, marginBottom: "12px", fontSize: "14px" }}>
                        {det.description}
                      </p>
                    )}
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "16px" }}>
                      <div>
                        <h4 style={{ color: "#c7ddff", marginBottom: "6px" }}>🇬🇧 English Note / Action:</h4>
                        <p style={{ color: "white", lineHeight: "1.55", margin: 0 }}>{det.solutionEnglish || "No action required."}</p>
                      </div>
                      <div>
                        <h4 style={{ color: "#c7ddff", marginBottom: "6px" }}>🇮🇳 Kannada Note (ವಿವರ / ಪರಿಹಾರ):</h4>
                        <p style={{ color: "white", lineHeight: "1.55", fontSize: "1.05rem", margin: 0 }}>{det.solutionKannada || "—"}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p style={{ color: "#cbd5e1", margin: 0 }}>
                No defects or notable anomalies detected in this image.
              </p>
            )}
          </div>
        </div>
      )}

      {/* MISSION REPORT COLUMN */}
      <div style={{ marginTop: "30px" }}>
        <MissionReportColumn />
      </div>
    </div>
  );
}
