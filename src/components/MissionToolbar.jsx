import { useState, useRef, useEffect, useCallback } from "react";
import { useMission } from "../context/MissionContext";
import { toast } from "./Toast";
import {
    captureImage,
    armPropulsion,
    disarmPropulsion,
    clearEstop,
    testMotor,
    testServo,
    getHardwareStatus,
    getNodeMcuMotorStatus,
    sendNodeMcuMotorCommand,
    updateNodeMcuMotorConfig,
    getLiveSensorStatus
} from "../services/api";
import {
    Sliders,
    Shield,
    ShieldAlert,
    AlertOctagon,
    Play,
    Square,
    Pause,
    Home,
    Camera,
    Compass,
    ChevronDown,
    ChevronUp,
    Wifi,
    RefreshCw
} from "lucide-react";

export default function MissionToolbar() {
    const {
        robot,
        missionStarted,
        missionPaused,
        startMission,
        pauseMission,
        resumeMission,
        stopMission,
        emergencyStop,
        returnHome,
        manualMove,
    } = useMission();

    // Unified Movement & Direction State
    const [activeDir, setActiveDir] = useState(null);
    const activeDirRef = useRef(null);
    const [movementStatus, setMovementStatus] = useState("IDLE");
    const moveIntervalRef = useRef(null);

    // NodeMCU ESP8266 L298N Motor Controller State (Default 192.168.4.1)
    const [motorState, setMotorState] = useState({
        online: false,
        mode: "DIRECT",
        targetHost: "192.168.4.1",
        pair1: "STOP",
        pair2: "STOP",
        lastCommand: "Ready to control motors",
        lastLatencyMs: null,
        lastError: null
    });
    const [driveMotorsWithDpad, setDriveMotorsWithDpad] = useState(() => {
        try {
            const v = localStorage.getItem("vsty:motor:driveWithDpad");
            return v === null ? true : v === "true";
        } catch {
            return true;
        }
    });
    const [holdToDrive, setHoldToDrive] = useState(() => {
        try {
            // Default to Latch mode (false) so directions stay running until STOP is pressed.
            const v = localStorage.getItem("vsty:motor:holdToDrive_v2");
            return v === null ? false : v === "true";
        } catch {
            return false;
        }
    });
    const [latchedDir, setLatchedDir] = useState(null);
    const latchedDirRef = useRef(null);
    latchedDirRef.current = latchedDir;

    // Ultrasonic Obstacle Motor Control (reads live "distance" / "ultrasonic" from ESP #3)
    const [ultrasonicEnabled, setUltrasonicEnabled] = useState(() => {
        try {
            const v = localStorage.getItem("vsty:motor:ultrasonicEnabled");
            return v === null ? true : v === "true";
        } catch {
            return true;
        }
    });
    const [ultrasonicThresholdCm, setUltrasonicThresholdCm] = useState(() => {
        try {
            const n = Number(localStorage.getItem("vsty:motor:ultrasonicThresholdCm"));
            return Number.isFinite(n) && n >= 5 && n <= 300 ? n : 25;
        } catch {
            return 25;
        }
    });
    const [ultrasonicAction, setUltrasonicAction] = useState(() => {
        try {
            const v = localStorage.getItem("vsty:motor:ultrasonicAction");
            return ["stop", "right", "left", "allreverse"].includes(v) ? v : "stop";
        } catch {
            return "stop";
        }
    });
    const [ultrasonicState, setUltrasonicState] = useState({
        online: false,
        distanceCm: null,
        triggered: false,
        lastActionAtMs: 0,
        lastMessage: "Waiting for ultrasonic sensor data"
    });
    const ultrasonicTriggeredRef = useRef(false);
    const ultrasonicResumeDirRef = useRef(null);

    useEffect(() => {
        try {
            localStorage.setItem("vsty:motor:driveWithDpad", String(driveMotorsWithDpad));
            localStorage.setItem("vsty:motor:holdToDrive_v2", String(holdToDrive));
            localStorage.setItem("vsty:motor:ultrasonicEnabled", String(ultrasonicEnabled));
            localStorage.setItem("vsty:motor:ultrasonicThresholdCm", String(ultrasonicThresholdCm));
            localStorage.setItem("vsty:motor:ultrasonicAction", ultrasonicAction);
        } catch {}
    }, [driveMotorsWithDpad, holdToDrive, ultrasonicEnabled, ultrasonicThresholdCm, ultrasonicAction]);
    const lastMotorToastAtRef = useRef(0);
    const [editingMotorIp, setEditingMotorIp] = useState(false);
    const editingMotorIpRef = useRef(false);
    editingMotorIpRef.current = editingMotorIp;
    const [motorIpDraft, setMotorIpDraft] = useState("192.168.4.1");

    // Hardware Abstraction Layer (HAL) States
    const [hwArmed, setHwArmed] = useState(false);
    const [hwEstop, setHwEstop] = useState(false);
    const [hwMode, setHwMode] = useState("SIMULATION");
    const [m1Pwm, setM1Pwm] = useState(90);
    const [s1Angle, setS1Angle] = useState(90);
    const [showBenchTools, setShowBenchTools] = useState(false);
    const [isExecutingCmd, setIsExecutingCmd] = useState(false);

    const refreshNodeMcuStatus = useCallback(async (quick = false) => {
        try {
            const res = await getNodeMcuMotorStatus(quick);
            if (res && res.success) {
                setMotorState((prev) => ({
                    ...prev,
                    online: Boolean(res.online),
                    mode: res.mode || prev.mode,
                    targetHost: res.targetHost || prev.targetHost,
                    pair1: res.pair1 || prev.pair1,
                    pair2: res.pair2 || prev.pair2,
                    lastCommand: res.lastCommand || prev.lastCommand,
                    lastLatencyMs: res.lastLatencyMs ?? prev.lastLatencyMs,
                    lastError: res.lastError || null
                }));
                if (res.targetHost && !editingMotorIpRef.current) {
                    setMotorIpDraft(res.targetHost);
                }
            } else {
                setMotorState((prev) => ({
                    ...prev,
                    online: false,
                    lastError: res?.message || "NodeMCU status check timed out or unauthorized"
                }));
            }
        } catch {
            setMotorState((prev) => ({
                ...prev,
                online: false,
                lastError: "NodeMCU status unreachable"
            }));
        }
    }, []);

    // Sync hardware & NodeMCU motor status periodically
    useEffect(() => {
        let isMounted = true;
        const syncHw = async () => {
            try {
                const res = await getHardwareStatus();
                if (isMounted && res) {
                    setHwArmed(Boolean(res.unified?.armed));
                    setHwEstop(Boolean(res.unified?.estop));
                    setHwMode(res.mode || "SIMULATION");
                }
            } catch {
                // Ignore background poll errors in simulation
            }
            if (isMounted) {
                await refreshNodeMcuStatus(false);
            }
        };

        syncHw();
        const timer = setInterval(syncHw, 5000);
        const onDeviceConfig = () => refreshNodeMcuStatus(false);
        window.addEventListener("vsty:device-config-updated", onDeviceConfig);
        return () => {
            isMounted = false;
            clearInterval(timer);
            window.removeEventListener("vsty:device-config-updated", onDeviceConfig);
        };
    }, [refreshNodeMcuStatus]);

    const sendMotorCommand = useCallback(async (command, { silent = false } = {}) => {
        const res = await sendNodeMcuMotorCommand(command);
        if (res) {
            setMotorState((prev) => ({
                ...prev,
                online: Boolean(res.success),
                mode: res.mode || prev.mode,
                targetHost: res.targetHost || prev.targetHost,
                pair1: res.pair1 || prev.pair1,
                pair2: res.pair2 || prev.pair2,
                lastCommand: res.responseText || res.message || prev.lastCommand,
                lastError: res.success ? null : (res.message || "Connection Error")
            }));
            if (!res.success && !silent) {
                toast.warning(res.message || "NodeMCU motor controller unreachable");
            }
        } else if (!silent) {
            toast.warning("Motor command failed — sign in as operator/admin or check NodeMCU Wi-Fi");
        }
        return res;
    }, []);

    const handleSaveMotorIp = async (e) => {
        e.preventDefault();
        const res = await updateNodeMcuMotorConfig(motorIpDraft);
        if (res && res.success) {
            setEditingMotorIp(false);
            setMotorState((prev) => ({
                ...prev,
                targetHost: res.targetHost || motorIpDraft,
                lastError: null
            }));
            toast.success(`NodeMCU target set to ${res.targetHost || motorIpDraft}`);
            window.dispatchEvent(new CustomEvent("vsty:device-config-updated"));
            refreshNodeMcuStatus(false);
        } else {
            toast.error(res?.message || "Invalid private LAN IP (e.g. 192.168.4.1)");
        }
    };

    // Mission Control Handlers
    function startHandler() {
        startMission();
        setMovementStatus("SURVEYING");
        toast.success("Autonomous mission survey initiated", { title: "Mission Control" });
    }

    function pauseHandler() {
        if (missionPaused) {
            resumeMission();
            setMovementStatus("SURVEYING");
            toast.info("Mission resumed");
        } else {
            pauseMission();
            setMovementStatus("PAUSED");
            toast.info("Mission paused");
        }
    }

    function stopHandler() {
        stopMission();
        if (moveIntervalRef.current) {
            clearInterval(moveIntervalRef.current);
            moveIntervalRef.current = null;
        }
        activeDirRef.current = null;
        setActiveDir(null);
        latchedDirRef.current = null;
        setLatchedDir(null);
        ultrasonicTriggeredRef.current = false;
        ultrasonicResumeDirRef.current = null;
        setMovementStatus("STOPPED");
        if (driveMotorsWithDpad) {
            sendMotorCommand("stop", { silent: true });
        }
        toast.info("All motors stopped");
    }

    function homeHandler() {
        returnHome();
        setMovementStatus("RETURNING HOME");
        toast.info("Returning to home coordinates");
    }

    async function handleCapture() {
        toast.success("Image captured", { title: "Camera" });
        try { await captureImage(); } catch { /* demo mode */ }
    }

    const handleEmergency = useCallback(async () => {
        if (moveIntervalRef.current) {
            clearInterval(moveIntervalRef.current);
            moveIntervalRef.current = null;
        }
        activeDirRef.current = null;
        setActiveDir(null);
        latchedDirRef.current = null;
        setLatchedDir(null);
        ultrasonicTriggeredRef.current = false;
        ultrasonicResumeDirRef.current = null;
        emergencyStop();
        setHwEstop(true);
        setHwArmed(false);
        setMovementStatus("EMERGENCY STOP");
        try {
            await sendMotorCommand("stop", { silent: true });
        } catch {}
        toast.error("EMERGENCY STOP ACTIVATED — Motors stopped & disarmed", { title: "Safety Halt" });
    }, [emergencyStop, sendMotorCommand]);

    // Direction Movement Logic (WASD & Keyboard + D-Pad -> Simulation + NodeMCU L298N)
    const startMoving = useCallback((dir) => {
        if (!holdToDrive && latchedDirRef.current === dir && moveIntervalRef.current) return;
        if (holdToDrive && activeDirRef.current === dir && moveIntervalRef.current) return;
        if (moveIntervalRef.current) {
            clearInterval(moveIntervalRef.current);
            moveIntervalRef.current = null;
        }
        activeDirRef.current = dir;
        setActiveDir(dir);
        if (!holdToDrive) {
            latchedDirRef.current = dir;
            setLatchedDir(dir);
            ultrasonicTriggeredRef.current = false;
        }
        const dirLabel = dir === "up" ? "FORWARD" : dir === "down" ? "REVERSE" : dir === "left" ? "TURNING LEFT" : "TURNING RIGHT";
        setMovementStatus(!holdToDrive ? `${dirLabel} (LATCHED)` : dirLabel);
        manualMove(dir);
        if (driveMotorsWithDpad) {
            const cmd = dir === "up" ? "allforward" : dir === "down" ? "allreverse" : dir;
            sendMotorCommand(cmd, { silent: true }).then((res) => {
                if (!res?.success && Date.now() - lastMotorToastAtRef.current > 5000) {
                    lastMotorToastAtRef.current = Date.now();
                    toast.warning(res?.message || "NodeMCU motor controller unreachable — check Wi-Fi or run the Gateway Command");
                }
            });
        }
        moveIntervalRef.current = setInterval(() => {
            manualMove(dir);
        }, 100);
    }, [manualMove, driveMotorsWithDpad, holdToDrive, sendMotorCommand]);

    const stopMoving = useCallback((expectedDir = null) => {
        // In Latch mode, releasing the arrow button or key keeps motors running until STOP / E-Stop!
        if (!holdToDrive) return;
        if (expectedDir && activeDirRef.current !== expectedDir) return;
        const wasMoving = activeDirRef.current !== null;
        if (moveIntervalRef.current) {
            clearInterval(moveIntervalRef.current);
            moveIntervalRef.current = null;
        }
        activeDirRef.current = null;
        setActiveDir(null);
        setMovementStatus((prev) =>
            prev !== "SURVEYING" && prev !== "EMERGENCY STOP" ? "IDLE" : prev
        );
        if (wasMoving && driveMotorsWithDpad) {
            sendMotorCommand("stop", { silent: true });
        }
    }, [driveMotorsWithDpad, holdToDrive, sendMotorCommand]);

    // Live Ultrasonic Sensor -> Automatic Motor Control (ESP #3 -> ESP #2)
    useEffect(() => {
        let isMounted = true;
        const checkUltrasonic = async () => {
            try {
                const res = await getLiveSensorStatus(true);
                if (!isMounted || !res || !res.success) return;
                const readings = Array.isArray(res.readings) ? res.readings : [];
                const distItem = readings.find((r) => {
                    const k = String(r?.key || "").toLowerCase();
                    return k === "distance" || k === "ultrasonic" || k === "distance_cm" || k === "sonar";
                });
                const isLive = Boolean(res.online && !res.stale);
                const distanceCm = distItem && Number.isFinite(Number(distItem.value))
                    ? Number(distItem.value)
                    : null;

                if (!isLive || distanceCm === null) {
                    setUltrasonicState((prev) => ({
                        ...prev,
                        online: false,
                        distanceCm: null,
                        triggered: false,
                        lastMessage: isLive
                            ? "Sensor online — waiting for distance/ultrasonic value"
                            : "Waiting for ultrasonic sensor data"
                    }));
                    return;
                }

                const obstacleNow = distanceCm > 0 && distanceCm <= ultrasonicThresholdCm;
                if (!ultrasonicEnabled) {
                    ultrasonicTriggeredRef.current = false;
                    ultrasonicResumeDirRef.current = null;
                    setUltrasonicState((prev) => ({
                        ...prev,
                        online: true,
                        distanceCm,
                        triggered: false,
                        lastMessage: obstacleNow
                            ? `Guard off — obstacle at ${distanceCm.toFixed(1)} cm`
                            : `Guard off — clear (${distanceCm.toFixed(1)} cm)`
                    }));
                    return;
                }

                const isForwardRunning =
                    latchedDirRef.current === "up" ||
                    activeDirRef.current === "up" ||
                    (motorState.pair1 === "FORWARD" && motorState.pair2 === "FORWARD");

                if (obstacleNow && !ultrasonicTriggeredRef.current) {
                    const shouldAct = isForwardRunning || ultrasonicAction !== "stop" || latchedDirRef.current !== null;
                    if (shouldAct && driveMotorsWithDpad && !hwEstop) {
                        ultrasonicTriggeredRef.current = true;
                        ultrasonicResumeDirRef.current = latchedDirRef.current;
                        const label =
                            ultrasonicAction === "stop" ? "AUTO-STOP"
                            : ultrasonicAction === "right" ? "AUTO-TURN RIGHT"
                            : ultrasonicAction === "left" ? "AUTO-TURN LEFT"
                            : "AUTO-REVERSE";
                        setMovementStatus(`${label} (${distanceCm.toFixed(0)} cm)`);
                        if (ultrasonicAction === "stop") {
                            if (moveIntervalRef.current) {
                                clearInterval(moveIntervalRef.current);
                                moveIntervalRef.current = null;
                            }
                            activeDirRef.current = null;
                            setActiveDir(null);
                            latchedDirRef.current = null;
                            setLatchedDir(null);
                        }
                        await sendMotorCommand(ultrasonicAction, { silent: true });
                        toast.warning(
                            `Obstacle at ${distanceCm.toFixed(1)} cm (≤ ${ultrasonicThresholdCm} cm) → ${label}`,
                            { title: "Ultrasonic Guard" }
                        );
                        setUltrasonicState({
                            online: true,
                            distanceCm,
                            triggered: true,
                            lastActionAtMs: Date.now(),
                            lastMessage: `Obstacle ${distanceCm.toFixed(1)} cm → ${label}`
                        });
                        return;
                    }
                } else if (!obstacleNow && ultrasonicTriggeredRef.current) {
                    ultrasonicTriggeredRef.current = false;
                    const resumeDir = ultrasonicResumeDirRef.current;
                    ultrasonicResumeDirRef.current = null;
                    if (ultrasonicAction !== "stop" && resumeDir === "up" && driveMotorsWithDpad && !hwEstop) {
                        latchedDirRef.current = "up";
                        setLatchedDir("up");
                        setMovementStatus("FORWARD (LATCHED)");
                        await sendMotorCommand("allforward", { silent: true });
                    }
                }

                setUltrasonicState((prev) => ({
                    ...prev,
                    online: true,
                    distanceCm,
                    triggered: obstacleNow && ultrasonicTriggeredRef.current,
                    lastMessage: obstacleNow
                        ? `Obstacle ${distanceCm.toFixed(1)} cm (≤ ${ultrasonicThresholdCm} cm)`
                        : `Clear: ${distanceCm.toFixed(1)} cm`
                }));
            } catch {
                // Keep UI resilient on transient poll failure
            }
        };

        checkUltrasonic();
        const timer = setInterval(checkUltrasonic, 1500);
        return () => {
            isMounted = false;
            clearInterval(timer);
        };
    }, [
        driveMotorsWithDpad,
        hwEstop,
        motorState.pair1,
        motorState.pair2,
        sendMotorCommand,
        ultrasonicAction,
        ultrasonicEnabled,
        ultrasonicThresholdCm
    ]);

    // Keep latest callbacks in refs so keyboard/window safety listeners never reset mid-hold
    const startMovingRef = useRef(startMoving);
    startMovingRef.current = startMoving;
    const stopMovingRef = useRef(stopMoving);
    stopMovingRef.current = stopMoving;
    const handleEmergencyRef = useRef(handleEmergency);
    handleEmergencyRef.current = handleEmergency;

    // Keyboard & window blur/visibility safety bindings
    useEffect(() => {
        const isTypingTarget = (target) => {
            const tag = target?.tagName?.toUpperCase();
            return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable;
        };

        const mapKeyToDir = (key) => {
            switch (key) {
                case 'ArrowUp':
                case 'w':
                case 'W':
                    return 'up';
                case 'ArrowDown':
                case 's':
                case 'S':
                    return 'down';
                case 'ArrowLeft':
                case 'a':
                case 'A':
                    return 'left';
                case 'ArrowRight':
                case 'd':
                case 'D':
                    return 'right';
                default:
                    return null;
            }
        };

        const handleKeyDown = (e) => {
            if (e.repeat || isTypingTarget(e.target)) return;
            if (e.key === ' ') {
                e.preventDefault();
                handleEmergencyRef.current();
                return;
            }
            const dir = mapKeyToDir(e.key);
            if (dir) {
                startMovingRef.current(dir);
            }
        };

        const handleKeyUp = (e) => {
            if (isTypingTarget(e.target)) return;
            const dir = mapKeyToDir(e.key);
            if (dir) {
                stopMovingRef.current(dir);
            }
        };

        const handleSafetyRelease = () => stopMovingRef.current(null);
        const handleVisibility = () => {
            if (document.visibilityState !== "visible") {
                stopMovingRef.current(null);
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        window.addEventListener('keyup', handleKeyUp);
        window.addEventListener('blur', handleSafetyRelease);
        document.addEventListener('visibilitychange', handleVisibility);

        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('keyup', handleKeyUp);
            window.removeEventListener('blur', handleSafetyRelease);
            document.removeEventListener('visibilitychange', handleVisibility);
            stopMovingRef.current(null);
        };
    }, []);

    // Hardware Bench Actions
    const handleArmDisarm = async () => {
        setIsExecutingCmd(true);
        try {
            if (hwArmed) {
                const res = await disarmPropulsion();
                if (res?.success) {
                    setHwArmed(false);
                    toast.info("Propulsion disarmed (Safe 0 PWM)");
                } else {
                    toast.error(res?.message || "Disarm failed");
                }
            } else {
                const res = await armPropulsion();
                if (res?.success) {
                    setHwArmed(true);
                    toast.success("Propulsion ARMED for bench test");
                } else {
                    toast.warning(res?.message || "Cannot arm propulsion in simulation mode");
                }
            }
        } catch (err) {
            toast.error("Hardware communication failure");
        } finally {
            setIsExecutingCmd(false);
        }
    };

    const handleClearEstop = async () => {
        setIsExecutingCmd(true);
        try {
            const res = await clearEstop();
            if (res?.success) {
                setHwEstop(false);
                setMovementStatus("IDLE");
                toast.success("Emergency stop cleared");
            } else {
                toast.error(res?.message || "Could not clear ESTOP");
            }
        } catch {
            toast.error("Clear ESTOP failed");
        } finally {
            setIsExecutingCmd(false);
        }
    };

    const handlePulseMotor = async () => {
        setIsExecutingCmd(true);
        toast.info(`Triggering M1 thruster pulse (PWM: ${m1Pwm}, 500ms)...`);
        try {
            const res = await testMotor(1, m1Pwm, 500);
            if (res?.success) {
                toast.success("Motor pulse executed and confirmed");
            } else {
                toast.warning(res?.message || "Motor command rejected");
            }
        } catch {
            toast.error("Motor test request failed");
        } finally {
            setIsExecutingCmd(false);
        }
    };

    const handleSetServo = async () => {
        setIsExecutingCmd(true);
        toast.info(`Positioning S1 vectoring servo to ${s1Angle}°...`);
        try {
            const res = await testServo(1, s1Angle);
            if (res?.success) {
                toast.success(`Servo rotated to ${s1Angle}°`);
            } else {
                toast.warning(res?.message || "Servo command rejected");
            }
        } catch {
            toast.error("Servo test request failed");
        } finally {
            setIsExecutingCmd(false);
        }
    };

    return (
        <div className="mission-toolbar" style={{
            background: "linear-gradient(145deg, #16203a, #0e1524)",
            border: "1px solid rgba(18, 211, 224, 0.3)",
            borderRadius: "20px",
            padding: "18px",
            margin: 0,
            height: "100%",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
            boxShadow: "0 4px 20px rgba(0, 0, 0, 0.4)"
        }}>
            {/* Header: Unified Robot Control & Real-time Status */}
            <div style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "10px",
                borderBottom: "1px solid rgba(34, 211, 238, 0.15)",
                paddingBottom: "12px"
            }}>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <Compass size={20} className="text-cyan-400" />
                    <h3 style={{ margin: 0, color: "#ffffff", fontSize: "16px", fontWeight: 700 }}>
                        Unified VSTY Robot Control
                    </h3>
                </div>

                <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                    {/* Movement Status Pill */}
                    <span style={{
                        padding: "4px 10px",
                        borderRadius: "999px",
                        fontSize: "11px",
                        fontWeight: 700,
                        background: activeDir ? "rgba(34, 211, 238, 0.25)" : "rgba(30, 41, 59, 0.8)",
                        color: activeDir ? "#22d3ee" : "#94a3b8",
                        border: "1px solid rgba(34, 211, 238, 0.2)"
                    }}>
                        STATUS: {movementStatus}
                    </span>

                    {/* Propulsion Armed / Estop Status */}
                    <span style={{
                        padding: "4px 10px",
                        borderRadius: "999px",
                        fontSize: "11px",
                        fontWeight: 700,
                        background: hwEstop ? "rgba(239, 68, 68, 0.2)" : hwArmed ? "rgba(234, 179, 8, 0.2)" : "rgba(34, 197, 94, 0.15)",
                        color: hwEstop ? "#f87171" : hwArmed ? "#fde047" : "#4ade80",
                        border: `1px solid ${hwEstop ? "#ef4444" : hwArmed ? "#eab308" : "#22c55e"}`
                    }}>
                        {hwEstop ? "ESTOP LATCHED" : hwArmed ? "ARMED (BENCH ONLY)" : "DISARMED (SAFE 0 PWM)"}
                    </span>
                </div>
            </div>

            {/* Central Controls: Direction D-Pad + Mission Actions */}
            <div style={{
                display: "flex",
                gap: "18px",
                alignItems: "center",
                flexWrap: "wrap",
                justifyContent: "space-between"
            }}>
                {/* 4-Way Tactical Direction D-Pad */}
                <div style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(3, 52px)",
                    gap: "6px",
                    margin: "0 auto"
                }}>
                    <div />
                    <button
                        style={{ ...dPadBtn, border: (activeDir === "up" || latchedDir === "up") ? "2px solid #22d3ee" : dPadBtn.border, boxShadow: latchedDir === "up" ? "0 0 12px rgba(34,211,238,0.55)" : "none" }}
                        onPointerDown={() => startMoving("up")}
                        onPointerUp={() => stopMoving("up")}
                        onPointerCancel={() => stopMoving("up")}
                        onPointerLeave={() => { if (activeDirRef.current === "up") stopMoving("up"); }}
                        title="Forward (W / ArrowUp) — Both Sides Forward"
                    >
                        ▲
                    </button>
                    <div />
                    <button
                        style={{ ...dPadBtn, border: (activeDir === "left" || latchedDir === "left") ? "2px solid #22d3ee" : dPadBtn.border, boxShadow: latchedDir === "left" ? "0 0 12px rgba(34,211,238,0.55)" : "none" }}
                        onPointerDown={() => startMoving("left")}
                        onPointerUp={() => stopMoving("left")}
                        onPointerCancel={() => stopMoving("left")}
                        onPointerLeave={() => { if (activeDirRef.current === "left") stopMoving("left"); }}
                        title="Left (A / ArrowLeft) — Pair 2 Runs"
                    >
                        ◀
                    </button>
                    <button
                        style={{ ...dPadBtn, border: (activeDir === "down" || latchedDir === "down") ? "2px solid #22d3ee" : dPadBtn.border, boxShadow: latchedDir === "down" ? "0 0 12px rgba(34,211,238,0.55)" : "none" }}
                        onPointerDown={() => startMoving("down")}
                        onPointerUp={() => stopMoving("down")}
                        onPointerCancel={() => stopMoving("down")}
                        onPointerLeave={() => { if (activeDirRef.current === "down") stopMoving("down"); }}
                        title="Backward (S / ArrowDown) — All 4 Motors Reverse"
                    >
                        ▼
                    </button>
                    <button
                        style={{ ...dPadBtn, border: (activeDir === "right" || latchedDir === "right") ? "2px solid #22d3ee" : dPadBtn.border, boxShadow: latchedDir === "right" ? "0 0 12px rgba(34,211,238,0.55)" : "none" }}
                        onPointerDown={() => startMoving("right")}
                        onPointerUp={() => stopMoving("right")}
                        onPointerCancel={() => stopMoving("right")}
                        onPointerLeave={() => { if (activeDirRef.current === "right") stopMoving("right"); }}
                        title="Right (D / ArrowRight) — Pair 1 Runs"
                    >
                        ▶
                    </button>
                </div>

                {/* Primary Mission Command Grid */}
                <div style={{ display: "flex", flexDirection: "column", gap: "8px", flex: 1, minWidth: "220px" }}>
                    <div style={{ display: "flex", gap: "8px" }}>
                        <button
                            style={{ ...actionBtn((missionStarted || latchedDir) ? "#0284c7" : "#16a34a"), flex: 1 }}
                            onClick={(missionStarted || latchedDir) ? stopHandler : startHandler}
                        >
                            {(missionStarted || latchedDir) ? <Square size={14} /> : <Play size={14} />}
                            {(missionStarted || latchedDir) ? "STOP" : "START SURVEY"}
                        </button>
                        <button
                            style={{ ...actionBtn(missionPaused ? "#0284c7" : "#d97706"), flex: 1, opacity: missionStarted ? 1 : 0.5 }}
                            onClick={pauseHandler}
                            disabled={!missionStarted}
                        >
                            <Pause size={14} />
                            {missionPaused ? "RESUME" : "PAUSE"}
                        </button>
                    </div>

                    <div style={{ display: "flex", gap: "8px" }}>
                        <button style={{ ...actionBtn("#0891b2"), flex: 1 }} onClick={homeHandler}>
                            <Home size={14} /> RETURN HOME
                        </button>
                        <button style={{ ...actionBtn("#0284c7"), flex: 1 }} onClick={handleCapture}>
                            <Camera size={14} /> SNAPSHOT
                        </button>
                    </div>

                    {/* High-Visibility Emergency Stop */}
                    <button
                        style={{
                            ...actionBtn("#dc2626"),
                            background: "linear-gradient(135deg, #ef4444, #b91c1c)",
                            boxShadow: "0 0 15px rgba(239, 68, 68, 0.4)",
                            border: "1px solid #f87171"
                        }}
                        onClick={handleEmergency}
                    >
                        <AlertOctagon size={16} /> EMERGENCY STOP
                    </button>
                </div>
            </div>

            {/* NodeMCU ESP8266 L298N 4-Motor Controller (Default: 192.168.4.1) */}
            <div style={{
                borderTop: "1px solid rgba(34, 211, 238, 0.15)",
                paddingTop: "12px",
                display: "flex",
                flexDirection: "column",
                gap: "10px"
            }}>
                <div style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: "8px"
                }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <Wifi size={15} style={{ color: motorState.online ? "#4ade80" : "#f59e0b" }} />
                        <span style={{ color: "#e2e8f0", fontSize: "13px", fontWeight: 700 }}>
                            NodeMCU L298N Motor Control
                        </span>
                        <span style={{
                            padding: "2px 8px",
                            borderRadius: "999px",
                            fontSize: "10.5px",
                            fontWeight: 700,
                            background: motorState.online ? "rgba(34, 197, 94, 0.16)" : "rgba(245, 158, 11, 0.16)",
                            color: motorState.online ? "#4ade80" : "#fbbf24",
                            border: `1px solid ${motorState.online ? "#22c55e" : "#f59e0b"}`
                        }}>
                            {motorState.online ? `ONLINE (${motorState.mode})` : `OFFLINE (${motorState.mode})`}
                        </span>
                        {motorState.lastLatencyMs !== null && (
                            <span style={{ fontSize: "10.5px", color: "#94a3b8", fontFamily: "monospace" }}>
                                {motorState.lastLatencyMs} ms
                            </span>
                        )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                        <label style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            fontSize: "11px",
                            color: "#94a3b8",
                            cursor: "pointer"
                        }}>
                            <input
                                type="checkbox"
                                checked={driveMotorsWithDpad}
                                onChange={(e) => setDriveMotorsWithDpad(e.target.checked)}
                            />
                            D-Pad Drives Motors
                        </label>

                        <button
                            type="button"
                            onClick={() => {
                                setHoldToDrive((v) => {
                                    const next = !v;
                                    if (next && latchedDirRef.current) {
                                        latchedDirRef.current = null;
                                        setLatchedDir(null);
                                    }
                                    return next;
                                });
                            }}
                            style={{
                                ...miniChipBtn,
                                background: !holdToDrive ? "rgba(34, 211, 238, 0.22)" : miniChipBtn.background,
                                color: !holdToDrive ? "#22d3ee" : miniChipBtn.color,
                                borderColor: !holdToDrive ? "#22d3ee" : "rgba(148, 163, 184, 0.35)"
                            }}
                            title="Latch keeps motors running until you press STOP or Space E-Stop; Hold stops on release"
                        >
                            {holdToDrive ? "Hold" : "Latch (On)"}
                        </button>

                        <span style={{ fontSize: "11px", color: "#38bdf8", fontFamily: "monospace" }}>
                            {motorState.targetHost}
                        </span>

                        <button
                            type="button"
                            onClick={() => setEditingMotorIp((v) => !v)}
                            style={miniChipBtn}
                            title="Configure NodeMCU IP (default 192.168.4.1)"
                        >
                            {editingMotorIp ? "Cancel" : "Set IP"}
                        </button>

                        <button
                            type="button"
                            onClick={() => refreshNodeMcuStatus(false)}
                            style={miniChipBtn}
                            title="Ping NodeMCU controller"
                        >
                            <RefreshCw size={11} />
                        </button>
                    </div>
                </div>

                {editingMotorIp && (
                    <form onSubmit={handleSaveMotorIp} style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                        <input
                            type="text"
                            value={motorIpDraft}
                            onChange={(e) => setMotorIpDraft(e.target.value)}
                            placeholder="192.168.4.1"
                            style={{
                                flex: 1,
                                minWidth: "130px",
                                background: "#080e1a",
                                border: "1px solid rgba(56, 189, 248, 0.4)",
                                borderRadius: "6px",
                                color: "#e2e8f0",
                                padding: "5px 8px",
                                fontSize: "12px",
                                fontFamily: "monospace"
                            }}
                        />
                        <button
                            type="button"
                            onClick={() => setMotorIpDraft("192.168.4.1")}
                            style={miniChipBtn}
                        >
                            AP: 192.168.4.1
                        </button>
                        <button type="submit" style={{ ...miniChipBtn, background: "#0284c7", color: "#fff", borderColor: "#38bdf8" }}>
                            Save Target
                        </button>
                    </form>
                )}

                <ThrusterSchematic pair1={motorState.pair1} pair2={motorState.pair2} />

                {/* Ultrasonic Obstacle Motor Control */}
                <div style={{
                    background: "rgba(8, 14, 26, 0.9)",
                    border: `1px solid ${ultrasonicState.triggered ? "rgba(245, 158, 11, 0.65)" : "rgba(34, 211, 238, 0.2)"}`,
                    borderRadius: "10px",
                    padding: "8px 10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px"
                }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11.5px", fontWeight: 700, color: "#e2e8f0", cursor: "pointer" }}>
                            <input
                                type="checkbox"
                                checked={ultrasonicEnabled}
                                onChange={(e) => setUltrasonicEnabled(e.target.checked)}
                            />
                            Ultrasonic Motor Guard
                        </label>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", fontSize: "11px", color: "#94a3b8" }}>
                            <span>≤</span>
                            <input
                                type="number"
                                min={5}
                                max={300}
                                value={ultrasonicThresholdCm}
                                onChange={(e) => {
                                    const n = Number(e.target.value);
                                    if (Number.isFinite(n)) setUltrasonicThresholdCm(Math.max(5, Math.min(300, Math.round(n))));
                                }}
                                style={{
                                    width: "52px",
                                    background: "#0f172a",
                                    border: "1px solid rgba(56, 189, 248, 0.35)",
                                    borderRadius: "5px",
                                    color: "#e2e8f0",
                                    padding: "2px 5px",
                                    fontSize: "11px",
                                    fontFamily: "monospace"
                                }}
                            />
                            <span>cm →</span>
                            <select
                                aria-label="Ultrasonic obstacle action"
                                value={ultrasonicAction}
                                onChange={(e) => setUltrasonicAction(e.target.value)}
                                style={{
                                    background: "#0f172a",
                                    border: "1px solid rgba(56, 189, 248, 0.35)",
                                    borderRadius: "5px",
                                    color: "#e2e8f0",
                                    padding: "2px 6px",
                                    fontSize: "11px"
                                }}
                            >
                                <option value="stop">Auto-Stop</option>
                                <option value="right">Turn Right</option>
                                <option value="left">Turn Left</option>
                                <option value="allreverse">Reverse</option>
                            </select>
                        </div>
                    </div>
                    <div style={{
                        fontSize: "11px",
                        fontFamily: "monospace",
                        color: ultrasonicState.triggered ? "#fbbf24" : ultrasonicState.online ? "#4ade80" : "#94a3b8"
                    }}>
                        {ultrasonicState.lastMessage}
                    </div>
                </div>

                <div style={{
                    fontSize: "11.5px",
                    fontFamily: "monospace",
                    color: motorState.lastError ? "#fca5a5" : "#67e8f9",
                    background: "#080e1a",
                    padding: "6px 10px",
                    borderRadius: "6px",
                    border: "1px solid rgba(255, 255, 255, 0.06)"
                }}>
                    {motorState.lastError || motorState.lastCommand}
                </div>
            </div>

            {/* Subsystem & Bench Hardware Abstraction Layer (HAL) Toggle */}
            <div style={{
                borderTop: "1px solid rgba(34, 211, 238, 0.15)",
                paddingTop: "10px"
            }}>
                <button
                    onClick={() => setShowBenchTools(!showBenchTools)}
                    style={{
                        background: "transparent",
                        border: "none",
                        color: "#93a1bc",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        width: "100%",
                        fontSize: "12px",
                        fontWeight: 600,
                        cursor: "pointer",
                        padding: "4px 0"
                    }}
                >
                    <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <Sliders size={14} style={{ color: "#22d3ee" }} />
                        Hardware Subsystems & Thruster Bench Diagnostics
                    </span>
                    {showBenchTools ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>

                {showBenchTools && (
                    <div style={{
                        marginTop: "10px",
                        background: "#080e1a",
                        borderRadius: "12px",
                        padding: "12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "10px",
                        border: "1px solid rgba(255,255,255,0.06)"
                    }}>
                        {/* Arm / Disarm & Clear ESTOP Safety Row */}
                        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                            <button
                                onClick={handleArmDisarm}
                                disabled={isExecutingCmd}
                                style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "6px",
                                    padding: "6px 12px",
                                    borderRadius: "8px",
                                    fontSize: "11.5px",
                                    fontWeight: 700,
                                    cursor: isExecutingCmd ? "not-allowed" : "pointer",
                                    background: hwArmed ? "rgba(234, 179, 8, 0.2)" : "rgba(34, 197, 94, 0.2)",
                                    border: `1px solid ${hwArmed ? "#eab308" : "#22c55e"}`,
                                    color: hwArmed ? "#fde047" : "#4ade80"
                                }}
                            >
                                <Shield size={13} />
                                {hwArmed ? "Disarm Propulsion" : "Arm Propulsion (Bench)"}
                            </button>

                            {hwEstop && (
                                <button
                                    onClick={handleClearEstop}
                                    disabled={isExecutingCmd}
                                    style={{
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: "6px",
                                        padding: "6px 12px",
                                        borderRadius: "8px",
                                        fontSize: "11.5px",
                                        fontWeight: 700,
                                        cursor: isExecutingCmd ? "not-allowed" : "pointer",
                                        background: "rgba(59, 130, 246, 0.2)",
                                        border: "1px solid #3b82f6",
                                        color: "#60a5fa"
                                    }}
                                >
                                    <ShieldAlert size={13} /> Clear Latch
                                </button>
                            )}

                            <span style={{ fontSize: "11px", color: "#64748b", marginLeft: "auto" }}>
                                Mode: <b style={{ color: hwMode === "REAL" ? "#f59e0b" : "#38bdf8" }}>{hwMode}</b>
                            </span>
                        </div>

                        {/* Stage-1 Thruster M1 Control */}
                        <div style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "10px",
                            flexWrap: "wrap",
                            fontSize: "12px",
                            color: "#cbd5e1"
                        }}>
                            <span style={{ width: "90px", fontWeight: 600 }}>M1 PWM ({m1Pwm}):</span>
                            <input
                                type="range"
                                min={0}
                                max={140}
                                value={m1Pwm}
                                onChange={(e) => setM1Pwm(Number(e.target.value))}
                                style={{ flex: 1, minWidth: "120px" }}
                            />
                            <button
                                onClick={handlePulseMotor}
                                disabled={isExecutingCmd || !hwArmed}
                                style={{
                                    padding: "5px 10px",
                                    borderRadius: "6px",
                                    border: "1px solid #38bdf8",
                                    background: "rgba(56, 189, 248, 0.15)",
                                    color: "#38bdf8",
                                    fontSize: "11px",
                                    fontWeight: 700,
                                    cursor: (!hwArmed || isExecutingCmd) ? "not-allowed" : "pointer",
                                    opacity: hwArmed ? 1 : 0.5
                                }}
                            >
                                Pulse M1 (500ms)
                            </button>
                        </div>

                        {/* Stage-1 Vectoring Servo S1 Positioning */}
                        <div style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "10px",
                            flexWrap: "wrap",
                            fontSize: "12px",
                            color: "#cbd5e1"
                        }}>
                            <span style={{ width: "90px", fontWeight: 600 }}>S1 Servo ({s1Angle}°):</span>
                            <input
                                type="range"
                                min={45}
                                max={135}
                                value={s1Angle}
                                onChange={(e) => setS1Angle(Number(e.target.value))}
                                style={{ flex: 1, minWidth: "120px" }}
                            />
                            <button
                                onClick={handleSetServo}
                                disabled={isExecutingCmd}
                                style={{
                                    padding: "5px 10px",
                                    borderRadius: "6px",
                                    border: "1px solid #34d399",
                                    background: "rgba(52, 211, 153, 0.15)",
                                    color: "#34d399",
                                    fontSize: "11px",
                                    fontWeight: 700,
                                    cursor: isExecutingCmd ? "not-allowed" : "pointer"
                                }}
                            >
                                Set Angle
                            </button>
                        </div>

                        {/* Hardware Safety Callout */}
                        <div style={{
                            fontSize: "10.5px",
                            color: "#94a3b8",
                            background: "rgba(15, 23, 42, 0.6)",
                            padding: "6px 8px",
                            borderRadius: "6px"
                        }}>
                            ℹ️ Stage-1 hardware: Arduino UNO R3 (M1 thruster + S1 servo active). Full 4-thruster propulsion safely gated until multi-L298N hardware confirmed.
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

function ThrusterSchematic({ pair1, pair2 }) {
    const colorFor = (dir) => (dir === "FORWARD" ? "#4ade80" : dir === "REVERSE" ? "#f87171" : "#475569");
    const arrowFor = (dir) => (dir === "FORWARD" ? "▲" : dir === "REVERSE" ? "▼" : "●");
    const c1 = colorFor(pair1);
    const c2 = colorFor(pair2);
    return (
        <div style={{
            background: "#060b16",
            border: "1px solid rgba(34, 211, 238, 0.14)",
            borderRadius: "10px",
            padding: "8px 12px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexWrap: "wrap"
        }}>
            <span style={{ fontSize: "11px", color: "#94a3b8", fontWeight: 600 }}>
                4-Thruster Pod Status
            </span>
            <svg viewBox="0 0 220 56" style={{ width: "220px", height: "48px", maxWidth: "100%" }} role="img" aria-label={`Pair 1 ${pair1}, Pair 2 ${pair2}`}>
                <rect x="64" y="10" width="92" height="36" rx="14" fill="#0f172a" stroke="#22d3ee" strokeOpacity="0.45" strokeWidth="1.5" />
                <text x="110" y="32" textAnchor="middle" fill="#cbd5e1" fontSize="10" fontWeight="700">VSTY ROV</text>
                <rect x="16" y="8" width="38" height="17" rx="5" fill={`${c1}22`} stroke={c1} strokeWidth="1.4" />
                <text x="35" y="20" textAnchor="middle" fill={c1} fontSize="9" fontWeight="700">{arrowFor(pair1)} M1</text>
                <rect x="16" y="31" width="38" height="17" rx="5" fill={`${c1}22`} stroke={c1} strokeWidth="1.4" />
                <text x="35" y="43" textAnchor="middle" fill={c1} fontSize="9" fontWeight="700">{arrowFor(pair1)} M2</text>
                <rect x="166" y="8" width="38" height="17" rx="5" fill={`${c2}22`} stroke={c2} strokeWidth="1.4" />
                <text x="185" y="20" textAnchor="middle" fill={c2} fontSize="9" fontWeight="700">{arrowFor(pair2)} M3</text>
                <rect x="166" y="31" width="38" height="17" rx="5" fill={`${c2}22`} stroke={c2} strokeWidth="1.4" />
                <text x="185" y="43" textAnchor="middle" fill={c2} fontSize="9" fontWeight="700">{arrowFor(pair2)} M4</text>
            </svg>
            <span style={{ fontSize: "10.5px", fontFamily: "monospace", color: "#cbd5e1" }}>
                P1:<b style={{ color: c1 }}> {pair1}</b> · P2:<b style={{ color: c2 }}> {pair2}</b>
            </span>
        </div>
    );
}

const miniChipBtn = {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    padding: "3px 8px",
    borderRadius: "6px",
    border: "1px solid rgba(56, 189, 248, 0.35)",
    background: "rgba(15, 23, 42, 0.8)",
    color: "#38bdf8",
    fontSize: "11px",
    fontWeight: 600,
    cursor: "pointer"
};

const dPadBtn = {
    background: "linear-gradient(135deg, #1e293b, #0f172a)",
    border: "1px solid rgba(34, 211, 238, 0.3)",
    borderRadius: "10px",
    color: "#22d3ee",
    fontSize: "18px",
    height: "52px",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "0 4px 10px rgba(0,0,0,0.3)",
    transition: "all 0.15s ease",
    userSelect: "none"
};

const actionBtn = (color) => ({
    background: `linear-gradient(135deg, ${color}, ${color}cc)`,
    color: "#ffffff",
    border: "none",
    padding: "10px 14px",
    borderRadius: "10px",
    fontWeight: 700,
    fontSize: "12px",
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px",
    boxShadow: `0 3px 8px ${color}33`,
    transition: "all 0.15s ease"
});
