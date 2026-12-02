# Copy all recorded detection videos + logs from the Pi to this PC.
# Run in PowerShell:   powershell -ExecutionPolicy Bypass -File D:\RASPI2\get-videos.ps1
$dest = "$env:USERPROFILE\Downloads\RSPI5VIDEOS"
New-Item -ItemType Directory -Force $dest | Out-Null
scp "pi:RASPI2/videos/*" "$dest\"
Get-ChildItem $dest | Sort-Object LastWriteTime -Descending | Format-Table Name, @{n='MB';e={[math]::Round($_.Length/1MB,1)}}, LastWriteTime -AutoSize
explorer $dest
