# Installs the Windows scheduled task that keeps the camera / AI stack running (pcedge/keep_alive.py):
# at log-on and every 5 minutes, all day, on battery too. No admin needed.
# Usage: powershell -ExecutionPolicy Bypass -File pcedge\keep_alive_task.ps1          (install / update)
#        powershell -ExecutionPolicy Bypass -File pcedge\keep_alive_task.ps1 -Remove  (remove)
param([switch]$Remove)
$name = "PeopleCounter keep-alive"
if ($Remove) { Unregister-ScheduledTask -TaskName $name -Confirm:$false; "removed"; return }
$PC = $PSScriptRoot
$pyw = Join-Path (Split-Path $PC -Parent) "cabin\.venv\Scripts\pythonw.exe"
$action = New-ScheduledTaskAction -Execute $pyw -Argument "`"$(Join-Path $PC 'keep_alive.py')`"" -WorkingDirectory $PC
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5)
$logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -WakeToRun
$who = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $every, $logon -Settings $set -Principal $who -Force |
    Select-Object TaskName, State
