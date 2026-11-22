# VSTY High-Speed Live Video Streaming Quick Reference

This guide summarizes the exact setup to achieve **40–60 FPS live video streaming** from either your **Phone (IP Webcam)** or your **ESP32-CAM** to the Render Mission Control dashboard once connected to a high-speed network.

---

## 1. Cloud Dashboard & Token
* **Live Dashboard URL:** [https://submersible-micro-robot.onrender.com/dashboard](https://submersible-micro-robot.onrender.com/dashboard)
* **Get Active Token:** Log into the dashboard and click the green/cyan button: **`Copy Gateway Token`**.

---

## 2. Phone Camera Setup (IP Webcam App)
For smooth 40–60 FPS video, adjust these 3 settings in the **IP Webcam** app on your phone:
1. **Video Preferences $\rightarrow$ Video Resolution:** Set to **`640x480` (VGA)** or **`800x480`**.
2. **Quality:** Set to **`35%`** or **`40%`** *(avoids oversized frames)*.
3. **FPS Limit:** Set to **`60`** (or `0` for unlimited).
4. Tap **"Start Server"** and check the IP shown on screen (e.g., `http://10.31.142.33:8080`).

---

## 3. High-Speed 60 FPS Relay Command (PowerShell)

Open **Windows PowerShell** on your laptop and run:

```powershell
cd "C:\Users\venka\Projects\submersible_micro_robot"
py tools/camera_gateway.py --camera-url "http://<PHONE_IP>:8080/video" --token "<PASTE_COPIED_TOKEN>" --fps 60 --workers 8
```

*(Or use the 1-click launcher)*:
```powershell
cd "C:\Users\venka\Projects\submersible_micro_robot"
.\start_gateway.ps1 -CameraIP "http://<PHONE_IP>:8080/video"
```

---

## 4. Hardware ESP32-CAM Setup
* **Firmware Location:** `firmware/vsty_esp32_cam/vsty_esp32_cam.ino`
* **Arduino Board Settings:**
  * Board: `AI Thinker ESP32-CAM`
  * Partition Scheme: `Huge APP (3MB No OTA/1MB SPIFFS)`
  * PSRAM: `Enabled` (for hardware double-buffering)
* **Stream Endpoint:** `http://<ESP32_IP>:81/stream`
* **Relay Command for ESP32:**
  ```powershell
  py tools/camera_gateway.py --camera-url "http://<ESP32_IP>:81/stream" --token "<TOKEN>" --fps 60 --workers 8
  ```
