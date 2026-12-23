import TopNav from "../components/TopNav";
import { useNavigate } from "react-router-dom";
import Header from "../components/Header";
import DeviceFleetBar from "../components/DeviceFleetBar";
import LiveSensorPanel from "../components/LiveSensorPanel";
import MissionToolbar from "../components/MissionToolbar";
import CameraPanel from "../components/CameraPanel";
import MissionReportColumn from "../components/MissionReportColumn";

export default function Dashboard() {
    const navigate = useNavigate();

    const openRouteOnKey = (path) => (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            navigate(path);
        }
    };

    return (
        <div className="dashboard">
            <TopNav />

            <Header />
            <DeviceFleetBar />

            {/* PRIMARY COCKPIT GRID: CAMERA (LEFT) | CONTROLS (RIGHT), MATCHED HEIGHTS */}
            <div className="main-hero-grid" style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1.45fr) minmax(0, 1fr)',
                gap: '16px',
                marginBottom: '16px',
                alignItems: 'stretch'
            }}>
                <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    <CameraPanel />
                </div>

                <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    <MissionToolbar />
                </div>
            </div>

            {/* FULL-WIDTH LIVE SENSOR TELEMETRY ROW */}
            <div style={{ marginBottom: '16px' }}>
                <LiveSensorPanel />
            </div>

            {/* SECONDARY ROW: MISSION REPORT & ANALYSIS TOOLS */}
            <div
                className="three-panels"
                style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                    gap: '16px',
                    marginBottom: '16px',
                    alignItems: 'stretch'
                }}
            >
                <div style={{ minWidth: 0, height: '100%' }}>
                    <MissionReportColumn />
                </div>

                <div
                    className="system-card"
                    role="button"
                    tabIndex={0}
                    style={{ height: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', cursor: 'pointer' }}
                    onClick={() => navigate("/route-planner")}
                    onKeyDown={openRouteOnKey("/route-planner")}
                >
                    <div className="system-icon">🛰</div>
                    <h2>GPS Mission Planner</h2>
                    <p>
                        Plan autonomous routes on the map, manage waypoints, and preview robot movement.
                    </p>
                    <div className="system-info">
                        <span>Interactive Map</span>
                        <span>Waypoint Routes</span>
                    </div>
                    <button
                        type="button"
                        style={{ marginTop: 'auto' }}
                        onClick={(e) => {
                            e.stopPropagation();
                            navigate("/route-planner");
                        }}
                    >
                        OPEN GPS SYSTEM →
                    </button>
                </div>

                <div
                    className="system-card"
                    role="button"
                    tabIndex={0}
                    style={{ height: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', cursor: 'pointer' }}
                    onClick={() => navigate("/image-analysis")}
                    onKeyDown={openRouteOnKey("/image-analysis")}
                >
                    <div className="system-icon">🤖</div>
                    <h2>AI Image Analysis</h2>
                    <p>
                        Inspect captured frames for cracks, corrosion, algae, leakage, and export bilingual reports.
                    </p>
                    <div className="system-info">
                        <span>Defect Detection</span>
                        <span>EN &amp; KN Reports</span>
                    </div>
                    <button
                        type="button"
                        style={{ marginTop: 'auto' }}
                        onClick={(e) => {
                            e.stopPropagation();
                            navigate("/image-analysis");
                        }}
                    >
                        OPEN AI SYSTEM →
                    </button>
                </div>
            </div>
        </div>
    );
}
