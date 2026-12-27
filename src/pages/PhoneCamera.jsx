import { useNavigate } from "react-router-dom";
import TopNav from "../components/TopNav";
import Header from "../components/Header";
import DeviceCameraStreamer from "../components/DeviceCameraStreamer";

export default function PhoneCamera() {
  const navigate = useNavigate();

  return (
    <div style={{ padding: "20px", minHeight: "100vh", color: "#e2e8f0" }}>
      <TopNav />
      <Header />
      <div style={{ maxWidth: "820px", margin: "20px auto", display: "flex", flexDirection: "column", gap: "16px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => navigate("/dashboard")}
            style={{
              background: "linear-gradient(135deg, #2ee6f0, #0a6b78)",
              color: "#fff",
              border: "none",
              padding: "10px 18px",
              borderRadius: "10px",
              fontWeight: 700,
              cursor: "pointer"
            }}
          >
            ← Back to Dashboard
          </button>
          <button
            type="button"
            onClick={() => navigate("/image-analysis")}
            style={{
              background: "#0f172a",
              color: "#22d3ee",
              border: "1px solid rgba(34, 211, 238, 0.45)",
              padding: "10px 16px",
              borderRadius: "10px",
              fontWeight: 700,
              cursor: "pointer"
            }}
          >
            Open AI Image Analysis →
          </button>
        </div>

        <div
          style={{
            background: "rgba(14, 21, 36, 0.9)",
            border: "1px solid rgba(34, 211, 238, 0.35)",
            borderRadius: "18px",
            padding: "20px",
            boxShadow: "0 0 24px rgba(18, 211, 224, 0.16)"
          }}
        >
          <h1 style={{ margin: "0 0 6px 0", fontSize: "22px", color: "#ffffff" }}>
            📱 Phone / Device Web Camera
          </h1>
          <p style={{ margin: "0 0 16px 0", fontSize: "13px", color: "#94a3b8", lineHeight: 1.5 }}>
            Open this page on your phone (signed in with the same Operator account) and tap{" "}
            <strong style={{ color: "#e2e8f0" }}>Start Camera Stream</strong>. Your live video appears automatically on the laptop Dashboard and AI Image Analysis — works on both Render and localhost without any extra app or Python script.
          </p>
          <DeviceCameraStreamer />
        </div>
      </div>
    </div>
  );
}
