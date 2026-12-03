# Private Microsoft Word instance launched by word_pages.py. No system COM
# registration is used to choose the application because WPS may own its alias.
$ErrorActionPreference = 'Stop'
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
$process = Get-Process -Id ([int]$env:SOFTREG_WORD_PID)
$deadline = [DateTime]::UtcNow.AddSeconds(20)
do {
    Start-Sleep -Milliseconds 250
    $window = [SoftRegWordWindow]::Find($process.Id)
} until ($window -or $process.HasExited -or [DateTime]::UtcNow -ge $deadline)
if (!$window) { throw 'Private Word window unavailable.' }
$word = $window.Application
$exe = (Get-Item -LiteralPath (Join-Path $word.Path 'WINWORD.EXE')).FullName
if ($exe -ine $env:SOFTREG_WORD_EXE -or $window.Document.FullName -ine $env:SOFTREG_WORD_PROBE) {
    throw 'Unexpected Microsoft Word instance or probe document.'
}
try {
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $window.Document.Repaginate()
    if ($window.Document.ComputeStatistics(2) -ne 2) { throw 'Two-page probe failed.' }
    $document = $word.Documents.Open($env:SOFTREG_WORD_DOCUMENT, $false, $true, $false)
    try {
        $document.Repaginate()
        $pages = $document.ComputeStatistics(2)
    } finally { $document.Close(0) }
} finally { $word.Quit(0) }
[Console]::Write($pages)
