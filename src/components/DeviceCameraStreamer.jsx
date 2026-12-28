import { useState, useRef, useEffect, useCallback } from "react";
import { authFetch, getAuthToken, isGuestToken } from "../services/api";
import { toast } from "./Toast";
import { Camera, Square, Play, RefreshCw, AlertTriangle } from "lucide-react";

export default function DeviceCameraStreamer({ onStreamStateChange, inlineMode = false, autoStart = false }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const inFlightRef = useRef(false);
  const streamingRef = useRef(false);

  const [isStreaming, setIsStreaming] = useState(false);
  const [facingMode, setFacingMode] = useState("environment");
  const [targetFps, setTargetFps] = useState(10);
  const [jpegQuality, setJpegQuality] = useState(0.72);
  const [sentFrames, setSentFrames] = useState(0);
  const [measuredFps, setMeasuredFps] = useState(0);
  const [lastKb, setLastKb] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");

  const statsTimesRef = useRef([]);

  const stopCamera = useCallback(() => {
    streamingRef.current = false;
    setIsStreaming(false);
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (onStreamStateChange) onStreamStateChange(false);
  }, [onStreamStateChange]);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  const sendFrameOnce = useCallback(async () => {
    if (!streamingRef.current || inFlightRef.current) return;
    const video = videoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;

    inFlightRef.current = true;
    try {
      let canvas = canvasRef.current;
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvasRef.current = canvas;
      }
      const maxW = 640;
      const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/jpeg", jpegQuality)
      );
      if (!blob || !streamingRef.current) return;

      const res = await authFetch("/api/camera/relay/frame", {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: blob,
        timeoutMs: 4000
      });

      if (res.status === 401 || res.status === 403) {
        setErrorMsg("Operator sign-in required or session expired. Sign in again.");
        stopCamera();
        return;
      }
      if (!res.ok && res.status !== 429) {
        setErrorMsg(`Server rejected frame (HTTP ${res.status}).`);
        return;
      }
      if (res.ok) {
        setErrorMsg("");
        setSentFrames((n) => n + 1);
        setLastKb(Math.round((blob.size / 1024) * 10) / 10);
        const now = Date.now();
        statsTimesRef.current.push(now);
        statsTimesRef.current = statsTimesRef.current.filter((t) => now - t <= 2000);
        if (statsTimesRef.current.length > 1) {
          const span = (statsTimesRef.current[statsTimesRef.current.length - 1] - statsTimesRef.current[0]) / 1000;
          if (span > 0) {
            setMeasuredFps(Math.round(((statsTimesRef.current.length - 1) / span) * 10) / 10);
          }
        }
      }
    } catch {
      // Keep running on transient mobile network hiccups
    } finally {
      inFlightRef.current = false;
    }
  }, [jpegQuality, stopCamera]);

  const startCamera = useCallback(
    async (modeOverride) => {
      const mode = modeOverride || facingMode;
      const token = getAuthToken();
      if (!token || isGuestToken(token)) {
        const msg = "Sign in with an Operator account first (Guest mode cannot push camera frames).";
        setErrorMsg(msg);
        toast.warning(msg);
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const msg =
          window.location.protocol !== "https:" && window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1"
            ? "Browser camera requires HTTPS (open your Render URL https://submersible-micro-robot.onrender.com/phone-cam on your phone, or http://localhost:3000 on this laptop)."
            : "Camera API is unavailable in this browser.";
        setErrorMsg(msg);
        return;
      }

      stopCamera();
      setErrorMsg("");
      setSentFrames(0);
      setMeasuredFps(0);

      try {
        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 640 },
            height: { ideal: 480 }
          },
          audio: false
        });
        streamRef.current = mediaStream;
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          await videoRef.current.play().catch(() => {});
        }
        streamingRef.current = true;
        setIsStreaming(true);
        if (onStreamStateChange) onStreamStateChange(true);
        window.dispatchEvent(new CustomEvent("vsty:device-config-updated"));

        const intervalMs = Math.max(70, Math.round(1000 / targetFps));
        timerRef.current = setInterval(sendFrameOnce, intervalMs);
        toast.success("Phone / Device camera streaming directly to dashboard!");
      } catch (err) {
        const msg = err?.message || "Camera permission denied or no camera found.";
        setErrorMsg(msg);
        toast.error(msg);
      }
    },
    [facingMode, onStreamStateChange, sendFrameOnce, stopCamera, targetFps]
  );

  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (autoStart && !autoStartedRef.current) {
      autoStartedRef.current = true;
      startCamera();
    }
  }, [autoStart, startCamera]);

  const switchLens = () => {
    const next = facingMode === "environment" ? "user" : "environment";
    setFacingMode(next);
    if (isStreaming) {
      startCamera(next);
    }
  };

  if (inlineMode) {
    return (
      <div style={{ position: "relative", width: "100%", height: "100%", background: "#020611", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <video
          ref={videoRef}
          playsInline
          muted
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: isStreaming ? "block" : "none"
          }}
        />
        {!isStreaming && (
          <div style={{ textAlign: "center", color: "#94a3b8", padding: "24px", maxWidth: "420px", zIndex: 15 }}>
            <Camera size={38} style={{ color: "#22d3ee", marginBottom: "8px" }} />
            <div style={{ color: "#e2e8f0", fontWeight: 700, fontSize: "14px" }}>
              {errorMsg ? "Camera Could Not Start" : "Web Camera Ready"}
            </div>
            <div style={{ fontSize: "12px", marginTop: "6px", color: errorMsg ? "#fca5a5" : "#94a3b8", lineHeight: 1.45 }}>
              {errorMsg || "Tap Start Camera Stream to show live video right here and send frames to AI Image Analysis."}
            </div>
            <button
              type="button"
              onClick={() => startCamera()}
              style={{
                marginTop: "12px",
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                background: "linear-gradient(135deg, #16a34a, #15803d)",
                color: "#fff",
                border: "none",
                borderRadius: "10px",
                padding: "9px 16px",
                fontWeight: 700,
                fontSize: "12.5px",
                cursor: "pointer"
              }}
            >
              <Play size={14} /> Start Camera Stream
            </button>
          </div>
        )}

        {/* Compact inline overlay controls bar */}
        <div
          style={{
            position: "absolute",
            top: "12px",
            right: "12px",
            display: "flex",
            gap: "6px",
            alignItems: "center",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            zIndex: 25
          }}
        >
          {isStreaming && (
            <span
              style={{
                background: "rgba(2, 6, 23, 0.85)",
                color: "#4ade80",
                border: "1px solid rgba(74, 222, 128, 0.45)",
                borderRadius: "999px",
                padding: "4px 10px",
                fontSize: "10.5px",
                fontWeight: 700
              }}
            >
              {measuredFps} FPS · {lastKb} KB
            </span>
          )}
          <button
            type="button"
            onClick={switchLens}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              background: "rgba(15, 23, 42, 0.88)",
              color: "#e2e8f0",
              border: "1px solid rgba(34, 211, 238, 0.45)",
              borderRadius: "8px",
              padding: "5px 9px",
              fontWeight: 600,
              fontSize: "11px",
              cursor: "pointer"
            }}
            title="Switch Back / Front Camera"
          >
            <RefreshCw size={12} /> {facingMode === "environment" ? "Back" : "Front"}
          </button>
          <select
            aria-label="Stream FPS"
            value={targetFps}
            disabled={isStreaming}
            onChange={(e) => setTargetFps(Number(e.target.value))}
            style={{
              background: "rgba(15, 23, 42, 0.88)",
              color: "#e2e8f0",
              border: "1px solid rgba(34, 211, 238, 0.35)",
              borderRadius: "8px",
              padding: "4px 6px",
              fontSize: "11px"
            }}
          >
            <option value={5}>5 FPS</option>
            <option value={10}>10 FPS</option>
            <option value={15}>15 FPS</option>
          </select>
          {isStreaming ? (
            <button
              type="button"
              onClick={stopCamera}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                background: "rgba(220, 38, 38, 0.9)",
                color: "#fff",
                border: "none",
                borderRadius: "8px",
                padding: "5px 10px",
                fontWeight: 700,
                fontSize: "11px",
                cursor: "pointer"
              }}
            >
              <Square size={12} /> Stop
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      {errorMsg && (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "8px",
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.45)",
            color: "#fecaca",
            borderRadius: "10px",
            padding: "10px 12px",
            fontSize: "12.5px",
            lineHeight: 1.45
          }}
        >
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: "2px", color: "#f87171" }} />
          <span>{errorMsg}</span>
        </div>
      )}

      <div
        style={{
          position: "relative",
          width: "100%",
          aspectRatio: "16 / 9",
          maxHeight: "340px",
          background: "#020611",
          borderRadius: "12px",
          overflow: "hidden",
          border: "1px solid rgba(34, 211, 238, 0.35)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center"
        }}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: isStreaming ? "block" : "none"
          }}
        />
        {!isStreaming && (
          <div style={{ textAlign: "center", color: "#94a3b8", padding: "20px" }}>
            <Camera size={36} style={{ color: "#22d3ee", marginBottom: "8px" }} />
            <div style={{ color: "#e2e8f0", fontWeight: 700, fontSize: "14px" }}>
              Browser Camera Ready (No App or Python Gateway Needed)
            </div>
            <div style={{ fontSize: "12px", marginTop: "4px" }}>
              Tap <strong>Start Camera Stream</strong> to send live video straight to Dashboard &amp; AI Image Analysis.
            </div>
          </div>
        )}
        {isStreaming && (
          <div
            style={{
              position: "absolute",
              top: "10px",
              left: "10px",
              background: "rgba(2, 6, 23, 0.8)",
              color: "#4ade80",
              border: "1px solid rgba(74, 222, 128, 0.45)",
              borderRadius: "999px",
              padding: "3px 10px",
              fontSize: "11px",
              fontWeight: 700
            }}
          >
            LIVE · {measuredFps} FPS · {lastKb} KB · {sentFrames} frames
          </div>
        )}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
        {!isStreaming ? (
          <button
            type="button"
            onClick={() => startCamera()}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              background: "linear-gradient(135deg, #16a34a, #15803d)",
              color: "#fff",
              border: "none",
              borderRadius: "10px",
              padding: "10px 16px",
              fontWeight: 700,
              fontSize: "13px",
              cursor: "pointer"
            }}
          >
            <Play size={15} /> Start Camera Stream
          </button>
        ) : (
          <button
            type="button"
            onClick={stopCamera}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              background: "linear-gradient(135deg, #dc2626, #991b1b)",
              color: "#fff",
              border: "none",
              borderRadius: "10px",
              padding: "10px 16px",
              fontWeight: 700,
              fontSize: "13px",
              cursor: "pointer"
            }}
          >
            <Square size={15} /> Stop Camera Stream
          </button>
        )}

        <button
          type="button"
          onClick={switchLens}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            background: "#0f172a",
            color: "#cbd5e1",
            border: "1px solid rgba(34, 211, 238, 0.35)",
            borderRadius: "10px",
            padding: "9px 12px",
            fontWeight: 600,
            fontSize: "12.5px",
            cursor: "pointer"
          }}
        >
          <RefreshCw size={14} />
          {facingMode === "environment" ? "Back Cam" : "Front Cam"}
        </button>

        <select
          aria-label="Stream FPS"
          value={targetFps}
          disabled={isStreaming}
          onChange={(e) => setTargetFps(Number(e.target.value))}
          style={{
            background: "#0f172a",
            color: "#e2e8f0",
            border: "1px solid rgba(34, 211, 238, 0.35)",
            borderRadius: "10px",
            padding: "9px 10px",
            fontSize: "12.5px",
            fontWeight: 600
          }}
        >
          <option value={5}>5 FPS (Low data)</option>
          <option value={10}>10 FPS (Balanced)</option>
          <option value={15}>15 FPS (Smooth)</option>
        </select>

        <select
          aria-label="JPEG quality"
          value={jpegQuality}
          disabled={isStreaming}
          onChange={(e) => setJpegQuality(Number(e.target.value))}
          style={{
            background: "#0f172a",
            color: "#e2e8f0",
            border: "1px solid rgba(34, 211, 238, 0.35)",
            borderRadius: "10px",
            padding: "9px 10px",
            fontSize: "12.5px",
            fontWeight: 600
          }}
        >
          <option value={0.55}>Fast Quality</option>
          <option value={0.72}>Standard Quality</option>
          <option value={0.85}>High Quality</option>
        </select>
      </div>
    </div>
  );
}
