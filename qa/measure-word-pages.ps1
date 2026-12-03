[CmdletBinding()]
param([string[]] $Document, [int[]] $ExpectedPages, [switch] $CodeLines)

$ErrorActionPreference = 'Stop'
if ($ExpectedPages -and $ExpectedPages.Count -ne $Document.Count) {
    throw 'One expected page count is required for each document.'
}
$qaLocal = Join-Path $PSScriptRoot '.local'
[void](New-Item -ItemType Directory -Force -Path $qaLocal)
$key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\WINWORD.EXE'
$exe = (Get-Item -LiteralPath $key).GetValue('')
if ((Get-Item -LiteralPath $exe).VersionInfo.CompanyName -ne 'Microsoft Corporation') {
    throw 'The registered WINWORD.EXE does not identify as a Microsoft binary.'
}

# Start a private instance and obtain its object model from its document window.
# On a machine with WPS, creating Word.Application can open Kingsoft instead.
if (-not ('SoftRegWordWindow' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SoftRegWordWindow {
    private delegate bool WindowCallback(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback cb, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr hwnd, WindowCallback cb, IntPtr state);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder cls, int length);
    [DllImport("oleacc.dll")] private static extern int AccessibleObjectFromWindow(
        IntPtr hwnd, uint id, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object result);
    public static object Find(int targetPid) {
        object found = null;
        EnumWindows((top, a) => {
            int pid; GetWindowThreadProcessId(top, out pid);
            if (pid != targetPid) return true;
            EnumChildWindows(top, (wnd, b) => {
                var cls = new StringBuilder(128);
                GetClassName(wnd, cls, cls.Capacity);
                if (cls.ToString() == "_WwG") {
                    var iid = new Guid("00020400-0000-0000-C000-000000000046");
                    if (AccessibleObjectFromWindow(wnd, 0xFFFFFFF0, ref iid, out found) == 0)
                        return false;
                    found = null;
                }
                return true;
            }, IntPtr.Zero);
            return found == null;
        }, IntPtr.Zero);
        return found;
    }
}
'@
}
$probe = Join-Path $qaLocal ("native-probe-" + [guid]::NewGuid().ToString('N') + ".rtf")
$paragraphs = (1..50 | ForEach-Object { "Probe line $_.\par " }) -join ''
Set-Content -Encoding ascii -LiteralPath $probe -Value ('{\rtf1\ansi\paperw11907\paperh16840\margt1440\margb1440\pard\sa0\sb0\sl-360\slmult0 ' + $paragraphs + '}')
$wordProcess = $null
$word = $null
try {
    $wordProcess = Start-Process -FilePath $exe -ArgumentList ('/n /q /a "' + $probe + '"') -PassThru -WindowStyle Hidden
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    do {
        Start-Sleep -Milliseconds 300
        $window = [SoftRegWordWindow]::Find($wordProcess.Id)
    } until ($window -or $wordProcess.HasExited -or [DateTime]::UtcNow -ge $deadline)
    if (!$window) { throw 'No native document window was available from the private WINWORD process.' }
    $word = $window.Application
    $appPath = (Get-Item -LiteralPath (Join-Path $word.Path 'WINWORD.EXE')).FullName
    if ($appPath -ne (Get-Item -LiteralPath $exe).FullName) {
        throw "The document window did not belong to the selected Microsoft Word installation."
    }
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $probeDoc = $window.Document
    $probeDoc.Repaginate()
    $count = $probeDoc.ComputeStatistics(2)
    if ($count -ne 2) { throw "Native two-page probe returned $count." }
    [pscustomobject]@{File='two-page RTF probe'; Version=$word.Version; Build=$word.Build; Engine=$appPath; Pages=$count}
    $index = 0
    foreach ($file in $Document) {
        $filePath = (Resolve-Path -LiteralPath $file).Path
        if ([IO.Path]::GetExtension($filePath) -ne '.docx') { throw "Expected a DOCX: $filePath" }
        $doc = $word.Documents.Open($filePath, $false, $true, $false)
        try {
            $doc.Repaginate()
            $count = $doc.ComputeStatistics(2)
            $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $filePath).Hash.ToLowerInvariant()
            $measurement = [ordered]@{File=$filePath; SHA256=$digest; Version=$word.Version; Build=$word.Build; Engine=$appPath; Pages=$count}
            if ($CodeLines) {
                $measurement.LinesPerPage = @(for ($p=1; $p -le $count; $p++) {
                    $begin = $doc.GoTo(1, 1, $p).Start
                    $end = if ($p -lt $count) { $doc.GoTo(1, 1, $p + 1).Start } else { $doc.Content.End }
                    $doc.Range($begin, $end).ComputeStatistics(1)
                })
            }
            [pscustomobject]$measurement
            if ($ExpectedPages -and $ExpectedPages[$index] -ne $count) {
                throw "Microsoft Word reports $count pages, expected $($ExpectedPages[$index]): $filePath"
            }
        } finally { $doc.Close(0) }
        $index++
    }
} finally {
    if ($word) { $word.Quit(0) }
    if ($wordProcess -and !$wordProcess.HasExited -and !$wordProcess.WaitForExit(4000)) {
        Stop-Process -Id $wordProcess.Id -Force
    }
    Remove-Item -LiteralPath $probe -ErrorAction SilentlyContinue
}
