# Run on this PC what the Pi ran: NVR gateway (it starts/stops the per-camera AI as the website asks) + tunnel.
# Usage: powershell -ExecutionPolicy Bypass -File pcedge\start.ps1     (Ctrl+C stops everything)
$ErrorActionPreference = "Stop"
$PC = $PSScriptRoot
$R = Split-Path $PC -Parent
$py = Join-Path $R "cabin\.venv\Scripts\python.exe"
if (-not (Test-Path (Join-Path $PC "nvr.yaml"))) { throw "run  $py pcedge\setup_pc.py  first" }

# cloudflared quick tunnel: gives the website a public https address for the live video
$cf = Join-Path $PC "bin\cloudflared.exe"
if (-not (Test-Path $cf)) {
    New-Item -ItemType Directory -Force (Join-Path $PC "bin") | Out-Null
    Write-Host "downloading cloudflared..."
    Invoke-WebRequest "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe" -OutFile $cf
}
Remove-Item (Join-Path $PC "tunnel.log") -ErrorAction SilentlyContinue
# tunnel keeper: runs cloudflared, writes tunnel-url.txt for the gateway heartbeat, and starts a new tunnel
# whenever the public address stops answering (quick tunnels can vanish after an internet drop)
$tun = Start-Process $py -ArgumentList "`"$(Join-Path $PC 'tunnel_keeper.py')`"" -WindowStyle Hidden -PassThru
# Wi-Fi keeper: if the NVR stops answering because Windows moved to another network (9 Dec lunch), go back to the office Wi-Fi
$wifi = Start-Process $py -ArgumentList "`"$(Join-Path $PC 'wifi_keeper.py')`"" -WindowStyle Hidden -PassThru

$env:NVR_CFG = Join-Path $PC "nvr.yaml"
# AI reports: samples the AI cameras and writes a team-behaviour report every half hour (needs OPENROUTER_API_KEY in .env)
New-Item -ItemType Directory -Force (Join-Path $PC "reports") | Out-Null
$rep = Start-Process $py -ArgumentList "`"$(Join-Path $PC 'ai_reports.py')`"" -RedirectStandardError (Join-Path $PC "reports\ai_reports.log") -WindowStyle Hidden -PassThru
try {
    & $py (Join-Path $R "cabin\nvr_gateway.py")
} finally {
    Stop-Process -Id $rep.Id -ErrorAction SilentlyContinue
    Stop-Process -Id $tun.Id -ErrorAction SilentlyContinue
    Stop-Process -Id $wifi.Id -ErrorAction SilentlyContinue
    Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -ErrorAction SilentlyContinue
}
