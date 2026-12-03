"""Read an actual Microsoft Word page count without attaching to an open user document."""
from __future__ import annotations

import base64
from functools import lru_cache
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


LOOKUP = r"""
$ErrorActionPreference = 'Stop'
$key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\WINWORD.EXE'
$exe = Get-Item -LiteralPath ((Get-Item -LiteralPath $key).GetValue(''))
if ($exe.Name -ieq 'WINWORD.EXE' -and $exe.VersionInfo.CompanyName -eq 'Microsoft Corporation') {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    [Console]::Write($exe.FullName)
}
"""


def _powershell(script: str, *, timeout: int, env=None) -> str:
    exe = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    proc = subprocess.run(
        [str(exe), "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW, env=env, timeout=timeout, check=True,
    )
    return proc.stdout.decode("utf-8-sig").strip()


@lru_cache(maxsize=1)
def _word_path() -> Path | None:
    path = _powershell(LOOKUP, timeout=10)
    if not path:
        return None
    exe = Path(path)
    return exe if exe.name.lower() == "winword.exe" and exe.is_absolute() and exe.is_file() else None


def _measure(exe: Path, document: Path, directory: Path) -> int | None:
    probe = directory / "page-probe.rtf"
    probe.write_text(
        r"{\rtf1\ansi\paperw11907\paperh16840\margt1440\margb1440\pard\sa0\sb0\sl-360\slmult0 "
        + "".join(rf"Probe line {i}.\par " for i in range(1, 51)) + "}",
        encoding="ascii",
    )
    script = Path(__file__).with_suffix(".ps1").read_text(encoding="utf-8")
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = subprocess.SW_HIDE
    with subprocess.Popen(
        [str(exe), "/n", "/q", "/a", str(probe)], startupinfo=startup, cwd=directory,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    ) as word:
        try:
            env = {**os.environ, "SOFTREG_WORD_PID": str(word.pid), "SOFTREG_WORD_EXE": str(exe),
                   "SOFTREG_WORD_PROBE": str(probe), "SOFTREG_WORD_DOCUMENT": str(document)}
            raw = _powershell(script, timeout=120, env=env)
            return int(raw) if raw.isascii() and raw.isdecimal() and int(raw) > 0 else None
        finally:
            # Retain the process handle across the measurement. This never
            # selects a Word instance by name or by a potentially reused PID.
            try:
                word.wait(timeout=3)
            except subprocess.TimeoutExpired:
                word.kill()


def native_page_count(path: Path) -> int | None:
    if os.name != "nt" or path.suffix.lower() != ".docx" or not path.is_file():
        return None
    try:
        exe = _word_path()
        if exe is not None:
            with TemporaryDirectory(prefix="softreg-word-") as tmp:
                return _measure(exe, path.resolve(strict=True), Path(tmp))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        # Word may be absent, busy with first-run setup, or disallow automation.
        # The caller distinguishes this from a measured count in the export report.
        return None
    return None
