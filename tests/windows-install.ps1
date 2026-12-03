#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $Installer,
    [Parameter(Mandatory)][string] $PreviousInstaller,
    [Parameter(Mandatory)][string] $Version,
    [Parameter(Mandatory)][string] $PreviousVersion,
    [switch] $DisposableAccount
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Run this acceptance test on Windows.' }
$hostedWindows = $env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_OS -eq 'Windows' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted'
if (-not $DisposableAccount -and -not $hostedWindows) {
    throw 'The test installs, upgrades and uninstalls software. Use a fresh Windows test account and pass -DisposableAccount, or run on a GitHub-hosted Windows runner.'
}
if ([semver]$PreviousVersion -ge [semver]$Version) { throw 'PreviousVersion must precede Version.' }
$Installer = (Get-Item -LiteralPath $Installer).FullName
$PreviousInstaller = (Get-Item -LiteralPath $PreviousInstaller).FullName
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$testDriver = Join-Path $PSScriptRoot 'windows-renderer.mjs'

function Find-Registrations([string] $Hive) {
    foreach ($subkey in 'SOFTWARE\Microsoft', 'SOFTWARE\WOW6432Node\Microsoft') {
        $registry = "${Hive}:\$subkey\Windows\CurrentVersion\Uninstall"
        if (Test-Path -LiteralPath $registry) {
            Get-ItemProperty -Path "$registry\*" | Where-Object {
                $_.DisplayName -match '^SoftReg Studio(?:\s+v?\d.*)?$'
            }
        }
    }
}

function Read-Installation([string] $ExpectedVersion) {
    $entries = @(Find-Registrations 'HKCU')
    if ($entries.Count -ne 1 -or $entries[0].DisplayVersion -ne $ExpectedVersion) {
        throw "Expected one per-user SoftReg Studio registration for $ExpectedVersion. Found versions [$($entries.DisplayVersion -join ', ')]."
    }
    $command = $entries[0].UninstallString
    if ($command -notmatch '^\s*"(?<quoted>[^"]+\.exe)"(?:\s|$)|^\s*(?<plain>[^"\r\n]+?\.exe)(?:\s|$)') {
        throw "Missing uninstaller in the per-user registration for $ExpectedVersion."
    }
    $uninstaller = $Matches.quoted ?? $Matches.plain
    $uninstaller = (Get-Item -LiteralPath $uninstaller).FullName
    $relative = [IO.Path]::GetRelativePath($env:LOCALAPPDATA, $uninstaller)
    if ([IO.Path]::IsPathRooted($relative) -or $relative -eq '..' -or $relative.StartsWith('..\')) {
        throw "Expected installation under LOCALAPPDATA. Found $uninstaller."
    }
    $folder = Split-Path -Parent $uninstaller
    foreach ($file in @('SoftReg Studio.exe', 'resources\app.asar', 'resources\engine\studio.py',
            'resources\python\python.exe', 'resources\python\LICENSE.txt',
            'resources\.agents\skills\software-copyright-materials\SKILL.md')) {
        if (-not (Test-Path -LiteralPath (Join-Path $folder $file) -PathType Leaf)) {
            throw "Missing installed file $file in $folder."
        }
    }
    return [PSCustomObject]@{ Folder = $folder; Uninstaller = $uninstaller }
}

function Invoke-Silent([string] $File) {
    $process = Start-Process -FilePath $File -ArgumentList '/S' -PassThru -WindowStyle Hidden
    try {
        if (-not $process.WaitForExit(180000)) {
            if (-not $process.HasExited) { $process.Kill($true) }
            throw "Installer timed out: $File"
        }
        if ($process.ExitCode -ne 0) { throw "Installer exited with $($process.ExitCode): $File" }
    } finally {
        $process.Dispose()
    }
}

function Uninstall-AndVerify($Installation) {
    Invoke-Silent $Installation.Uninstaller
    # NSIS may delegate removal to a temporary uninstaller after the parent exits.
    $deadline = [datetime]::UtcNow.AddSeconds(60)
    do {
        if (@(Find-Registrations 'HKCU').Count -eq 0 -and
            -not (Test-Path -LiteralPath (Join-Path $Installation.Folder 'SoftReg Studio.exe')) -and
            -not (Test-Path -LiteralPath (Join-Path $Installation.Folder 'resources')) -and
            -not (Test-Path -LiteralPath $Installation.Uninstaller)) { return }
        Start-Sleep -Milliseconds 300
    } while ([datetime]::UtcNow -lt $deadline)
    throw "Uninstall did not remove the registration and installed files in $($Installation.Folder)."
}

function Test-InstalledApp($Installation, [string] $Mode) {
    & $node $testDriver (Join-Path $Installation.Folder 'SoftReg Studio.exe') $Mode $fixtureId $project
    if ($LASTEXITCODE -ne 0) { throw "Installed application acceptance failed during $Mode." }
}

if (@(Find-Registrations 'HKCU').Count -gt 0 -or @(Find-Registrations 'HKLM').Count -gt 0) {
    throw 'SoftReg Studio already has an install registration. Use a fresh account or runner.'
}
foreach ($folder in 'SoftReg Studio', 'softreg-studio') {
    foreach ($parent in $env:APPDATA, (Join-Path $env:LOCALAPPDATA 'Programs')) {
        if (Test-Path -LiteralPath (Join-Path $parent $folder)) { throw "Found existing $folder under $parent. Use a fresh test account." }
    }
}

$fixtureId = [guid]::NewGuid().ToString('D')
$project = Join-Path ([IO.Path]::GetTempPath()) "softreg-acceptance-$fixtureId"
New-Item -Path $project -ItemType Directory | Out-Null
Set-Content -LiteralPath (Join-Path $project 'main.py') -Value 'print("packaged engine")' -Encoding utf8NoBOM

Write-Host "Installing $PreviousVersion in the test account"
Invoke-Silent $PreviousInstaller
$previous = Read-Installation $PreviousVersion
Test-InstalledApp $previous 'seed'

Write-Host "Upgrading $PreviousVersion to $Version"
Invoke-Silent $Installer
$current = Read-Installation $Version
if ($previous.Folder -ne $current.Folder) { throw 'Upgrade changed the installation directory.' }
Test-InstalledApp $current 'upgrade'

Write-Host 'Verifying uninstall, reinstall and settings recovery'
Uninstall-AndVerify $current
Invoke-Silent $Installer
$restored = Read-Installation $Version
Test-InstalledApp $restored 'restore'
Uninstall-AndVerify $restored
Write-Host "Passed install, upgrade, packaged application and engine, uninstall and recovery for $Version."
