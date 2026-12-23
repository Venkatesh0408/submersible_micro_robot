# VSTY Camera, Motor & Sensor Gateway Launcher for Windows PowerShell 5.1+
param(
    [string]$CameraIP = "192.168.43.166",
    [string]$MotorIP = "",
    [string]$SensorIP = "",
    [string]$SensorPath = "",
    [switch]$MotorsOnly,
    [switch]$SensorsOnly,
    [string]$Token = $env:VSTY_AUTH_TOKEN
)

$ErrorActionPreference = "Continue"

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "   VSTY Submersible Robot - Unified Hardware Gateway      " -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Inspect local network
$wifiSSID = (netsh wlan show interfaces | Select-String "^\s*SSID\s*:\s*(.+)" | ForEach-Object { $_.Matches.Groups[1].Value.Trim() } | Select-Object -First 1)
$localIP = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } | Select-Object -ExpandProperty IPAddress -First 1)

$wifiDisplay = if ($wifiSSID) { $wifiSSID } else { "Unknown" }
$ipDisplay = if ($localIP) { $localIP } else { "Unknown" }

Write-Host "Laptop Wi-Fi SSID : " -NoNewline
Write-Host $wifiDisplay -ForegroundColor Green
Write-Host "Laptop IPv4       : " -NoNewline
Write-Host $ipDisplay -ForegroundColor Green
if (-not $MotorsOnly -and -not $SensorsOnly) {
    Write-Host "Target Camera     : " -NoNewline
    Write-Host $CameraIP -ForegroundColor Green
}
if ($MotorIP -or $MotorsOnly) {
    Write-Host "Target Motor ESP  : " -NoNewline
    Write-Host $(if ($MotorIP) { $MotorIP } else { "192.168.4.1" }) -ForegroundColor Green
}
if ($SensorIP -or $SensorsOnly) {
    Write-Host "Target Sensor ESP : " -NoNewline
    Write-Host $(if ($SensorIP) { $SensorIP } else { "10.89.228.84" }) -ForegroundColor Green
}
Write-Host ""

function Get-CleanHost([string]$raw) {
    if (-not $raw) { return "" }
    $h = $raw -replace '^https?://', ''
    $h = ($h -split '/')[0]
    $h = ($h -split ':')[0]
    return $h
}

function Get-Prefix([string]$ip) {
    $parts = $ip -split '\.'
    if ($parts.Count -eq 4) { return ($parts[0..2]) -join '.' }
    return ""
}

# 2. Check subnet alignment across laptop, camera, motor, and sensor
$resolvedMotorHost = if ($MotorIP -or $MotorsOnly) { Get-CleanHost $(if ($MotorIP) { $MotorIP } else { "192.168.4.1" }) } else { "" }
$resolvedSensorHost = if ($SensorIP -or $SensorsOnly) { Get-CleanHost $(if ($SensorIP) { $SensorIP } else { "10.89.228.84" }) } else { "" }
$resolvedCamHost = if (-not $MotorsOnly -and -not $SensorsOnly) { Get-CleanHost $CameraIP } else { "" }
$localPrefix = Get-Prefix $ipDisplay
$motorPrefix = Get-Prefix $resolvedMotorHost
$sensorPrefix = Get-Prefix $resolvedSensorHost

if ($motorPrefix -and $sensorPrefix -and ($motorPrefix -ne $sensorPrefix)) {
    Write-Host "[!] DUAL-SUBNET CONFLICT DETECTED!" -ForegroundColor Red
    Write-Host "    Motor ESP  : $resolvedMotorHost ($motorPrefix.x)" -ForegroundColor Yellow
    Write-Host "    Sensor ESP : $resolvedSensorHost ($sensorPrefix.x)" -ForegroundColor Yellow
    Write-Host "    -> Put both ESPs on the same hotspot (USE_STATION_WIFI=true) or use a second adapter." -ForegroundColor Cyan
    Write-Host ""
}

foreach ($entry in @(
    @{ Label = "Camera"; Host = $resolvedCamHost },
    @{ Label = "Motor"; Host = $resolvedMotorHost },
    @{ Label = "Sensor"; Host = $resolvedSensorHost }
)) {
    if (-not $entry.Host) { continue }
    $p = Get-Prefix $entry.Host
    if ($p -and $localPrefix -and ($p -ne $localPrefix) -and ($entry.Host -notlike "192.168.4.*")) {
        Write-Host "[!] NETWORK MISMATCH ($($entry.Label) ESP)!" -ForegroundColor Red
        Write-Host "    Laptop : '$wifiDisplay' ($ipDisplay)" -ForegroundColor Yellow
        Write-Host "    Target : $($entry.Host)" -ForegroundColor Yellow
        Write-Host ""
    }
}

# 3. Ensure Token is provided
if (-not $Token) {
    Write-Host "No VSTY_AUTH_TOKEN found in environment." -ForegroundColor Yellow
    $Token = Read-Host "Paste your Operator Gateway Token (from Render dashboard)"
}

if (-not $Token) {
    Write-Host "ERROR: An operator token is required to relay hardware to Render." -ForegroundColor Red
    Write-Host "Log into https://submersible-micro-robot.onrender.com/dashboard and click 'Copy Gateway Token'." -ForegroundColor Yellow
    exit 1
}

# 4. Resolve Target Stream URL
if ($CameraIP -like "http*") {
    $targetUrl = $CameraIP
} elseif ($CameraIP -like "*:*") {
    $targetUrl = "http://$CameraIP"
} else {
    $targetUrl = "http://${CameraIP}:81/stream"
}

# 5. Build Arguments & Run Unified Python Gateway
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

$gatewayArgs = @("-u", "tools/camera_gateway.py", "--token", $Token)
if ($MotorsOnly -or $SensorsOnly) {
    $gatewayArgs += "--no-camera"
    if ($MotorsOnly -and -not $MotorIP) {
        $MotorIP = "192.168.4.1"
    }
    if ($SensorsOnly -and -not $SensorIP) {
        $SensorIP = "10.89.228.84"
    }
} else {
    Write-Host "Connecting to stream: $targetUrl" -ForegroundColor Cyan
    $gatewayArgs += @("--camera-url", $targetUrl, "--fps", "60", "--workers", "8")
}

if ($MotorIP) {
    $motorUrl = if ($MotorIP -like "http*") { $MotorIP } else { "http://$MotorIP" }
    Write-Host "Relaying motors to  : $motorUrl" -ForegroundColor Cyan
    $gatewayArgs += @("--motor-url", $motorUrl)
}

if ($SensorIP) {
    $sensorUrl = if ($SensorIP -like "http*") { $SensorIP } else { "http://$SensorIP" }
    Write-Host "Relaying sensors    : $sensorUrl$SensorPath" -ForegroundColor Cyan
    $gatewayArgs += @("--sensor-url", $sensorUrl)
    if ($SensorPath) {
        $gatewayArgs += @("--sensor-path", $SensorPath)
    }
}

Write-Host "Starting gateway relay..." -ForegroundColor Cyan
& py @gatewayArgs
