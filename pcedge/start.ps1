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
$urlFile = Join-Path $PC "tunnel-url.txt"
$tlog = Join-Path $PC "tunnel.log"
Remove-Item $urlFile, $tlog -ErrorAction SilentlyContinue
$tun = Start-Process $cf -ArgumentList "tunnel --no-autoupdate --url http://127.0.0.1:8003" -RedirectStandardError $tlog -WindowStyle Hidden -PassThru

# write the tunnel address for the gateway heartbeat once cloudflared prints it
$watch = Start-Job -ArgumentList $tlog, $urlFile -ScriptBlock {
    param($log, $out)
    for ($i = 0; $i -lt 120; $i++) {
        Start-Sleep 1
        if (Test-Path $log) {
            $m = Select-String -Path $log -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" | Select-Object -First 1
            if ($m) { $m.Matches[0].Value | Set-Content -Encoding ascii $out; return $m.Matches[0].Value }
        }
    }
}

$env:NVR_CFG = Join-Path $PC "nvr.yaml"
# AI reports: samples the AI cameras and writes a team-behaviour report every half hour (needs OPENROUTER_API_KEY in .env)
New-Item -ItemType Directory -Force (Join-Path $PC "reports") | Out-Null
$rep = Start-Process $py -ArgumentList "`"$(Join-Path $PC 'ai_reports.py')`"" -RedirectStandardError (Join-Path $PC "reports\ai_reports.log") -WindowStyle Hidden -PassThru
try {
    & $py (Join-Path $R "cabin\nvr_gateway.py")
} finally {
    Stop-Process -Id $rep.Id -ErrorAction SilentlyContinue
    Stop-Process -Id $tun.Id -ErrorAction SilentlyContinue
    Stop-Job $watch -ErrorAction SilentlyContinue; Remove-Job $watch -Force -ErrorAction SilentlyContinue
}
