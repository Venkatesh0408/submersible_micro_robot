#!/usr/bin/env python3
"""VSTY high-performance camera gateway: pull ESP32-CAM or phone IP webcam MJPEG locally and relay JPEG frames to Render with multi-threaded pipelining."""

import argparse
import json
import os
import queue
import socket
import sys
import threading
import time
from urllib.parse import urlparse

try:
    import requests
    HAVE_REQUESTS = True
except ImportError:
    import urllib.request
    import urllib.error
    HAVE_REQUESTS = False

DEFAULT_SERVER = "https://submersible-micro-robot.onrender.com"
DEFAULT_CAMERA = "http://192.168.4.1:81/stream"
MAX_FRAME_BYTES = 512 * 1024
SENSOR_PROBE_PATHS = ("/data", "/sensors", "/status", "/")
SENSOR_MAX_BODY_CHARS = 16384


def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def parse_args():
    parser = argparse.ArgumentParser(description="Relay ESP32-CAM MJPEG, NodeMCU motor commands, and Sensor ESP readings between local LAN/AP and Render.")
    parser.add_argument("--camera-url", default=DEFAULT_CAMERA, help="Local ESP32-CAM / Phone MJPEG URL (e.g. http://10.31.142.33:8080/video)")
    parser.add_argument("--motor-url", default="", help="Optional NodeMCU motor controller base URL (e.g. http://192.168.4.1)")
    parser.add_argument("--sensor-url", default="", help="Optional Sensor ESP base URL (e.g. http://10.89.228.84)")
    parser.add_argument("--sensor-path", default="", help="Optional Sensor ESP endpoint path (e.g. /data or /). Auto-probes when omitted.")
    parser.add_argument("--sensor-interval", type=float, default=1.5, help="Sensor polling interval in seconds (default: 1.5)")
    parser.add_argument("--no-camera", action="store_true", help="Run motor/sensor relay without connecting to a camera stream")
    parser.add_argument("--no-motors", action="store_true", help="Disable motor relay even if --motor-url is passed")
    parser.add_argument("--server-url", default=DEFAULT_SERVER, help="VSTY Render server base URL")
    parser.add_argument("--token", default=None, help="VSTY operator authentication token (or set VSTY_AUTH_TOKEN)")
    parser.add_argument("--fps", type=float, default=60.0, help="Target upload frame rate (default: 60; server safety ceiling: 60)")
    parser.add_argument("--workers", type=int, default=8, help="Number of parallel upload workers to defeat network latency (default: 8)")
    parser.add_argument("--max-frame-bytes", type=int, default=MAX_FRAME_BYTES)
    return parser.parse_args()


def extract_frames(stream_iterator, max_frame_bytes):
    pending = bytearray()
    for chunk in stream_iterator:
        if not chunk:
            continue
        pending.extend(chunk)
        while True:
            start = pending.find(b"\xff\xd8")
            if start < 0:
                if len(pending) > 1:
                    del pending[:-1]
                break
            if start:
                del pending[:start]
            end = pending.find(b"\xff\xd9", 2)
            if end < 0:
                if len(pending) > max_frame_bytes:
                    pending.clear()
                break
            frame = bytes(pending[: end + 2])
            del pending[: end + 2]
            if len(frame) <= max_frame_bytes:
                yield frame


def open_urllib_stream(camera_url, timeout=10):
    req = urllib.request.Request(camera_url, headers={"Accept": "*/*", "Connection": "keep-alive"})
    camera = urllib.request.urlopen(req, timeout=timeout)
    content_type = camera.headers.get("Content-Type", "")
    if "multipart" not in content_type.lower() and "image" not in content_type.lower():
        camera.close()
        raise RuntimeError("Unexpected camera content type: " + content_type)
    return camera


def iter_camera_chunks(camera):
    try:
        while True:
            chunk = camera.read(8192)
            if not chunk:
                break
            yield chunk
    finally:
        try:
            camera.close()
        except Exception:
            pass


def upload_worker(worker_id, upload_url, token, frame_queue, stats, stop_event):
    """Worker thread that continuously uploads frames to Render using persistent HTTP Keep-Alive."""
    if HAVE_REQUESTS:
        session = requests.Session()
        session.headers.update({
            "Authorization": "Bearer " + token,
            "Content-Type": "image/jpeg",
            "Accept": "application/json",
            "Connection": "keep-alive",
        })
    else:
        session = None

    while not stop_event.is_set():
        try:
            frame = frame_queue.get(timeout=0.2)
        except queue.Empty:
            continue

        try:
            if HAVE_REQUESTS:
                resp = session.post(upload_url, data=frame, timeout=(3, 5))
                status = resp.status_code
            else:
                req = urllib.request.Request(
                    upload_url,
                    data=frame,
                    headers={
                        "Authorization": "Bearer " + token,
                        "Content-Type": "image/jpeg",
                        "Accept": "application/json",
                    },
                    method="POST"
                )
                try:
                    with urllib.request.urlopen(req, timeout=5) as r:
                        status = r.status
                except urllib.error.HTTPError as err:
                    status = err.code

            if status == 202:
                with stats["lock"]:
                    stats["sent"] += 1
                    stats["bytes"] += len(frame)
                    stats["recent_sent"] += 1
                    stats["recent_bytes"] += len(frame)
            elif status == 401:
                with stats["lock"]:
                    stats["fatal_code"] = 3
                    stats["fatal_error"] = "ERROR: Render rejected the login token (HTTP 401). Sign in again and refresh the token."
                stop_event.set()
            elif status == 403:
                with stats["lock"]:
                    stats["fatal_code"] = 3
                    stats["fatal_error"] = "ERROR: This login does not have operator/admin access to the camera relay (HTTP 403)."
                stop_event.set()
            elif status == 413:
                with stats["lock"]:
                    stats["fatal_code"] = 4
                    stats["fatal_error"] = "ERROR: Frame too large (HTTP 413). Lower resolution or JPEG quality."
                stop_event.set()
            elif status == 429:
                time.sleep(0.01)
        except Exception:
            pass
        finally:
            frame_queue.task_done()


def relay_frames(stream_iter, frame_interval, frame_queue, stats, stop_event, max_frame_bytes):
    """Consume MJPEG frames, enqueue latest frame with bounded latency, and print periodic stats."""
    last_upload = 0.0
    last_report = time.monotonic()

    for frame in extract_frames(stream_iter, max_frame_bytes):
        if stop_event.is_set():
            break

        now = time.monotonic()
        wait = frame_interval - (now - last_upload)
        if wait > 0:
            time.sleep(wait)
        last_upload = time.monotonic()

        # Enqueue latest frame; drop oldest buffered frame if full to keep latency minimal.
        try:
            frame_queue.put_nowait(frame)
        except queue.Full:
            try:
                frame_queue.get_nowait()
                frame_queue.task_done()
            except queue.Empty:
                pass
            try:
                frame_queue.put_nowait(frame)
            except queue.Full:
                pass

        if now - last_report >= 1.5:
            elapsed = now - last_report
            with stats["lock"]:
                r_sent = stats["recent_sent"]
                r_bytes = stats["recent_bytes"]
                stats["recent_sent"] = 0
                stats["recent_bytes"] = 0
            fps_meas = r_sent / elapsed if elapsed > 0 else 0
            avg_kb = (r_bytes / r_sent / 1024) if r_sent > 0 else 0
            print(f"Relaying: {fps_meas:4.1f} FPS | avg frame: {avg_kb:5.1f} KB | queue: {frame_queue.qsize()}")
            last_report = now


def _http_json(session, url, method="GET", headers=None, payload=None, timeout=5):
    """Send an HTTP GET/POST JSON request using requests if available, else urllib."""
    req_headers = dict(headers or {})
    body_bytes = None
    if payload is not None:
        body_bytes = json.dumps(payload).encode("utf-8")
        req_headers["Content-Type"] = "application/json"

    if HAVE_REQUESTS and session is not None:
        connect_t = min(3.0, float(timeout))
        resp = session.request(method, url, headers=req_headers, data=body_bytes, timeout=(connect_t, float(timeout)))
        data = None
        try:
            data = resp.json()
        except Exception:
            data = None
        return resp.status_code, resp.text, data

    req = urllib.request.Request(url, data=body_bytes, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            text = r.read().decode("utf-8", errors="replace")
            try:
                data = json.loads(text)
            except Exception:
                data = None
            return r.status, text, data
    except urllib.error.HTTPError as err:
        text = ""
        try:
            text = err.read().decode("utf-8", errors="replace")
        except Exception:
            pass
        return err.code, text, None


def _dispatch_local_motor(session, motor_base, path, fallback_paths):
    """Forward a motor command path to the local NodeMCU ESP8266 over HTTP."""
    status, text, _ = _http_json(session, motor_base + path, method="GET", timeout=1.5)
    if 200 <= status < 300:
        return True, (text or "").strip() or path, None
    if status == 404 and fallback_paths:
        for sub_path in fallback_paths:
            sub_status, sub_text, _ = _http_json(session, motor_base + sub_path, method="GET", timeout=1.5)
            if not (200 <= sub_status < 300):
                return False, None, f"Fallback route {sub_path} returned HTTP {sub_status}"
        return True, "Executed differential motor turn", None
    return False, None, f"NodeMCU returned HTTP {status}"


def motor_relay_worker(server_base, token, motor_base, stats, stop_event):
    """Poll Render for queued NodeMCU motor commands and forward them to local http://192.168.4.1."""
    poll_url = server_base + "/api/motors/relay/poll"
    ack_url = server_base + "/api/motors/relay/ack"
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}

    cloud_session = requests.Session() if HAVE_REQUESTS else None
    local_session = requests.Session() if HAVE_REQUESTS else None
    warned_target_mismatch = False

    while not stop_event.is_set():
        try:
            status, _, data = _http_json(cloud_session, poll_url, method="GET", headers=headers, timeout=4)
            if status in (401, 403):
                with stats["lock"]:
                    stats["fatal_code"] = 3
                    stats["fatal_error"] = f"ERROR: Render rejected motor relay token (HTTP {status}). Sign in again."
                stop_event.set()
                return
            if status == 200 and isinstance(data, dict):
                remote_target = (data.get("targetUrl") or "").rstrip("/")
                if remote_target and remote_target != motor_base and not warned_target_mismatch:
                    warned_target_mismatch = True
                    print(f"[MOTOR] NOTE: Dashboard target is {remote_target}, gateway is forwarding to {motor_base}.")
                for cmd in data.get("commands") or []:
                    seq = cmd.get("seq")
                    path = cmd.get("path") or ""
                    fallback_paths = cmd.get("fallbackPaths") or []
                    if not seq or not path:
                        continue
                    try:
                        ok, resp_text, err_msg = _dispatch_local_motor(local_session, motor_base, path, fallback_paths)
                    except Exception as exc:
                        ok, resp_text, err_msg = False, None, str(exc)

                    ack_payload = {"seq": seq, "success": ok, "responseText": resp_text, "error": err_msg}
                    _http_json(cloud_session, ack_url, method="POST", headers=headers, payload=ack_payload, timeout=4)
                    label = resp_text if ok else f"FAILED ({err_msg})"
                    print(f"[MOTOR] {cmd.get('command', path)} -> {label}")
        except Exception:
            pass
        stop_event.wait(0.25)


def _http_raw_get(session, url, timeout=2.0):
    """Fetch raw HTTP text, content-type, status code, and RTT in ms."""
    start = time.monotonic()
    if HAVE_REQUESTS and session is not None:
        resp = session.get(url, headers={"Accept": "application/json, text/plain, text/html, */*"}, timeout=(min(1.8, float(timeout)), float(timeout)))
        latency_ms = int((time.monotonic() - start) * 1000)
        return resp.status_code, resp.headers.get("Content-Type", ""), resp.text[:SENSOR_MAX_BODY_CHARS], latency_ms

    req = urllib.request.Request(url, headers={"Accept": "application/json, text/plain, text/html, */*"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read(SENSOR_MAX_BODY_CHARS).decode("utf-8", errors="replace")
            latency_ms = int((time.monotonic() - start) * 1000)
            return r.status, r.headers.get("Content-Type", ""), body, latency_ms
    except urllib.error.HTTPError as err:
        body = ""
        try:
            body = err.read(SENSOR_MAX_BODY_CHARS).decode("utf-8", errors="replace")
        except Exception:
            pass
        latency_ms = int((time.monotonic() - start) * 1000)
        return err.code, "", body, latency_ms


def sensor_relay_worker(server_base, token, sensor_base, sensor_path, interval, stats, stop_event):
    """Poll local Sensor ESP (e.g. http://10.89.228.84) and push raw readings to Render."""
    push_url = server_base + "/api/sensors/live/relay/push"
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
    cloud_session = requests.Session() if HAVE_REQUESTS else None
    local_session = requests.Session() if HAVE_REQUESTS else None
    resolved_path = sensor_path if sensor_path else ""
    last_log = 0.0

    while not stop_event.is_set():
        candidates = []
        if sensor_path:
            candidates.append(sensor_path)
        else:
            if resolved_path:
                candidates.append(resolved_path)
            for p in SENSOR_PROBE_PATHS:
                if p not in candidates:
                    candidates.append(p)

        payload = None
        last_err = None
        for path in candidates:
            try:
                status, ctype, text, latency_ms = _http_raw_get(local_session, sensor_base + path, timeout=2.0)
                if 200 <= status < 300:
                    resolved_path = path
                    payload = {
                        "rawBody": text,
                        "contentType": ctype[:128],
                        "sourcePath": path,
                        "httpStatus": status,
                        "latencyMs": latency_ms,
                    }
                    break
                last_err = f"Sensor ESP returned HTTP {status} on {path}"
            except Exception as exc:
                last_err = str(exc)
                break

        if payload is None:
            payload = {
                "rawBody": "",
                "sourcePath": resolved_path or "/",
                "error": last_err or "Sensor ESP unreachable",
            }

        try:
            p_status, _, p_data = _http_json(cloud_session, push_url, method="POST", headers=headers, payload=payload, timeout=4)
            if p_status in (401, 403):
                with stats["lock"]:
                    stats["fatal_code"] = 3
                    stats["fatal_error"] = f"ERROR: Render rejected sensor relay token (HTTP {p_status}). Sign in again."
                stop_event.set()
                return
            now = time.monotonic()
            if now - last_log >= 5.0:
                last_log = now
                if "error" in payload:
                    print(f"[SENSOR] OFFLINE ({payload['error']})")
                else:
                    rcount = p_data.get("readingCount", 0) if isinstance(p_data, dict) else 0
                    print(f"[SENSOR] OK {sensor_base}{payload['sourcePath']} ({payload['latencyMs']}ms, {rcount} readings)")
        except Exception:
            pass

        stop_event.wait(interval)


def _ipv4_prefix(host):
    parts = (host or "").split(".")
    if len(parts) == 4 and all(p.isdigit() for p in parts):
        return ".".join(parts[:3])
    return ""


def print_subnet_warnings(local_ip, cam_host, motor_host, sensor_host):
    local_prefix = _ipv4_prefix(local_ip)
    motor_prefix = _ipv4_prefix(motor_host)
    sensor_prefix = _ipv4_prefix(sensor_host)

    if motor_prefix and sensor_prefix and motor_prefix != sensor_prefix:
        print("=" * 65)
        print("[!] DUAL-SUBNET CONFLICT: Motor & Sensor ESPs are on different networks!")
        print(f"    Motor ESP  : {motor_host} ({motor_prefix}.x)")
        print(f"    Sensor ESP : {sensor_host} ({sensor_prefix}.x)")
        print("    A single laptop Wi-Fi radio cannot reach both simultaneously.")
        print("    Fix: Put all ESPs on the same hotspot (Option A: USE_STATION_WIFI=true)")
        print("         or use a second USB Wi-Fi / Ethernet adapter (Option B).")
        print("=" * 65 + "\n")

    for label, host in (("Camera", cam_host), ("Motor", motor_host), ("Sensor", sensor_host)):
        if not host or host in ("127.0.0.1", "localhost"):
            continue
        prefix = _ipv4_prefix(host)
        if prefix and local_prefix and prefix != local_prefix and not host.startswith("192.168.4."):
            print("=" * 65)
            print(f"[!] WARNING: Wi-Fi Subnet Mismatch for {label} ESP!")
            print(f"    Laptop IP : {local_ip}")
            print(f"    {label} IP : {host}")
            print("    Ensure your laptop and ESP device are on the same Wi-Fi / hotspot.")
            print("=" * 65 + "\n")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(line_buffering=True)
        except Exception:
            pass

    args = parse_args()
    token = (args.token or os.environ.get("VSTY_AUTH_TOKEN", "")).strip()
    if not token:
        print("ERROR: Set VSTY_AUTH_TOKEN or pass --token <your_token>.")
        print("Tip: Click 'Copy Gateway Token' on your Render dashboard to get it.")
        return 2

    if not args.no_camera and (args.fps <= 0 or args.fps > 60):
        print("ERROR: --fps must be greater than 0 and no more than 60.")
        return 2

    if args.sensor_interval < 0.5 or args.sensor_interval > 30:
        print("ERROR: --sensor-interval must be between 0.5 and 30 seconds.")
        return 2

    motor_base = ""
    motor_host = ""
    if args.motor_url and not args.no_motors:
        m_parsed = urlparse(args.motor_url.strip())
        if m_parsed.scheme not in ("http", "https") or not m_parsed.hostname:
            print("ERROR: --motor-url must be a valid http:// or https:// URL (e.g. http://192.168.4.1).")
            return 2
        motor_base = f"{m_parsed.scheme}://{m_parsed.netloc}".rstrip("/")
        motor_host = m_parsed.hostname or ""

    sensor_base = ""
    sensor_host = ""
    sensor_path = args.sensor_path.strip()
    if args.sensor_url:
        s_parsed = urlparse(args.sensor_url.strip())
        if s_parsed.scheme not in ("http", "https") or not s_parsed.hostname:
            print("ERROR: --sensor-url must be a valid http:// or https:// URL (e.g. http://10.89.228.84).")
            return 2
        sensor_base = f"{s_parsed.scheme}://{s_parsed.netloc}".rstrip("/")
        sensor_host = s_parsed.hostname or ""
        if not sensor_path and s_parsed.path and s_parsed.path != "/":
            sensor_path = s_parsed.path
    if sensor_path and not sensor_path.startswith("/"):
        sensor_path = "/" + sensor_path

    if args.no_camera and not motor_base and not sensor_base:
        print("ERROR: --no-camera requires --motor-url and/or --sensor-url.")
        return 2

    parsed = urlparse(args.camera_url)
    if not args.no_camera and (parsed.scheme not in ("http", "https") or not parsed.hostname):
        print("ERROR: --camera-url must be a valid http:// or https:// URL.")
        return 2

    server = args.server_url.rstrip("/")
    upload_url = server + "/api/camera/relay/frame"
    frame_interval = 1.0 / args.fps

    local_ip = get_local_ip()
    cam_host = "" if args.no_camera else (parsed.hostname or "")

    print("=" * 65)
    print("      VSTY Hardware Gateway (Laptop -> Render Cloud Relay)       ")
    print("=" * 65)
    print("Laptop IP  : " + local_ip)
    if not args.no_camera:
        print("Camera URL : " + args.camera_url)
    if motor_base:
        print("Motor URL  : " + motor_base + " (NodeMCU L298N Relay Active)")
    if sensor_base:
        print("Sensor URL : " + sensor_base + (sensor_path or " (auto-probe)") + f" (every {args.sensor_interval:.1f}s)")
    print("Render URL : " + server)
    if not args.no_camera:
        print("Target FPS : " + str(args.fps) + " FPS (server ceiling: 60)")
        print("Workers    : " + str(args.workers) + " parallel upload threads (anti-latency pipeline)")
    if HAVE_REQUESTS:
        print("Engine     : requests (high-performance keep-alive connection pool)")
    else:
        print("Engine     : Python standard library (urllib)")
    print("Press Ctrl+C to stop.\n")

    print_subnet_warnings(local_ip, cam_host, motor_host, sensor_host)

    # Shared thread-safe queue and statistics
    frame_queue = queue.Queue(maxsize=12)
    stats = {
        "lock": threading.Lock(),
        "sent": 0,
        "bytes": 0,
        "recent_sent": 0,
        "recent_bytes": 0,
        "fatal_error": None,
        "fatal_code": 0,
    }
    stop_event = threading.Event()

    if motor_base:
        motor_thread = threading.Thread(
            target=motor_relay_worker,
            args=(server, token, motor_base, stats, stop_event),
            daemon=True,
        )
        motor_thread.start()

    if sensor_base:
        sensor_thread = threading.Thread(
            target=sensor_relay_worker,
            args=(server, token, sensor_base, sensor_path, args.sensor_interval, stats, stop_event),
            daemon=True,
        )
        sensor_thread.start()

    if args.no_camera:
        try:
            while not stop_event.is_set():
                time.sleep(0.5)
        except KeyboardInterrupt:
            stop_event.set()
            print("\nHardware relay stopped.")
            return 0
        with stats["lock"]:
            fatal_error = stats["fatal_error"]
            fatal_code = stats["fatal_code"]
        if fatal_error:
            print(fatal_error)
            return fatal_code or 1
        return 0

    # Launch camera upload worker threads
    workers = []
    for wid in range(args.workers):
        t = threading.Thread(
            target=upload_worker,
            args=(wid, upload_url, token, frame_queue, stats, stop_event),
            daemon=True
        )
        t.start()
        workers.append(t)

    session = requests.Session() if HAVE_REQUESTS else None
    if session:
        session.headers.update({"Accept": "*/*", "Connection": "keep-alive"})

    while not stop_event.is_set():
        try:
            print("Connecting to camera stream: " + args.camera_url + " ...")
            if HAVE_REQUESTS:
                with session.get(args.camera_url, stream=True, timeout=(5, 20)) as camera:
                    camera.raise_for_status()
                    content_type = camera.headers.get("Content-Type", "")
                    if "multipart" not in content_type.lower() and "image" not in content_type.lower():
                        raise RuntimeError("Unexpected camera content type: " + content_type)
                    print("Camera connected! Streaming at high FPS to Render...")
                    relay_frames(
                        camera.iter_content(chunk_size=8192),
                        frame_interval,
                        frame_queue,
                        stats,
                        stop_event,
                        args.max_frame_bytes,
                    )
            else:
                camera = open_urllib_stream(args.camera_url, timeout=10)
                print("Camera connected! Streaming at high FPS to Render...")
                relay_frames(
                    iter_camera_chunks(camera),
                    frame_interval,
                    frame_queue,
                    stats,
                    stop_event,
                    args.max_frame_bytes,
                )

            if stop_event.is_set():
                break
            print("Camera stream ended. Reconnecting in 2 seconds...")
        except KeyboardInterrupt:
            stop_event.set()
            with stats["lock"]:
                total = stats["sent"]
            print(f"\nGateway stopped. Total frames relayed: {total}")
            return 0
        except Exception as exc:
            print("Connection error: " + str(exc))
            err_str = str(exc).lower()
            if "10061" in err_str:
                print("-> Hint: Phone camera server is stopped or asleep. Re-open IP Webcam and tap 'Start server'.")
            elif "10051" in err_str or "unreachable" in err_str:
                print("-> Hint: Network unreachable. Make sure laptop and camera are on the same Wi-Fi.")
            elif "timed out" in err_str:
                print("-> Hint: Stream timed out. Ensure the phone/ESP32 is awake and streaming.")
        stop_event.wait(2)

    with stats["lock"]:
        fatal_error = stats["fatal_error"]
        fatal_code = stats["fatal_code"]
    if fatal_error:
        print(fatal_error)
        return fatal_code or 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
