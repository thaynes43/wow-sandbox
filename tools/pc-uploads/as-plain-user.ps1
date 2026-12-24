# Used by windows.test.js: makes a user without administrator rights, runs
# plain-user.ps1 as that user, and tries to read their key as another one.
param($Work, $Url, $SetupCode, $Game)
$ErrorActionPreference = 'Stop'
$password = ConvertTo-SecureString "Aa1!$([guid]::NewGuid())" -AsPlainText -Force
New-LocalUser -Name plainuser -Password $password | Out-Null
# The same PowerShell as this one.
$shell = (Get-Process -Id $PID).Path
$run = "& '$Work\plain-user.ps1' '$Work' '$Url' '$SetupCode' '$Game' *> '$Work\out.txt'"
Start-Process $shell -Credential (New-Object pscredential("$env:COMPUTERNAME\plainuser", $password)) -LoadUserProfile -WorkingDirectory $Work -ArgumentList "-NoProfile -ExecutionPolicy Bypass -Command `"$run`"" -Wait
Get-Content "$Work\out.txt"
. "$Work\pc.ps1"
$protected = [IO.File]::ReadAllText("$Work\protected.txt")
try { "another user reads the key: $(Unprotect-Key $protected)" } catch { "another user reads the key: $($_.Exception.GetBaseException().GetType().Name)" }
