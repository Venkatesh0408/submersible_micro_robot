import { lazy, Suspense, useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { motion } from "framer-motion";
import NotificationListener from "./components/NotificationListener";
import AnimatedBackground from "./components/AnimatedBackground";
import LoadingAnimation from "./components/LoadingAnimation";
import ToastHost from "./components/Toast";
import ConfirmHost from "./components/ConfirmDialog";
import { useAuth } from "./context/AuthContext";

// Single import map: reused for both lazy() and idle prefetch so navigation is instant.
const load = {
  Splash: () => import("./pages/Splash"),
  Welcome: () => import("./pages/Welcome"),
  Login: () => import("./pages/Login"),
  Home: () => import("./pages/Main"),
  About: () => import("./pages/About"),
  AuthCallback: () => import("./pages/AuthCallback"),
  Dashboard: () => import("./pages/Dashboard"),
  RoutePlanner: () => import("./pages/RoutePlanner"),
  ImageAnalysis: () => import("./pages/ImageAnalysis"),
  History: () => import("./pages/History"),
  PhoneCamera: () => import("./pages/PhoneCamera"),
  // NOTE: intentionally NOT in the idle-prefetch list below — three.js must never
  // load until /model is actually opened, so the homepage stays 3D-free.
  ModelViewer: () => import("./pages/ModelViewerPage"),
};

const Splash = lazy(load.Splash);
const Welcome = lazy(load.Welcome);
const Login = lazy(load.Login);
const Home = lazy(load.Home);
const About = lazy(load.About);
const AuthCallback = lazy(load.AuthCallback);
const Dashboard = lazy(load.Dashboard);
const RoutePlanner = lazy(load.RoutePlanner);
const ImageAnalysis = lazy(load.ImageAnalysis);
const History = lazy(load.History);
const PhoneCamera = lazy(load.PhoneCamera);
const ModelViewerPage = lazy(load.ModelViewer);

const ProtectedRoute = ({ children }) => {
  const { isAuthed, loading } = useAuth();
  if (loading) return <LoadingAnimation />;
  if (!isAuthed) {
    return <Navigate to="/login" replace />;
  }
  return children;
};

// Instant navigation with keep-alive for active workspace pages (/dashboard,
// /route-planner, /image-analysis) so live streams, auto-capture timers,
// sensor sparklines, and user settings keep running when switching pages.
const KEEP_ALIVE_PATHS = new Set(["/dashboard", "/route-planner", "/image-analysis"]);

function AnimatedRoutes() {
  const location = useLocation();
  const { isAuthed, loading } = useAuth();
  const path = location.pathname;

  const [visited, setVisited] = useState({
    dashboard: false,
    routePlanner: false,
    imageAnalysis: false,
  });

  useEffect(() => {
    if (!isAuthed) {
      setVisited({ dashboard: false, routePlanner: false, imageAnalysis: false });
      return;
    }
    setVisited((prev) => {
      const next = {
        dashboard: prev.dashboard || path === "/dashboard",
        routePlanner: prev.routePlanner || path === "/route-planner",
        imageAnalysis: prev.imageAnalysis || path === "/image-analysis",
      };
      if (
        next.dashboard === prev.dashboard &&
        next.routePlanner === prev.routePlanner &&
        next.imageAnalysis === prev.imageAnalysis
      ) {
        return prev;
      }
      return next;
    });
  }, [isAuthed, path]);

  // Notify maps/charts/layout observers when a kept-alive page becomes visible again.
  useEffect(() => {
    if (KEEP_ALIVE_PATHS.has(path)) {
      const id = setTimeout(() => window.dispatchEvent(new Event("resize")), 40);
      return () => clearTimeout(id);
    }
  }, [path]);

  const isKeepAliveRoute = KEEP_ALIVE_PATHS.has(path);
  const showDashboard = visited.dashboard || (isAuthed && path === "/dashboard");
  const showRoutePlanner = visited.routePlanner || (isAuthed && path === "/route-planner");
  const showImageAnalysis = visited.imageAnalysis || (isAuthed && path === "/image-analysis");

  return (
    <>
      {isAuthed && !loading && (
        <Suspense fallback={<LoadingAnimation />}>
          {showDashboard && (
            <div style={{ display: path === "/dashboard" ? "block" : "none" }} aria-hidden={path !== "/dashboard"}>
              <Dashboard />
            </div>
          )}
          {showRoutePlanner && (
            <div style={{ display: path === "/route-planner" ? "block" : "none" }} aria-hidden={path !== "/route-planner"}>
              <RoutePlanner />
            </div>
          )}
          {showImageAnalysis && (
            <div style={{ display: path === "/image-analysis" ? "block" : "none" }} aria-hidden={path !== "/image-analysis"}>
              <ImageAnalysis />
            </div>
          )}
        </Suspense>
      )}

      {!isKeepAliveRoute ? (
        <motion.div key={path} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18, ease: "easeOut" }}>
          <Suspense fallback={<LoadingAnimation />}>
            <Routes location={location}>
              <Route path="/" element={<Splash />} />
              <Route path="/home" element={<Home />} />
              <Route path="/main" element={<Navigate to="/home" replace />} />
              <Route path="/about" element={<About />} />
              <Route path="/auth/callback" element={<AuthCallback />} />
              <Route path="/welcome" element={<Welcome />} />
              <Route path="/login" element={<Login />} />
              <Route path="/model" element={<ModelViewerPage />} />
              <Route path="/assembly" element={<Navigate to="/model" replace />} />
              <Route path="/3d" element={<Navigate to="/model" replace />} />

              {/* Protected non-keep-alive routes */}
              <Route path="/history" element={<ProtectedRoute><History /></ProtectedRoute>} />
              <Route path="/phone-cam" element={<ProtectedRoute><PhoneCamera /></ProtectedRoute>} />

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </motion.div>
      ) : (
        !loading && !isAuthed && <Navigate to="/login" replace />
      )}
    </>
  );
}

function App() {
  // Warm the route chunks once the app is idle so clicking a nav link never waits
  // on a download — navigation feels instant.
  useEffect(() => {
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 1500));
    const id = idle(() => {
      // NOTE: ModelViewer is deliberately excluded — it pulls in three.js (RobotViewer),
      // and we must not load 3D code from the public Home page. It loads on demand.
      load.Home(); load.Login(); load.Dashboard();
      load.RoutePlanner(); load.History(); load.About(); load.ImageAnalysis();
    });
    return () => window.cancelIdleCallback && window.cancelIdleCallback(id);
  }, []);

  return (
    <BrowserRouter>
      <AnimatedBackground />
      <NotificationListener />
      <ToastHost />
      <ConfirmHost />
      <AnimatedRoutes />
    </BrowserRouter>
  );
}

export default App;
