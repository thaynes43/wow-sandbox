<#
Sends two files of World of Warcraft Forever to the WoW Forever tools site by itself:

  GearLedger.lua     what your characters wear and own, from the GearLedger addon
  Auc-ScanData.lua   auction house scans, from the Auctioneer addon

The site's page /uploads gives you the command that sets it up. Source:
https://github.com/thaynes43/wow-sandbox/blob/main/apps/web/public/uploads/pc.ps1

What it does to this PC:
  - It keeps itself, its settings and a small log in %LOCALAPPDATA%\WowForeverUploads.
  - It adds the task "WoW Forever uploads (your user name)" to Windows Task Scheduler.
    The task starts this script when you sign in to Windows. It has no window.
  - Twice a minute it looks whether the game has written one of the two files,
    which happens at logout and at /reload, and sends what is new.
It needs no administrator rights. It only reads those two files and never writes
to the game's folder. It never updates itself. "remove" takes all of it away.

Commands: setup <code>, status, send, update, remove. ("watch" is what the task runs.)
Runs on Windows PowerShell 5.1 and on PowerShell 7.
#>
param(
  [string]$Command = 'help',
  [string]$Code,
  [string]$GameFolder,
  [string]$Site = 'https://wowforever.haynesnetwork.com'
)

$ErrorActionPreference = 'Stop'
$Version = 1
# Task names are shared by everyone on the PC, so each person's has their name in it.
$TaskName = "WoW Forever uploads ($([Environment]::UserName))"
$LookSeconds = 30
$Base = Join-Path $env:LOCALAPPDATA 'WowForeverUploads'
$Self = $MyInvocation.MyCommand.ScriptBlock
$Kinds = @(
  @{ name = 'gear'; file = 'GearLedger.lua'; table = 'GearLedgerDB'; path = '/gear/upload/pc'; max = 10MB; restMinutes = 3 }
  @{ name = 'auctions'; file = 'Auc-ScanData.lua'; table = 'AucScanData'; path = '/auctions/upload/pc'; max = 256MB; restMinutes = 0 }
)

# --- what only Windows has ----------------------------------------------------

function Test-Windows { $env:OS -eq 'Windows_NT' }

function Test-Elevated {
  # With User Account Control turned off everything runs like this, and there is no normal way to open.
  $uac = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' -ErrorAction SilentlyContinue
  $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  $uac.EnableLUA -ne 0 -and $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Windows' own data protection (DPAPI): only this Windows user on this PC can read the key again.
function Protect-Key([string]$key) {
  Add-Type -AssemblyName System.Security
  [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::ASCII.GetBytes($key), $null, 'CurrentUser'))
}
function Unprotect-Key([string]$text) {
  Add-Type -AssemblyName System.Security
  [Text.Encoding]::ASCII.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($text), $null, 'CurrentUser'))
}
$Unreadable = 'Windows cannot read this PC''s key. That happens when an administrator reset your Windows password. Set the PC up again on the site.'

function Get-InstalledGames {
  # Where the game may be: what its installer wrote down, then the usual places on every disk.
  foreach ($key in 'HKLM:\SOFTWARE\WOW6432Node\Blizzard Entertainment\World of Warcraft', 'HKLM:\SOFTWARE\Blizzard Entertainment\World of Warcraft') {
    (Get-ItemProperty -Path $key -ErrorAction SilentlyContinue).InstallPath
  }
  foreach ($root in 'HKLM:\SOFTWARE\WOW6432Node', 'HKLM:\SOFTWARE', 'HKCU:\SOFTWARE') {
    Get-ItemProperty -Path "$root\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -like 'World of Warcraft*' } | ForEach-Object { $_.InstallLocation }
  }
  foreach ($disk in [IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady }) {
    foreach ($folder in '', 'Program Files (x86)', 'Program Files', 'Games', 'Battle.net', 'Blizzard') {
      Join-Path (Join-Path $disk.Name $folder) 'World of Warcraft'
    }
  }
}

function Register-Watcher {
  # A task of this user, with this user's normal rights, while they are signed in.
  # powershell.exe would show a console window for a moment, even with
  # "-WindowStyle Hidden". Started by "conhost.exe --headless" it never has one.
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $system = Join-Path $env:SystemRoot 'System32'
  $arguments = '--headless "{0}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{1}" watch' -f
    (Join-Path $system 'WindowsPowerShell\v1.0\powershell.exe'), (Join-Path $Base 'uploads.ps1')
  $atSignIn = New-ScheduledTaskTrigger -AtLogOn -User $me
  $atSignIn.Delay = 'PT30S'
  # While it runs this second start does nothing. It is there in case it stopped.
  $again = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 30)
  $task = @{
    TaskName    = $TaskName
    Description = "Sends GearLedger.lua and Auc-ScanData.lua to $Site after they change. To remove it, run the script in $Base with the word remove."
    Action      = New-ScheduledTaskAction -Execute (Join-Path $system 'conhost.exe') -Argument $arguments
    Trigger     = $atSignIn, $again
    Principal   = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
    Settings    = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
  }
  # These commands do not follow $ErrorActionPreference by themselves.
  Register-ScheduledTask @task -Force -ErrorAction Stop | Out-Null
  Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
}

function Get-Task { Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }

function Stop-Watcher {
  Get-Task | Stop-ScheduledTask -ErrorAction Stop
  # Stopping the task ends conhost.exe. What it started may live on.
  $running = Get-Watcher
  if ($running) { $running | Stop-Process -Force; [void]$running.WaitForExit(10000) }
}

function Unregister-Watcher {
  try {
    Stop-Watcher
    Get-Task | Unregister-ScheduledTask -Confirm:$false -ErrorAction Stop
  }
  catch { throw "Windows did not remove the task ""$TaskName"" ($($_.Exception.Message.Trim())). Remove it in Task Scheduler." }
}

function Disable-Watcher { Disable-ScheduledTask -TaskName $TaskName -ErrorAction Stop | Out-Null }

function Test-TaskReady {
  # Windows will start it again by itself.
  $task = Get-Task
  $task -and $task.State -ne 'Disabled'
}

# --- its own files --------------------------------------------------------------

$Said = @{ aloud = $true }

function Write-Log([string]$text) {
  # No names, no keys, nothing out of a file. At most two files of 100 KB.
  if ($Said.aloud) { Write-Host $text }
  $log = Join-Path $Base 'log.txt'
  if ((Test-Path -LiteralPath $log) -and (New-Object IO.FileInfo($log)).Length -gt 100KB) {
    Move-Item -LiteralPath $log -Destination (Join-Path $Base 'log.old.txt') -Force
  }
  [IO.File]::AppendAllText($log, "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $text`r`n")
}

function Read-Saved([string]$name) {
  try { [IO.File]::ReadAllText((Join-Path $Base $name)) | ConvertFrom-Json } catch { $null }
}

function Save([string]$name, $value) {
  $path = Join-Path $Base $name
  [IO.File]::WriteAllText("$path.new", ($value | ConvertTo-Json))
  Move-Item -LiteralPath "$path.new" -Destination $path -Force
}

function Get-Watcher {
  # The background process, when it runs.
  $saved = Read-Saved 'running.json'
  if (-not $saved) { return }
  $process = Get-Process -Id $saved.id -ErrorAction SilentlyContinue
  # Windows gives a number to another process later, whose start may not be ours to see.
  try { if ("$($process.StartTime.ToFileTimeUtc())" -eq $saved.started) { $process } } catch { }
}

# --- the site -------------------------------------------------------------------

function Invoke-Site([string]$site, [string]$method, [string]$path, [string]$secret, $body) {
  # One request. The answer's status, and what the site said. Status 0: no answer.
  # Windows checks the site's certificate. Redirects are not followed.
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  [Net.ServicePointManager]::Expect100Continue = $false
  $request = [Net.WebRequest]::Create($site + $path)
  $request.Method = $method
  $request.AllowAutoRedirect = $false
  $request.Timeout = 300000
  $request.UserAgent = "WowForeverUploads/$Version"
  $request.Headers['Authorization'] = "Bearer $secret"
  $request.Headers['X-Script-Version'] = "$Version"
  try {
    if ($body) {
      $request.ContentType = 'application/octet-stream'
      $request.ContentLength = $body.Length
      $out = $request.GetRequestStream()
      try { $body.Position = 0; $body.CopyTo($out) } finally { $out.Dispose() }
    }
    elseif ($method -ne 'GET') { $request.ContentLength = 0 }
    $response = $request.GetResponse()
  }
  catch {
    # An answer like 404 arrives as an error that carries it.
    $problem = $_.Exception
    while ($problem -and -not ($problem -is [Net.WebException])) { $problem = $problem.InnerException }
    $response = if ($problem) { $problem.Response }
    if (-not $response) { return @{ status = 0; message = 'the site could not be reached' } }
  }
  $answer = @{ status = [int]$response.StatusCode; message = 'the answer was not from the site'; said_status = ''; said_error = ''; said_key = '' }
  try {
    $reader = New-Object IO.StreamReader($response.GetResponseStream(), [Text.Encoding]::UTF8)
    $text = New-Object char[] 10000
    $said = New-Object string($text, 0, $reader.ReadBlock($text, 0, $text.Length)) | ConvertFrom-Json
    foreach ($field in 'error', 'status', 'key', 'name', 'person', 'market') { if ($said.$field) { $answer["said_$field"] = "$($said.$field)" -replace '[\x00-\x1F\x7F]', '' } }
    if ($answer.said_status -or $answer.said_error -or $answer.said_key) { $answer.message = "$($said.message)" -replace '[^\x20-\x7E]', '' }
  }
  catch { <# Not the site's JSON: the message says so already. #> }
  finally { $response.Close() }
  $answer
}

# --- the game's files -----------------------------------------------------------

function Get-GameRoot([string]$path) {
  # The folder that has _forever_ in it, from that folder or any folder inside it.
  # Nothing for a disk that is gone or a path that makes no sense.
  try {
    while ($path) {
      if ([IO.Directory]::Exists([IO.Path]::Combine($path, '_forever_'))) { return $path }
      $path = [IO.Path]::GetDirectoryName($path)
    }
  }
  catch { }
}

function Get-GameFiles([string]$game) {
  # Both files of every game account. Accounts are numbered, never named, in the log.
  $accounts = Join-Path (Join-Path (Join-Path $game '_forever_') 'WTF') 'Account'
  $number = 0
  foreach ($account in Get-ChildItem -LiteralPath $accounts -Directory -ErrorAction SilentlyContinue | Sort-Object Name) {
    $folder = Join-Path $account.FullName 'SavedVariables'
    if (-not (Test-Path -LiteralPath $folder)) { continue }
    $number++
    foreach ($kind in $Kinds) {
      @{ kind = $kind; id = "$($kind.name) $($account.Name)"; label = "$($kind.name), account $number"; path = (Join-Path $folder $kind.file); folders = @($account.FullName, $folder) }
    }
  }
}

function Get-Stamp([string]$path) {
  # Changes whenever the file does. Empty when there is no file.
  $file = New-Object IO.FileInfo($path)
  if ($file.Exists) { "$($file.LastWriteTimeUtc.Ticks) $($file.Length)" }
}

function Test-Link($file) {
  # The game writes plain files and folders. A link here could lead to anything.
  foreach ($path in $file.folders + $file.path) {
    if ('SymbolicLink', 'Junction' -contains (Get-Item -LiteralPath $path -Force).LinkType) { return $true }
  }
  $false
}

function Open-GameFile([string]$path) {
  # For reading only, and so that the game can write, rename or delete it all the while.
  [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
}

function Read-GameFile([string]$path) {
  # All of it at once into memory. That takes a moment even for 58 MB, and after
  # it nothing here can get in the game's way: Windows refuses to put another
  # file in the place of one that somebody has open.
  $file = Open-GameFile $path
  try {
    $copy = New-Object IO.MemoryStream([int]$file.Length)
    $file.CopyTo($copy, 1MB)
  }
  finally { $file.Dispose() }
  $copy.Position = 0
  , $copy
}

function Test-Complete($stream, [string]$table) {
  # It begins with the addon's table and ends with that table's closing brace.
  # Any other file, and one the game is still writing, stays on this PC.
  $bytes = New-Object byte[] 200
  $head = [Text.Encoding]::ASCII.GetString($bytes, 0, $stream.Read($bytes, 0, 200))
  $stream.Position = [Math]::Max(0, $stream.Length - 200)
  $tail = [Text.Encoding]::ASCII.GetString($bytes, 0, $stream.Read($bytes, 0, 200))
  $stream.Position = 0
  $head -match "^\s*$table\s*=\s*\{" -and $tail -match '\n\}\s*$'
}

function Read-ScanTimes($stream) {
  # When the full scans in an Auctioneer file ended, one for each auction house.
  # The same time is the same scan. Searching the auction house later only takes
  # listings out of it, so the file is worth sending once, soon after the scan.
  $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::GetEncoding(28591))
  $buffer = New-Object char[] 1000000
  $rest = ''
  $times = @()
  while (($count = $reader.ReadBlock($buffer, 0, $buffer.Length)) -gt 0) {
    $text = $rest + (New-Object string($buffer, 0, $count))
    $times += [regex]::Matches($text, '\["LastFullScan"\] = ([\d.]+),') | ForEach-Object { $_.Groups[1].Value }
    $rest = $text.Substring([Math]::Max(0, $text.Length - 100))
  }
  $times | Sort-Object -Unique
}

function Compress-Copy($copy) {
  # 58 MB of scans become about 8 MB.
  $packed = New-Object IO.MemoryStream
  $zip = New-Object IO.Compression.GZipStream($packed, [IO.Compression.CompressionMode]::Compress, $true)
  $copy.Position = 0
  $copy.CopyTo($zip, 1MB)
  $zip.Dispose()
  , $packed
}

# --- sending --------------------------------------------------------------------

function Send-IfNew($settings, $sent, $memory, $file, [bool]$now) {
  # Sends one file when it is new and complete. $sent is what was dealt with
  # before, $memory what this process saw. $now is the command "send": no waiting.
  # Answers "stop" when the key does not work any more.
  $stamp = Get-Stamp $file.path
  if (-not $stamp) { return }
  $last = $sent[$file.id]
  $seen = $memory[$file.id]
  if (-not $seen) { $seen = $memory[$file.id] = @{ stamp = ''; left = ''; failures = 0; failed = 0; after = [DateTime]::MinValue } }
  if (-not $now) {
    if (($last -and $last.stamp -eq $stamp) -or $seen.left -eq $stamp) { return }
    # Changed since the last look, so the game may still be writing it.
    if ($seen.stamp -ne $stamp) { $seen.stamp = $stamp; $seen.failed = 0; return }
    if ([DateTime]::UtcNow -lt $seen.after) { return }
  }

  $memory.worked = $true
  if (Test-Link $file) { $seen.left = $stamp; Write-Log "$($file.label): there is a link in its place. Left alone."; return }
  if ((New-Object IO.FileInfo($file.path)).Length -gt $file.kind.max) { $seen.left = $stamp; Write-Log "$($file.label): larger than the site takes. Left alone."; return }
  $copy = Read-GameFile $file.path
  # Written to in the meantime: the next look takes it from the start.
  if ((Get-Stamp $file.path) -ne $stamp) { return }
  if (-not (Test-Complete $copy $file.kind.table)) { $seen.left = $stamp; Write-Log "$($file.label): not complete. Waiting until the game writes it again."; return }
  $scans = @()
  if ($file.kind.name -eq 'auctions') {
    $scans = @(Read-ScanTimes $copy)
    $known = if ($last) { "$($last.scans)" -split ' ' } else { @() }
    $new = @($scans | Where-Object { $known -notcontains $_ })
    if ($scans.Count -eq 0 -or ($new.Count -eq 0 -and -not $now)) {
      $result = if ($last) { $last.result } else { 'No full scan yet' }
      $at = if ($last) { $last.at } else { '' }
      Save-Sent $file.id @{ stamp = $stamp; scans = "$scans"; at = $at; result = $result }
      Write-Log "$($file.label): no new full scan in it. Not sent."
      return
    }
  }

  # Asked first, so that a large file is not sent for nothing.
  try { $key = Unprotect-Key $settings.key } catch { Set-Wait $seen; Write-Log "$($file.label): not sent. $Unreadable"; return }
  $answer = Invoke-Site $settings.site 'GET' $file.kind.path $key
  if ($answer.status -eq 200 -and $answer.said_status -eq 'ready') {
    $answer = Invoke-Site $settings.site 'PUT' $file.kind.path $key (Compress-Copy $copy)
  }

  if ($answer.status -eq 401 -and $answer.said_error -eq 'bad_key') { return 'stop' }
  if ($answer.status -eq 413 -or (200, 409, 422 -contains $answer.status -and $answer.said_status)) {
    # Taken, or refused for good: the same file would be refused again.
    $result = if ($answer.said_status) { $answer.said_status } else { 'too large' }
    Save-Sent $file.id @{ stamp = $stamp; scans = "$scans"; at = (Get-Date -Format 'yyyy-MM-dd HH:mm'); result = $result }
    Write-Log "$($file.label): sent. The site says: $result. $($answer.message)".Trim()
    $seen.failures = 0
    # Many /reload in a row are one upload.
    $seen.after = [DateTime]::UtcNow.AddMinutes($file.kind.restMinutes)
  }
  else {
    Set-Wait $seen
    if ($answer.status -eq 429) { $seen.after = [DateTime]::UtcNow.AddHours(1) }
    # Sent, and the site could not finish it. Each time counts as one of the day's uploads.
    if ($answer.said_status -eq 'failed') { $seen.failed++ }
    $next = 'It tries again later.'
    if ($seen.failed -ge 4) { $seen.left = $stamp; $next = 'It waits until the game writes the file again.' }
    Write-Log "$($file.label): not sent, $($answer.message) ($($answer.status)). $next"
  }
}

function Set-Wait($seen) {
  # After 2 minutes, then 4, 8, 16 and at last every 30.
  $seen.failures++
  $seen.after = [DateTime]::UtcNow.AddMinutes([Math]::Min(30, [Math]::Pow(2, $seen.failures)))
}

function Read-Sent {
  $sent = @{}
  $saved = Read-Saved 'sent.json'
  if ($saved) { foreach ($entry in $saved.PSObject.Properties) { $sent[$entry.Name] = $entry.Value } }
  $sent
}

function Save-Sent([string]$id, $entry) {
  $sent = Read-Sent
  $sent[$id] = $entry
  Save 'sent.json' $sent
}

function Invoke-Look($memory, [bool]$now) {
  # One look at all files. Answers "stop" when the key does not work any more.
  $settings = Read-Saved 'settings.json'
  if (-not $settings) { return }
  if (-not $settings.key) { return 'stop' }
  if (-not (Get-GameRoot $settings.game)) {
    if (-not $memory.missing) { Write-Log 'The game folder is not where it was. If the game moved, run update.' }
    $memory.missing = $true
    return
  }
  $memory.missing = $false
  $sent = Read-Sent
  foreach ($file in Get-GameFiles $settings.game) {
    try { $outcome = Send-IfNew $settings $sent $memory $file $now }
    catch {
      # The kind of error only: its text could hold a path.
      $outcome = $null
      if ($memory[$file.id]) { Set-Wait $memory[$file.id] }
      Write-Log "$($file.label): could not be read or sent ($($_.Exception.GetBaseException().GetType().Name))."
    }
    if ($outcome -eq 'stop') {
      $settings.key = ''
      $settings.stopped = "The site no longer takes files from this PC: it was removed there, or its owner lost access. To go on, add it again at $($settings.site)/uploads"
      Save 'settings.json' $settings
      Write-Log $settings.stopped
      return 'stop'
    }
  }
}

function Start-Watch {
  # What the task runs, until the PC is removed here or on the site.
  $Said.aloud = $false
  Save 'running.json' @{ id = $PID; started = "$((Get-Process -Id $PID).StartTime.ToFileTimeUtc())" }
  Write-Log "Started, version $Version."
  $memory = @{}
  while (Test-Path -LiteralPath (Join-Path $Base 'settings.json')) {
    # It fails when "send" is writing one of its own files. The next look is soon.
    try { $outcome = Invoke-Look $memory $false } catch { $outcome = $null }
    if ($outcome -eq 'stop') { Remove-Item -LiteralPath (Join-Path $Base 'running.json') -Force; Disable-Watcher; return }
    # A large file leaves memory behind that nobody needs until the next one.
    if ($memory.worked) { [GC]::Collect(); $memory.worked = $false }
    Start-Sleep -Seconds $LookSeconds
  }
}

# --- the commands ---------------------------------------------------------------

function Get-Settings {
  $settings = Read-Saved 'settings.json'
  if (-not $settings) { throw "This PC is not set up. Get the command for it at $Site/uploads" }
  $settings
}

function Resolve-Game {
  $typed = $GameFolder
  if (-not $typed) {
    foreach ($place in Get-InstalledGames) {
      $game = Get-GameRoot $place
      if ($game) { return $game }
    }
    Write-Host 'The game was not found in the usual places.'
    $typed = Read-Host 'World of Warcraft folder (the one with _forever_ in it)'
  }
  # A folder given as "." means where this PowerShell is. The task starts elsewhere.
  $folder = Get-Item -LiteralPath "$typed".Trim().Trim('"') -Force -ErrorAction SilentlyContinue
  $game = if ($folder) { Get-GameRoot $folder.FullName }
  if (-not $game) { throw "There is no _forever_ in ""$typed"". Nothing was changed. Run the command again with the World of Warcraft folder that has _forever_ in it." }
  $game
}

function Assert-NormalRights {
  if (Test-Elevated) { throw 'PowerShell is running as administrator, and this needs no such rights. Open it the normal way and paste the command again.' }
}

function Start-Installed {
  # Puts this script in its place, starts it and waits until it runs.
  [IO.File]::WriteAllText((Join-Path $Base 'uploads.ps1'), $Self.ToString())
  Register-Watcher
  for ($i = 0; $i -lt 60 -and -not (Get-Watcher); $i++) { Start-Sleep -Milliseconds 500 }
  if (-not (Get-Watcher)) { throw "Windows did not start the task ""$TaskName"". Something on this PC may block scripts." }
}

function Invoke-Setup {
  if (-not (Test-Windows)) { throw 'This works on Windows only.' }
  Assert-NormalRights
  $address = [Uri]$Site
  if ($address.Scheme -ne 'https' -and -not $address.IsLoopback) { throw 'The site must be an https address.' }
  if (-not $Code) { throw "The setup command has a code in it. Get one at $Site/uploads" }
  $game = Resolve-Game
  Write-Host "Game folder: $game"

  $answer = Invoke-Site $Site 'POST' '/uploads/pc' $Code
  if ($answer.status -ne 200 -or -not $answer.said_key) { throw "Not set up: $($answer.message)" }
  # From here on the code is used up, so whatever fails is said together with that.
  try {
    Remove-Installed
    New-Item -ItemType Directory -Path $Base -Force | Out-Null
    Save 'settings.json' @{ site = $Site; game = $game; name = $answer.said_name; key = (Protect-Key $answer.said_key); stopped = '' }
    Start-Installed
  }
  catch {
    $why = $_.Exception.Message
    $left = 'Nothing of it is left on this PC.'
    try { Remove-Installed } catch { $left = $_.Exception.Message }
    throw "Not set up: $why $left Remove ""$($answer.said_name)"" at $Site/uploads and get a new command there."
  }

  $person = if ($answer.said_person) { $answer.said_person } else { 'the person who made the command' }
  Write-Host "This PC is set up as ""$($answer.said_name)"". Its files go to the account of $person, auction scans to $($answer.said_market)."
  Write-Host 'After you log out of the game or type /reload, they are on the site in a minute or two.'
  $run = 'powershell -ExecutionPolicy Bypass -File $env:LOCALAPPDATA\WowForeverUploads\uploads.ps1'
  Write-Host "`nSee how it goes:     $run status`nRemove everything:   $run remove"
}

function Invoke-Update {
  # Puts the version this was run from in the place of the installed one. The key stays.
  $settings = Get-Settings
  Assert-NormalRights
  if (-not $settings.key) { throw $settings.stopped }
  if ($GameFolder -or -not (Get-GameRoot $settings.game)) { $settings.game = Resolve-Game; Save 'settings.json' $settings }
  $Site = $settings.site
  try { Stop-Watcher; Start-Installed }
  catch { throw "Not updated: $($_.Exception.Message) Files may not be sent until you run the update again." }
  Write-Host "Version $Version is installed and running."
  # Tells the site which version is here now.
  try { [void](Invoke-Site $Site 'GET' $Kinds[0].path (Unprotect-Key $settings.key)) } catch { }
}

function Invoke-Send {
  # Sends both files now, changed or not.
  $settings = Get-Settings
  if (-not $settings.key) { throw $settings.stopped }
  if (@(Get-GameFiles $settings.game | Where-Object { Test-Path -LiteralPath $_.path }).Count -eq 0) {
    throw 'There is nothing to send yet. The game writes the files when you log out or type /reload with the addons on.'
  }
  if ((Invoke-Look @{} $true) -eq 'stop') { throw 'Nothing was sent.' }
}

function Invoke-Status {
  $settings = Get-Settings
  Write-Host "WoW Forever uploads, version $Version"
  Write-Host "  This PC:      $($settings.name)"
  Write-Host "  Site:         $($settings.site)"
  Write-Host "  Game folder:  $($settings.game)$(if (-not (Get-GameRoot $settings.game)) { ' (not there)' })"
  if (-not $settings.key) { Write-Host "  Stopped:      $($settings.stopped)"; return }
  Write-Host "  Running:      $(if (Get-Watcher) { 'yes' } elseif (Test-TaskReady) { 'no, it starts again within half an hour' } else { "no, and its task is missing. Set this PC up again at $($settings.site)/uploads" })"
  try {
    $answer = Invoke-Site $settings.site 'GET' $Kinds[0].path (Unprotect-Key $settings.key)
    Write-Host "  Site says:    $(if ($answer.said_status -eq 'ready') { 'ready to take files from this PC' } else { "$($answer.message) ($($answer.status))" })"
  }
  catch { Write-Host "  Key:          $Unreadable" }
  $sent = Read-Sent
  foreach ($file in Get-GameFiles $settings.game) {
    $last = $sent[$file.id]
    $text = if (-not (Test-Path -LiteralPath $file.path)) { 'the game has not written this file' }
    elseif (-not $last) { 'not sent yet' }
    elseif ($last.at) { "last sent $($last.at), $($last.result)" }
    else { $last.result }
    Write-Host "  $($file.label): $text"
  }
  Write-Host "  Log:          $(Join-Path $Base 'log.txt')"
}

function Remove-Files {
  # Its own files by name, then the folder if nothing else is in it.
  foreach ($name in 'settings.json', 'sent.json', 'running.json', 'log.txt', 'log.old.txt', 'uploads.ps1') {
    foreach ($path in (Join-Path $Base $name), (Join-Path $Base "$name.new")) {
      if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    }
  }
  if ((Test-Path -LiteralPath $Base) -and -not (Get-ChildItem -LiteralPath $Base -Force)) { Remove-Item -LiteralPath $Base }
}

function Remove-Installed {
  # The key goes even when Windows does not let go of the task.
  try { Unregister-Watcher } finally { Remove-Files }
}

function Invoke-Remove {
  $settings = Read-Saved 'settings.json'
  if ($settings) { $Site = $settings.site }
  Remove-Installed
  Write-Host "Removed: the task, the key and the script's files. The PC stays in the list at $Site/uploads until you remove it there."
}

if ($MyInvocation.InvocationName -ne '.') {
  try {
    switch ($Command) {
      'setup' { Invoke-Setup }
      'status' { Invoke-Status }
      'send' { Invoke-Send }
      'update' { Invoke-Update }
      'remove' { Invoke-Remove }
      'watch' { Start-Watch }
      default { Write-Host 'Commands: status, send, update, remove. To set up a PC, get the command at' "$Site/uploads" }
    }
  }
  catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    if ($PSCommandPath) { exit 1 }
  }
}
