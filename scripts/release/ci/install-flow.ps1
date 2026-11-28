# The install on Windows, start to finish, from the release artifact: install.ps1 (hash built into it), init, start,
# status, doctor, the headless host name check, stop, the service supervisor, and an upgrade in place.
# Nothing is put on the PATH, and no scheduled task is registered (a runner has no signed-in desktop to run one on).
#
#   powershell -File install-flow.ps1 <release folder> <work folder>
param([Parameter(Mandatory = $true)][string]$Release, [Parameter(Mandatory = $true)][string]$Work)
$ErrorActionPreference = 'Stop'

function Step($text) { Write-Host ""; Write-Host "=== $text" }
function Fail($text) { Write-Host "::error::$text"; exit 1 }
function Exit-Of([string]$Exe, [string[]]$ProgramArgs) {
  $previous = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & $Exe @ProgramArgs 2>&1 | ForEach-Object { Write-Host $_ }; return $LASTEXITCODE } finally { $ErrorActionPreference = $previous }
}

$Release = (Resolve-Path $Release).Path
New-Item -ItemType Directory -Force -Path $Work | Out-Null
$Work = (Resolve-Path $Work).Path
$app = Join-Path $Work 'app'
$tea = Join-Path $app 'teiresias.cmd'
$env:TEIRESIAS_HOME = Join-Path $Work 'home'
Remove-Item Env:TEIRESIAS_PG_BIN -ErrorAction SilentlyContinue
$zip = (Get-ChildItem -Path $Release -Filter 'teiresias-*-windows-x64.zip' | Select-Object -First 1).FullName
$installer = Join-Path $Release 'install.ps1'

Step 'the installer refuses a changed archive'
$tampered = Join-Path $Work 'other.zip'
Copy-Item $zip $tampered
$stream = [IO.File]::Open($tampered, 'Append'); $stream.WriteByte(0x20); $stream.Close()
if ((Exit-Of 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $installer, '--prefix', (Join-Path $Work 'should-not-exist'), '--no-path', $tampered)) -eq 0) { Fail 'the installer accepted a changed archive' }
if (Test-Path (Join-Path $Work 'should-not-exist')) { Fail 'something was written for a refused archive' }

Step 'install.ps1, from a local file, hash built into the installer'
if ((Exit-Of 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $installer, '--prefix', $app, '--no-path', $zip)) -ne 0) { Fail 'install.ps1 failed' }
if ((Exit-Of $tea @('--version')) -ne 0) { Fail 'teiresias --version failed' }

Step 'init'
if ((Exit-Of $tea @('init', '--name', 'Wren')) -ne 0) { Fail 'init failed' }

Step 'start (in the background)'
$node = Join-Path $app 'runtime\node.exe'
$cli = Join-Path $app 'dist\cli.mjs'
$out = Join-Path $Work 'start.out'
$proc = Start-Process -FilePath $node -ArgumentList "`"$cli`"", 'start' -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError (Join-Path $Work 'start.err')
$url = $null
for ($i = 0; $i -lt 240 -and -not $proc.HasExited; $i++) {
  Start-Sleep -Milliseconds 500
  $text = Get-Content $out -Raw -ErrorAction SilentlyContinue
  if ($text -match 'Open (http://127\.0\.0\.1:\d+/)') { $url = $Matches[1]; break }
}
if (-not $url) { Get-Content $out, (Join-Path $Work 'start.err') -ErrorAction SilentlyContinue; Fail 'Teiresias did not start' }
Write-Host "address: $url"

Step 'status, health, doctor'
if ((Exit-Of $tea @('status')) -ne 0) { Fail 'status failed' }
Write-Host (Invoke-WebRequest -UseBasicParsing "${url}health").Content
if ((Exit-Of $tea @('doctor')) -ne 0) { Fail 'doctor failed' }

Step 'headless: an unlisted name cannot sign in; after hosts add and a restart, it can, and the cookie is Secure behind an https proxy'
# The house is claimed with the one-time setup code the person at the terminal can read.
$setupCode = ((& $tea setup-code | Out-String) -replace '(?s).*?([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}).*', '$1').Trim()
if ($setupCode -notmatch '^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$') { Fail 'setup-code did not show a code' }
function Post([string]$HostName) {
  $body = '{"password":"a long enough password for the check 2026","code":"' + $setupCode + '"}'
  $request = [Net.HttpWebRequest]::Create("${url}api/setup/password")
  $request.Method = 'POST'; $request.Host = $HostName; $request.ContentType = 'application/json'
  $request.Headers.Add('X-Teiresias', '1'); $request.Headers.Add('X-Forwarded-Proto', 'https')
  $bytes = [Text.Encoding]::UTF8.GetBytes($body)
  $request.ContentLength = $bytes.Length
  $s = $request.GetRequestStream(); $s.Write($bytes, 0, $bytes.Length); $s.Close()
  try { $response = $request.GetResponse() } catch [Net.WebException] { $response = $_.Exception.Response }
  return @{ Code = [int]$response.StatusCode; Cookie = $response.Headers['Set-Cookie'] }
}
if ((Post 'mind.example.ts.net').Code -ne 403) { Fail 'an unlisted host name was not refused' }
if ((Exit-Of $tea @('hosts', 'add', 'mind.example.ts.net')) -ne 0) { Fail 'hosts add failed' }
if ((Exit-Of $tea @('stop')) -ne 0) { Fail 'stop failed' }
$proc.WaitForExit(60000) | Out-Null

Step 'the service supervisor starts it again after it is killed, and a stop on purpose ends the supervisor'
$conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
$sup = Start-Process -FilePath $conhost -ArgumentList '--headless', "`"$node`"", "`"$cli`"", 'service', 'run' -WindowStyle Hidden -PassThru
function Pid-Of-Mind {
  $o = & $tea status 2>&1 | Out-String
  if ($LASTEXITCODE -eq 0 -and $o -match 'process (\d+)') { return [int]$Matches[1] } else { return 0 }
}
$ready = $false
$serviceLog = Join-Path $env:TEIRESIAS_HOME 'service.log'
for ($i = 0; $i -lt 240; $i++) {
  Start-Sleep -Milliseconds 500
  if ((Get-Content $serviceLog -Raw -ErrorAction SilentlyContinue) -match 'Open http://') { $ready = $true; break }
}
if (-not $ready) { Get-Content (Join-Path $env:TEIRESIAS_HOME 'service.log') -ErrorAction SilentlyContinue; Fail 'the supervisor did not start Teiresias' }
$first = Pid-Of-Mind
$url = (Get-Content (Join-Path $env:TEIRESIAS_HOME 'service.log') -Raw) -replace '(?s).*Open (http://127\.0\.0\.1:\d+/).*', '$1'
$signed = Post 'mind.example.ts.net'
if ($signed.Code -ne 201) { Fail "the added name got $($signed.Code), expected 201" }
if ($signed.Cookie -notmatch '(?i);\s*secure') { Fail "the session cookie is not Secure behind an https proxy: $($signed.Cookie)" }
Write-Host 'the cookie is Secure'
if ((Post 'other.example.net').Code -ne 403) { Fail 'a name that was not added was not refused' }
Stop-Process -Id $first -Force
Write-Host "killed Teiresias (process $first) outright"
$again = $false
for ($i = 0; $i -lt 480; $i++) {
  Start-Sleep -Milliseconds 500
  $p = Pid-Of-Mind
  if ($p -gt 0 -and $p -ne $first) { $again = $true; break }
}
if (-not $again) { Get-Content (Join-Path $env:TEIRESIAS_HOME 'service.log'); Fail 'it was not started again after being killed' }
Write-Host 'started again by the supervisor'

Step 'service restart reaches the live supervisor (no task is involved), and says what happened'
$before = Pid-Of-Mind
if ((Exit-Of $tea @('service', 'restart')) -ne 0) { Fail 'service restart failed' }
$restarted = $false
for ($i = 0; $i -lt 480; $i++) {
  Start-Sleep -Milliseconds 500
  $p = Pid-Of-Mind
  if ($p -gt 0 -and $p -ne $before) { $restarted = $true; break }
}
if (-not $restarted) { Get-Content $serviceLog; Fail 'service restart said it had told the supervisor, but Teiresias was not restarted' }
Write-Host 'Teiresias was restarted by the supervisor'

Step 'a stop on purpose ends the supervisor too'
if ((Exit-Of $tea @('stop')) -ne 0) { Fail 'stop failed' }
if (-not $sup.WaitForExit(90000)) { Fail 'the supervisor did not end after a stop on purpose' }

Step 'service uninstall ends a live supervisor (and so stops Teiresias); the task is not registered here, so there is nothing else to remove'
$opened = ([regex]::Matches((Get-Content $serviceLog -Raw), 'Open http://')).Count
$sup = Start-Process -FilePath $conhost -ArgumentList '--headless', "`"$node`"", "`"$cli`"", 'service', 'run' -WindowStyle Hidden -PassThru
$up = $false
for ($i = 0; $i -lt 240; $i++) {
  Start-Sleep -Milliseconds 500
  if ((Pid-Of-Mind) -gt 0 -and ([regex]::Matches((Get-Content $serviceLog -Raw), 'Open http://')).Count -gt $opened) { $up = $true; break }
}
if (-not $up) { Get-Content $serviceLog; Fail 'the supervisor did not start Teiresias again' }
if ((Exit-Of $tea @('service', 'uninstall')) -ne 0) { Fail 'service uninstall failed' }
if (-not $sup.WaitForExit(90000)) { Fail 'the supervisor did not end when uninstall told it to' }
if ((Pid-Of-Mind) -gt 0) { Fail 'Teiresias is still running after service uninstall' }
Get-Content $serviceLog

Step 'service install --dry-run on this system'
if ((Exit-Of $tea @('service', 'install', '--dry-run')) -ne 0) { Fail 'service install --dry-run failed' }

Step 'upgrade in place over the same folder: the data stays'
if ((Exit-Of 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $installer, '--prefix', $app, '--no-path', $zip)) -ne 0) { Fail 'the upgrade failed' }
if (-not (Test-Path (Join-Path $env:TEIRESIAS_HOME 'install.json'))) { Fail 'the data was touched by the upgrade' }
if ((Exit-Of $tea @('doctor')) -ne 0) { Fail 'doctor after the upgrade failed' }
Write-Host ''; Write-Host 'install flow: all good'
