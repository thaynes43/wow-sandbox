# Used by windows.test.js: runs as a user without administrator rights.
param($Work, $Url, $SetupCode, $Game)
$ErrorActionPreference = 'Stop'
try {
  # The environment may still be the one of whoever started this.
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $profilePath = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$me").ProfileImagePath
  $env:USERPROFILE = $profilePath
  $env:LOCALAPPDATA = Join-Path $profilePath 'AppData\Local'
  . "$Work\pc.ps1" setup $SetupCode -GameFolder $Game -Site $Url
  whoami
  "elevated: $(Test-Elevated)"
  $protected = Protect-Key 'wowpc_made-up'
  "key read back: $((Unprotect-Key $protected) -eq 'wowpc_made-up')"
  [IO.File]::WriteAllText("$Work\protected.txt", $protected)
  New-Item -ItemType Directory $Base -Force | Out-Null
  Register-Watcher
  $task = Get-ScheduledTask -TaskName $TaskName
  "task: $($task.Principal.RunLevel) $($task.Principal.LogonType) $($task.State)"
  Disable-Watcher
  "task disabled: $((Get-ScheduledTask -TaskName $TaskName).State)"
  Unregister-Watcher
  "task gone: $(-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue))"
  # The whole setup, up to the moment where Windows would start the task.
  try { Invoke-Setup } catch { $_.Exception.Message }
  "left behind: $(@(Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue).Count + @(Get-ChildItem $Base -ErrorAction SilentlyContinue).Count)"
}
catch { "failed: $_ $($_.ScriptStackTrace)" }
