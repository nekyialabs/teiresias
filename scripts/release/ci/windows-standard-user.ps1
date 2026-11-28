# Run install-flow.ps1 as a throwaway ordinary (non-administrator) account.
#
# Postgres on Windows refuses to run in a process that has administrator rights, and a hosted Windows runner's own
# account is an administrator. This makes a local user for the length of the run, gives it the two folders it needs,
# runs the flow as it, prints what it said, and removes the user again. It is a CI helper for a throwaway virtual
# machine; it is not part of Teiresias and nothing in the product makes an account.
#
#   powershell -File windows-standard-user.ps1 <release folder> <work folder>
param([Parameter(Mandatory = $true)][string]$Release, [Parameter(Mandatory = $true)][string]$Work)
$ErrorActionPreference = 'Stop'

$Release = (Resolve-Path $Release).Path
New-Item -ItemType Directory -Force -Path $Work | Out-Null
$Work = (Resolve-Path $Work).Path
$flow = (Resolve-Path (Join-Path $PSScriptRoot 'install-flow.ps1')).Path
$name = 'teitest'
$plain = [Guid]::NewGuid().ToString('N') + 'aA1!'
Write-Host "::add-mask::$plain"
$secure = ConvertTo-SecureString $plain -AsPlainText -Force

New-LocalUser -Name $name -Password $secure -AccountNeverExpires -PasswordNeverExpires | Out-Null
try {
  # the account can read the release and the scripts, and write in the work folder
  & icacls $Release /grant "${name}:(OI)(CI)RX" /T | Out-Null
  & icacls (Split-Path $flow) /grant "${name}:(OI)(CI)RX" /T | Out-Null
  & icacls $Work /grant "${name}:(OI)(CI)M" /T | Out-Null
  $credential = New-Object System.Management.Automation.PSCredential(".\$name", $secure)
  $out = Join-Path $Work 'flow.out'
  $err = Join-Path $Work 'flow.err'
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$flow`"", '-Release', "`"$Release`"", '-Work', "`"$(Join-Path $Work 'run')`"")
  $process = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Credential $credential -LoadUserProfile -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -WorkingDirectory $Work
  $null = $process.Handle # keeps the exit code readable after the process ends (Start-Process -Credential otherwise loses it)
  $process.WaitForExit()
  $said = Get-Content $out -ErrorAction SilentlyContinue
  $said
  $errors = Get-Content $err -ErrorAction SilentlyContinue
  if ($errors) { Write-Host '--- stderr'; $errors }
  # The flow ends with 'install flow: all good' only if every step passed; its failures print ::error:: and exit 1.
  $good = ($said -join "`n") -match 'install flow: all good' -and -not (($said -join "`n") -match '::error::')
  Write-Host "exit code of the flow: $($process.ExitCode); finished all steps: $good"
  if (-not $good -or ($null -ne $process.ExitCode -and $process.ExitCode -ne 0)) { exit 1 }
}
finally {
  Remove-LocalUser -Name $name -ErrorAction SilentlyContinue
}
