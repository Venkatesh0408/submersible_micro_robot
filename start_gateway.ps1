# VSTY Camera Gateway Launcher for Windows PowerShell 5.1+
param(
    [string]$CameraIP = "192.168.43.166",
    [string]$Token = $env:VSTY_AUTH_TOKEN
)

$ErrorActionPreference = "Continue"

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "       VSTY Submersible Robot - Camera Gateway            " -ForegroundColor Cyan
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
Write-Host "Target Camera     : " -NoNewline
Write-Host $CameraIP -ForegroundColor Green
Write-Host ""

# 2. Extract clean camera host from IP, host:port, or full URL and check subnet alignment
$camHost = $CameraIP -replace '^https?://', ''
$camHost = ($camHost -split '/')[0]
$camHost = ($camHost -split ':')[0]

$camParts = $camHost -split '\.'
$localParts = $ipDisplay -split '\.'
if ($camParts.Count -eq 4 -and $localParts.Count -eq 4) {
    $camPrefix = ($camParts[0..2]) -join '.'
    $localPrefix = ($localParts[0..2]) -join '.'
    if ($camPrefix -ne $localPrefix -and $camHost -notlike "192.168.4.*") {
        Write-Host "[!] NETWORK MISMATCH DETECTED!" -ForegroundColor Red
        Write-Host "    Your laptop is connected to: '$wifiDisplay' ($ipDisplay)" -ForegroundColor Yellow
        Write-Host "    The camera host is set to  : $camHost" -ForegroundColor Yellow
        Write-Host ""
        Write-Host "    -> Ensure both your laptop and ESP32/phone are connected to the same Wi-Fi / hotspot." -ForegroundColor Cyan
        Write-Host ""
    }
}

# 3. Ensure Token is provided
if (-not $Token) {
    Write-Host "No VSTY_AUTH_TOKEN found in environment." -ForegroundColor Yellow
    $Token = Read-Host "Paste your Operator Gateway Token (from Render dashboard)"
}

if (-not $Token) {
    Write-Host "ERROR: An operator token is required to relay video to Render." -ForegroundColor Red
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

# 5. Run the Python Gateway
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

Write-Host "Connecting to stream: $targetUrl" -ForegroundColor Cyan
Write-Host "Starting gateway relay..." -ForegroundColor Cyan
py -u tools/camera_gateway.py --camera-url "$targetUrl" --token "$Token" --fps 60 --workers 8
