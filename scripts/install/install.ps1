# Teiresias installer for Windows.
#
#   powershell -ExecutionPolicy Bypass -File install.ps1 [options] [ARCHIVE]
#
# ARCHIVE is a release archive: a file on this computer (teiresias-<version>-windows-x64.zip) or an https:// address.
# Left out, it is the release this installer was made for.
#
# The archive is checked against a sha256 BEFORE anything is unpacked. The value comes from this script (the release it
# was made for), from --sha256, or from a SHA256SUMS file beside a local archive. It is never taken from the download
# itself, because whoever could swap the archive could swap that too.
#
# Upgrading backs the house up first (with the program that is installed, `teiresias backup`), then replaces the program
# folder and keeps the old one beside it (<prefix>.previous-<version>), as `teiresias update` does. The next start changes
# each mind's database for the new version; the backup and the old program are the way back.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# --- pinned by the release: scripts/release/make-installers.mjs fills these in for the release it publishes ---
$ReleaseVersion = ''
$ReleaseBaseUrl = ''
$PinWindowsX64 = ''
# --- end of pins ---

function Say([string]$Text) { Write-Host $Text }
function Fail([string]$Text) {
  [Console]::Error.WriteLine("Teiresias install: $Text")
  exit 1
}

function Show-Usage {
  Say @'
Usage: powershell -ExecutionPolicy Bypass -File install.ps1 [options] [ARCHIVE]

  ARCHIVE         a release archive on this computer, or an https:// address
                  (left out: the release this installer was made for)

Options:
  --prefix DIR    where the program goes (default: %LOCALAPPDATA%\Programs\Teiresias)
  --no-path       do not add Teiresias to your PATH
  --sha256 HEX    the archive's sha256, when it is not the release this installer was made for
  --no-backup     upgrading: do not back the house up first (only if you have a backup of your own)
  -h, --help      this text

Running the installer again upgrades in place. It backs the house up first and keeps
the old program beside the new one, so there is a way back.
'@
}

# --- how it looks ---
# Colour only on a terminal, and not when NO_COLOR or CI is set; anywhere else the same text with none. Plain ASCII
# throughout, so Windows PowerShell 5.1 shows it as it is. (The banner holds still here; the twinkle is for install.sh.)
$Color = (-not [Console]::IsOutputRedirected) -and (-not $env:NO_COLOR) -and (-not $env:CI) -and ($env:TERM -ne 'dumb')

$BannerRows = @'
       .         . *     . .     *
    .. .                                                     . .
            ______     _                _                        .
           /_  __/__  (_)_______  _____(_)___ ______             .
            / / / _ \/ / ___/ _ \/ ___/ / __ `/ ___/            .
           / / /  __/ / /  /  __(__  ) / /_/ (__  )      .
.    *.   /_/  \___/_/_/   \___/____/_/\__,_/____/          .  .

                      a home for an AI mind's memory
             .           .             .               .   .    *
'@ -split "`r?`n"

function Write-Piece([string]$Text, [string]$Tone) {
  if ($Color) { Write-Host $Text -ForegroundColor $Tone -NoNewline } else { Write-Host $Text -NoNewline }
}

# A "." or a "*" is a star; everything else is the wordmark (and, on the ninth row, its line).
function Write-Banner {
  for ($r = 0; $r -lt $BannerRows.Count; $r++) {
    $row = $BannerRows[$r]
    $i = 0
    while ($i -lt $row.Length) {
      $ch = [string]$row[$i]
      if ($ch -eq ' ') { Write-Host ' ' -NoNewline; $i++; continue }
      if ($ch -eq '.' -or $ch -eq '*') {
        $tone = 'DarkGray'
        if ($ch -eq '*') { $tone = 'Gray' }
        Write-Piece $ch $tone
        $i++
        continue
      }
      $j = $i
      while ($j -lt $row.Length -and [string]$row[$j] -ne ' ' -and [string]$row[$j] -ne '.' -and [string]$row[$j] -ne '*') { $j++ }
      $tone = 'Gray'
      if ($r -eq 8) { $tone = 'DarkGray' }
      Write-Piece $row.Substring($i, $j - $i) $tone
      $i = $j
    }
    Write-Host ''
  }
}

# A path or an address that does not fit on an ok line goes on a line of its own under it, indented to the text.
function Write-Detail([string]$Text) { Write-Host "     $Text" }

function Format-Time([long]$Ms) {
  $inv = [Globalization.CultureInfo]::InvariantCulture
  if ($Ms -lt 100) { return '<0.1s' }
  if ($Ms -lt 10000) { return [string]::Format($inv, '{0:0.0}s', [Math]::Round($Ms / 100.0) / 10.0) }
  return [string]::Format($inv, '{0}s', [int][Math]::Round($Ms / 1000.0))
}

# "  ok <what>", and, when it is given how long it took, that right-aligned in a column.
function Write-Ok([string]$What, $Ms = $null) {
  Write-Host '  ' -NoNewline
  Write-Piece 'ok' 'DarkGray'
  Write-Host " $What" -NoNewline
  if ($null -ne $Ms) {
    $time = Format-Time ([long]$Ms)
    $pad = [Math]::Max(2, 76 - (5 + $What.Length) - $time.Length)
    Write-Host (' ' * $pad) -NoNewline
    Write-Piece $time 'DarkGray'
  }
  Write-Host ''
}
$Clock = [Diagnostics.Stopwatch]::StartNew()

# --- the options (written out by hand so that --prefix and -Prefix both work) ---
$Prefix = ''
$NoPath = $false
$NoBackup = $false
$ShaGiven = ''
$Source = ''
$i = 0
while ($i -lt $args.Count) {
  $arg = [string]$args[$i]
  $name = $arg
  $inline = $null
  if ($arg -match '^(--?[A-Za-z0-9-]+)=(.*)$') { $name = $Matches[1]; $inline = $Matches[2] }
  switch -Regex ($name) {
    '^--?prefix$' {
      if ($null -ne $inline) { $Prefix = $inline } elseif ($i + 1 -lt $args.Count) { $i++; $Prefix = [string]$args[$i] } else { Fail '--prefix needs a folder' }
      break
    }
    '^--?sha256$' {
      if ($null -ne $inline) { $ShaGiven = $inline } elseif ($i + 1 -lt $args.Count) { $i++; $ShaGiven = [string]$args[$i] } else { Fail '--sha256 needs a value' }
      break
    }
    '^--?no-?path$' { $NoPath = $true; break }
    '^--?no-?backup$' { $NoBackup = $true; break }
    '^(-h|--?help)$' { Show-Usage; exit 0 }
    '^-' { Show-Usage; Fail "I do not know the option $arg"; break }
    default {
      if ($Source -ne '') { Fail 'only one archive can be given' }
      $Source = $arg
    }
  }
  $i++
}

# --- which system this is ---
if ($env:OS -ne 'Windows_NT') { Fail 'this installer is for Windows. On Linux and macOS use install.sh.' }
if (-not [Environment]::Is64BitOperatingSystem) { Fail 'Teiresias has no build for 32-bit Windows.' }
$arch = $env:PROCESSOR_ARCHITEW6432
if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
if ($arch -ne 'AMD64') { Fail "Teiresias has no build for the processor $arch yet (Windows on x64 only)." }
$Platform = 'windows-x64'

if (-not $Prefix) { $Prefix = Join-Path $env:LOCALAPPDATA 'Programs\Teiresias' }
$Prefix = [IO.Path]::GetFullPath($Prefix).TrimEnd('\')
$Parent = Split-Path -Parent $Prefix

# --- where the archive comes from ---
if (-not $Source) {
  if ($ReleaseBaseUrl -and $ReleaseVersion) { $Source = $ReleaseBaseUrl.TrimEnd('/') + "/teiresias-$ReleaseVersion-$Platform.zip" }
  else { Show-Usage; Fail 'say which archive to install: a file on this computer or an https:// address.' }
}

Say ''
Write-Banner
Say ''

$Work = Join-Path ([IO.Path]::GetTempPath()) ('teiresias-install-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Work | Out-Null
$Stage = $null

# Run a program and give its exit code. Its output is dropped, and what it writes to stderr is not an error here
# (with $ErrorActionPreference = 'Stop', Windows PowerShell turns any stderr text from a program into a stop).
function Get-ExitCode([string]$Exe, [string[]]$ProgramArgs) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $Exe @ProgramArgs *> $null; return $LASTEXITCODE }
  finally { $ErrorActionPreference = $previous }
}

function Get-Hash([string]$File) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($File)
  try { return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLower() }
  finally { $stream.Dispose(); $sha.Dispose() }
}

try {
  $isLocal = $true
  if ($Source -match '^https://') {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $archive = Join-Path $Work ([IO.Path]::GetFileName(([Uri]$Source).AbsolutePath))
    Say '  Downloading'
    Write-Detail $Source
    $Clock.Restart()
    try { Invoke-WebRequest -UseBasicParsing -Uri $Source -OutFile $archive } catch { Fail "the download failed: $($_.Exception.Message)" }
    Write-Ok "Downloaded $([IO.Path]::GetFileName($archive))" $Clock.ElapsedMilliseconds
    $isLocal = $false
  }
  elseif ($Source -match '^http://') { Fail 'plain http:// is not accepted for a download. Use https://, or download the archive yourself and give its path.' }
  else {
    if (-not (Test-Path -LiteralPath $Source -PathType Leaf)) { Fail "there is no file at $Source." }
    $archive = (Resolve-Path -LiteralPath $Source).Path
  }
  $archiveName = [IO.Path]::GetFileName($archive)

  # --- what it must hash to ---
  $want = ''
  $where = ''
  $whereOk = ''
  if ($ShaGiven) { $want = $ShaGiven; $where = 'the --sha256 you gave'; $whereOk = $where }
  elseif ($PinWindowsX64) { $want = $PinWindowsX64; $where = "the value built into this installer for $Platform" }
  elseif ($isLocal) {
    $dir = Split-Path -Parent $archive
    $sums = Join-Path $dir 'SHA256SUMS'
    $side = "$archive.sha256"
    if (Test-Path -LiteralPath $sums) {
      foreach ($line in Get-Content -LiteralPath $sums) {
        if ($line -match '^([0-9a-fA-F]{64}) [ *](.+)$' -and $Matches[2] -eq $archiveName) { $want = $Matches[1]; $where = $sums; $whereOk = 'SHA256SUMS beside the archive'; break }
      }
    }
    if (-not $want -and (Test-Path -LiteralPath $side)) {
      $first = (Get-Content -LiteralPath $side -TotalCount 1)
      if ($first -match '^([0-9a-fA-F]{64})') { $want = $Matches[1]; $where = $side; $whereOk = 'the .sha256 file beside it' }
    }
  }
  if (-not $want) { Fail "I have no sha256 to check $archiveName against. Give one with --sha256 <hex>, or put a SHA256SUMS file beside the archive. (A checksum that came inside the same download proves nothing, so none is looked for there.)" }
  $want = $want.Trim().ToLower()
  if ($want -notmatch '^[0-9a-f]{64}$') { Fail "the sha256 from $where is not 64 hexadecimal characters." }

  $Clock.Restart()
  $got = Get-Hash $archive
  if ($got -ne $want) {
    Fail "the archive does not match its sha256, so nothing was installed.`n  expected $want (from $where)`n  found    $got`nIf you meant to install a different release than the one this installer was made for, give its sha256 with --sha256."
  }
  if ($whereOk) { Write-Ok "The archive matches the sha256 from $whereOk" $Clock.ElapsedMilliseconds }
  else { Write-Ok 'The archive matches its sha256' $Clock.ElapsedMilliseconds; Write-Detail "from $where" }

  # --- unpack beside the destination, then check what came out ---
  $Clock.Restart()
  New-Item -ItemType Directory -Force -Path $Parent | Out-Null
  $Stage = Join-Path $Parent ('.teiresias-unpack-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $Stage | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  # Older .NET Framework versions unpack a name like ..\..\x outside the folder; nothing is unpacked until every name is checked.
  $stageRoot = [IO.Path]::GetFullPath($Stage).TrimEnd('\') + '\'
  $zipFile = [IO.Compression.ZipFile]::OpenRead($archive)
  try {
    foreach ($entry in $zipFile.Entries) {
      $target = [IO.Path]::GetFullPath((Join-Path $Stage ($entry.FullName -replace '/', '\')))
      if (-not $target.StartsWith($stageRoot, [StringComparison]::OrdinalIgnoreCase) -or $entry.FullName -match ':') {
        Fail "the archive holds a file that would be put outside its folder ($($entry.FullName)), so nothing was unpacked."
      }
    }
  }
  finally { $zipFile.Dispose() }
  try { [IO.Compression.ZipFile]::ExtractToDirectory($archive, $Stage) } catch { Fail "the archive could not be unpacked: $($_.Exception.Message)" }
  $tops = @(Get-ChildItem -LiteralPath $Stage)
  if ($tops.Count -ne 1 -or -not $tops[0].PSIsContainer) { Fail 'the archive does not have the layout of a Teiresias release.' }
  $top = $tops[0].FullName
  foreach ($needed in 'release.json', 'dist\cli.mjs', 'runtime\node.exe', 'teiresias.cmd') {
    if (-not (Test-Path -LiteralPath (Join-Path $top $needed))) { Fail 'the archive does not have the layout of a Teiresias release.' }
  }
  $release = Get-Content -LiteralPath (Join-Path $top 'release.json') -Raw | ConvertFrom-Json
  if ($release.os -ne 'windows' -or $release.arch -ne 'x64') { Fail "this archive is for another system than this one ($Platform)." }
  foreach ($line in Get-Content -LiteralPath (Join-Path $top 'SHA256SUMS')) {
    if ($line -notmatch '^([0-9a-f]{64})  (.+)$') { continue }
    $file = Join-Path $top ($Matches[2] -replace '/', '\')
    if (-not (Test-Path -LiteralPath $file) -or (Get-Hash $file) -ne $Matches[1]) {
      Fail "the unpacked files do not match the archive's own SHA256SUMS: the archive is damaged. Nothing was installed."
    }
  }
  $version = $release.version
  Write-Ok 'Unpacked it and checked every file' $Clock.ElapsedMilliseconds

  # --- put it in place; an earlier install is replaced, not merged ---
  $Clock.Restart()
  $upgrading = $false
  $previous = $null
  $keep = $false
  if (Test-Path -LiteralPath $Prefix) {
    if (-not (Test-Path -LiteralPath (Join-Path $Prefix 'release.json'))) { Fail "$Prefix exists and is not a Teiresias install, so I will not replace it. Choose another place with --prefix." }
    $oldNode = Join-Path $Prefix 'runtime\node.exe'
    if (Test-Path -LiteralPath $oldNode) {
      if ((Get-ExitCode $oldNode @((Join-Path $Prefix 'dist\cli.mjs'), 'status')) -eq 0) { Fail "Teiresias is running from $Prefix. Stop it first (teiresias stop), then run this again. (If it runs as a service, `"teiresias service restart`" starts it again afterwards.)" }
    }
    $upgrading = $true
    $oldVersion = ''
    try { $oldVersion = [string](Get-Content -LiteralPath (Join-Path $Prefix 'release.json') -Raw | ConvertFrom-Json).version } catch { $oldVersion = '' }
    # The house is backed up first, by the program that made it, while nothing has been changed: the next start changes each mind's
    # database for the new version, and this backup is the way back for the data (teiresias restore).
    $house = if ($env:TEIRESIAS_HOME) { $env:TEIRESIAS_HOME } else { Join-Path $env:LOCALAPPDATA 'Teiresias' }
    $houseState = Join-Path $house 'install.json'
    if ((-not $NoBackup) -and (Test-Path -LiteralPath $houseState) -and ((Get-Content -LiteralPath $houseState -Raw) -match '"initialized":\s*true') -and (Test-Path -LiteralPath $oldNode)) {
      $Clock.Restart()
      $previousPreference = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      try { $backupSaid = (& $oldNode (Join-Path $Prefix 'dist\cli.mjs') 'backup' 2>&1 | Out-String); $backupCode = $LASTEXITCODE }
      finally { $ErrorActionPreference = $previousPreference }
      if ($backupCode -ne 0) {
        [Console]::Error.WriteLine($backupSaid.TrimEnd())
        Fail 'the house could not be backed up before the upgrade, so nothing was changed. Fix what it says above and run this again (or, if you have a backup of your own, run it with --no-backup).'
      }
      Write-Ok 'Backed up the house first' $Clock.ElapsedMilliseconds
      $backupLine = ($backupSaid -split "`r?`n" | Where-Object { $_ -match '[\\/]backups[\\/]' } | Select-Object -First 1)
      if ($backupLine) { Write-Detail $backupLine.Trim() }
      $Clock.Restart()
    }
    # The old program is kept beside the new one (as `teiresias update` keeps it), so going back by hand is possible.
    $keep = $oldVersion -match '^\d+\.\d+\.\d+'
    if ($keep) {
      $previous = "$Prefix.previous-$oldVersion"
      $n = 2
      while (Test-Path -LiteralPath $previous) { $previous = "$Prefix.previous-$oldVersion-$n"; $n++ }
    }
    else { $previous = Join-Path $Parent ('.teiresias-previous-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)) }
    Remove-Item -LiteralPath (Join-Path $Prefix 'kept-after-update.json') -Force -ErrorAction SilentlyContinue
    try { Move-Item -LiteralPath $Prefix -Destination $previous } catch { Fail "cannot move the old install out of the way ($($_.Exception.Message)). Is something still using its files?" }
  }
  try { Move-Item -LiteralPath $top -Destination $Prefix }
  catch {
    if ($previous) { Move-Item -LiteralPath $previous -Destination $Prefix }
    Fail "cannot put the new files at $Prefix ($($_.Exception.Message))."
  }
  if ((Get-ExitCode (Join-Path $Prefix 'runtime\node.exe') @((Join-Path $Prefix 'dist\cli.mjs'), '--version')) -ne 0) {
    Remove-Item -LiteralPath $Prefix -Recurse -Force
    if ($previous) { Move-Item -LiteralPath $previous -Destination $Prefix }
    Fail 'the new program would not start on this computer. Nothing was changed.'
  }
  $kept = $null
  if ($previous -and $keep) {
    # Marked as kept (src/updates/guard.ts), so that `teiresias start` and `update` do not take it for the leftover of an update that
    # stopped part-way. The one an earlier upgrade kept goes, so at most one stays (only one marked as kept under its own name).
    $keptName = Split-Path -Leaf $previous
    $mark = [ordered]@{ format = 1; kept = $keptName; from = $oldVersion; to = $version; at = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ') }
    try { [IO.File]::WriteAllText((Join-Path $previous 'kept-after-update.json'), (($mark | ConvertTo-Json) + "`n")) } catch { }
    foreach ($older in @(Get-ChildItem -LiteralPath $Parent -Directory -Filter ((Split-Path -Leaf $Prefix) + '.previous-*') -ErrorAction SilentlyContinue)) {
      if ($older.FullName -eq $previous) { continue }
      try { $olderMark = Get-Content -LiteralPath (Join-Path $older.FullName 'kept-after-update.json') -Raw | ConvertFrom-Json } catch { continue }
      if ($olderMark.format -eq 1 -and $olderMark.kept -eq $older.Name) { Remove-Item -LiteralPath $older.FullName -Recurse -Force -ErrorAction SilentlyContinue }
    }
    $kept = $previous
  }
  elseif ($previous) { Remove-Item -LiteralPath $previous -Recurse -Force -ErrorAction SilentlyContinue }
  if ($upgrading) { Write-Ok 'Replaced the program' $Clock.ElapsedMilliseconds } else { Write-Ok 'Put it in place' $Clock.ElapsedMilliseconds }
  Write-Detail $Prefix

  # --- on the PATH (your own, not the whole computer's) ---
  $onPath = $false
  if (-not $NoPath) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    try {
      $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      $entries = @($raw.Split(';') | Where-Object { $_ })
      if (-not ($entries | Where-Object { $_.TrimEnd('\') -ieq $Prefix })) {
        $key.SetValue('Path', (($entries + $Prefix) -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
        Add-Type -Namespace Teiresias -Name Native -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError=true, CharSet=System.Runtime.InteropServices.CharSet.Auto)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint flags, uint timeout, out System.UIntPtr result);'
        $res = [UIntPtr]::Zero
        # tell open windows that the environment changed, so a new terminal sees it
        [void][Teiresias.Native]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$res)
      }
      $onPath = $true
    }
    finally { $key.Close() }
    if ($env:Path -notlike "*$Prefix*") { $env:Path = "$env:Path;$Prefix" }
    Write-Ok 'Put it on your PATH'
  }

  Say ''
  if ($upgrading) {
    Say "Teiresias is upgraded to $version at $Prefix. The next start changes each mind's database for $version."
    if ($kept) { Say "The old program is kept beside it, at $kept, until the next upgrade." }
  }
  else { Say "Teiresias $version is installed at $Prefix." }
  if ($onPath) { Say 'It is on your PATH. Open a new terminal window to use it by name.'; $cmd = 'teiresias' }
  else { $cmd = Join-Path $Prefix 'teiresias.cmd' }
  Say ''
  if ($upgrading) { Say "Start it again with: $cmd start    (or, if it runs as a service: $cmd service restart)" }
  else { Say "Next:  $cmd init    to set up, then    $cmd start    to run it." }
}
finally {
  Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
  if ($Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue }
}
