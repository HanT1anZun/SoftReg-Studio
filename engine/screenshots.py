"""Store the project's screenshot library and project its selection into an OfficeCLI manifest."""

from __future__ import annotations

import base64
import contextlib
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
from urllib.parse import urlsplit
import uuid
import zlib

from check_playwright_cli import check_playwright_cli
from storage import plain


METHODS = {"playwright-cli", "user-supplied", "skip"}
MIME = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
MAX_IMAGE = 24 * 1024 * 1024
PREVIEW_LIMIT = 64 * 1024


def normalize_method(method: str) -> str:
    if method == "auto":
        return "playwright-cli"
    if method == "user":
        return "user-supplied"
    if not isinstance(method, str) or method not in METHODS:
        raise ValueError("请选择自动截图、自行截图或跳过截图。")
    return method


def _child(folder: Path, name: str) -> Path:
    return plain(plain(folder) / name)


def _library(workdir: Path) -> Path:
    return _child(workdir, "截图库")


def _image_path(library: Path, item: dict) -> Path:
    uid = item.get("id", "")
    suffix = item.get("extension", "")
    if not isinstance(uid, str) or not re.fullmatch("[a-f0-9]{32}", uid) or suffix not in MIME:
        raise ValueError("截图库索引损坏，请重新导入图片。")
    return _child(library, uid + suffix)


def _valid_png(data: bytes) -> bool:
    if not data.startswith(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"):
        return False
    chunks = memoryview(data)
    offset = 8
    has_pixels = False
    while offset + 12 <= len(data):
        size = int.from_bytes(chunks[offset:offset + 4], "big")
        kind = data[offset + 4:offset + 8]
        end = offset + 8 + size
        if end + 4 > len(data) or zlib.crc32(chunks[offset + 4:end]) != int.from_bytes(chunks[end:end + 4], "big"):
            return False
        if kind == b"IDAT" and size:
            has_pixels = True
        if kind == b"IEND":
            return has_pixels and size == 0 and end + 4 == len(data)
        offset = end + 4
    return False


def _valid_jpeg(data: bytes) -> bool:
    if not data.startswith(b"\xff\xd8\xff") or not data.endswith(b"\xff\xd9"):
        return False
    offset = 2
    has_frame = False
    while offset + 4 < len(data) and data[offset] == 0xff:
        offset += 1
        if data[offset] == 0xff:
            continue  # padding between markers
        marker = data[offset]
        size = int.from_bytes(data[offset + 1:offset + 3], "big")
        end = offset + 1 + size
        if size < 2 or end > len(data) - 2:
            return False
        if marker in (0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf):
            has_frame = size >= 8
        if marker == 0xda:  # start of the first compressed scan
            return has_frame and size >= 6 and end < len(data) - 2
        offset = end
    return False


def _checked_image(path: Path) -> bytes:
    if path.suffix.lower() not in MIME or not path.is_file() or not 0 < path.stat().st_size <= MAX_IMAGE:
        raise ValueError(f"请选择 24 MB 以内的 PNG、JPEG 或 WebP 图片：{path.name}")
    with path.open("rb") as stream:
        data = stream.read(MAX_IMAGE + 1)
    suffix = path.suffix.lower()
    valid = (
        (suffix == ".png" and _valid_png(data))
        or (suffix in {".jpg", ".jpeg"} and _valid_jpeg(data))
        or (suffix == ".webp" and data.startswith(b"RIFF") and data[8:12] == b"WEBP"
            and data[12:16] in {b"VP8X", b"VP8 ", b"VP8L"} and len(data) > 24
            and len(data) == 8 + int.from_bytes(data[4:8], "little"))
    )
    if len(data) > MAX_IMAGE or not valid:
        raise ValueError(f"图片内容损坏或与扩展名不符：{path.name}")
    return data


# WIC is shipped with Windows. The script is fixed and paths are passed as data, including
# when the selected filename or the project path contains PowerShell metacharacters.
_WIC_THUMBNAIL = """
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
$img = New-Object Windows.Media.Imaging.BitmapImage
$img.BeginInit()
$img.UriSource = [Uri]::new($env:SOFTREG_THUMB_SOURCE)
$img.DecodePixelWidth = 240
$img.CacheOption = 'OnLoad'
$img.EndInit()
$encoder = New-Object Windows.Media.Imaging.JpegBitmapEncoder
$encoder.QualityLevel = 65
$encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($img))
$out = [IO.File]::Open($env:SOFTREG_THUMB_OUTPUT, 'CreateNew')
try { $encoder.Save($out) } finally { $out.Dispose() }
"""


def _thumbnail(path: Path) -> None:
    if path.stat().st_size <= PREVIEW_LIMIT or os.name != "nt":
        return
    thumb = path.with_suffix(".thumb.jpg")
    shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    env = {**os.environ, "SOFTREG_THUMB_SOURCE": str(path), "SOFTREG_THUMB_OUTPUT": str(thumb)}
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        subprocess.run(
            [str(shell), "-NoProfile", "-NonInteractive", "-EncodedCommand",
             base64.b64encode(_WIC_THUMBNAIL.encode("utf-16-le")).decode("ascii")],
            env=env, cwd=shell.parent, timeout=15, stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW,
        )


def _validated_url(value: str) -> str:
    if not isinstance(value, str) or len(value) > 8192 or re.search(r"[\s\\\x00-\x1f]", value):
        raise ValueError("截图地址必须是完整的本机 HTTP 或 HTTPS 网址。")
    try:
        parsed = urlsplit(value)
        hostname = parsed.hostname
        loopback = hostname == "localhost" or bool(hostname and ipaddress.ip_address(hostname).is_loopback)
        port = parsed.port
    except ValueError:
        loopback = False
    if not loopback or parsed.scheme not in ("http", "https") or parsed.username is not None or port == 0:
        raise ValueError("自动截图仅支持本机回环网址，例如 http://127.0.0.1:5173/。")
    return value


def _cli_command(executable: Path) -> list[str]:
    if os.name != "nt" or executable.suffix.lower() not in {".cmd", ".bat"}:
        return [str(executable)]
    # npm's Windows shim invokes cmd.exe. Run its pinned package entry point through
    # Node directly so URL query strings and user path characters never enter cmd.exe.
    package = executable.parent / "node_modules/@playwright/cli"
    try:
        metadata = json.loads((package / "package.json").read_text(encoding="utf-8"))
        entry = metadata["bin"]
        if isinstance(entry, dict):
            entry = entry["playwright-cli"]
        script = (package / entry).resolve(strict=True)
        node = shutil.which("node.exe")
        if node and script.is_relative_to(package.resolve()):
            return [node, str(script)]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    raise ValueError("无法定位全局 Playwright CLI 的 Node 入口，请修复 @playwright/cli@0.1.20 安装。")


def _capture(urls: list[str], directory: Path) -> list[tuple[Path, str]]:
    # Run the upstream PATH/npm lookup outside the current project. Windows executable
    # search and Playwright config discovery must never pick up a project's own scripts.
    previous = Path.cwd()
    try:
        os.chdir(directory)
        probe = check_playwright_cli()
        if not probe["ready"]:
            raise ValueError(probe["next_action"])
        command = _cli_command(Path(probe["executable"]))
    finally:
        os.chdir(previous)
    session = "-s=softreg-" + uuid.uuid4().hex[:12]

    def run(*args: str) -> None:
        try:
            result = subprocess.run(
                [*command, session, *args], cwd=directory, stdin=subprocess.DEVNULL,
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=45,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise ValueError(f"Playwright CLI 调用失败：{exc}") from exc
        if result.returncode or "### Error" in result.stdout:
            detail = (result.stderr.strip() or result.stdout.strip())[-1200:]
            raise ValueError(f"自动截图失败：{detail or '请检查 Chrome 和本机服务是否可用。'}")

    captured = []
    # A bound, non-listening proxy port refuses off-machine HTTP(S) requests, including
    # redirects. Chrome connects directly only to loopback destinations.
    with socket.socket() as proxy:
        proxy.bind(("127.0.0.1", 0))
        config = {"browser": {"isolated": True, "contextOptions": {"acceptDownloads": False},
                             "launchOptions": {"headless": True, "proxy": {
                                 "server": f"http://127.0.0.1:{proxy.getsockname()[1]}",
                                 "bypass": "localhost,127.0.0.0/8,[::1]"}}}}
        config_file = directory / "softreg.config.json"
        config_file.write_text(json.dumps(config), encoding="utf-8")
        try:
            run("open", "about:blank", "--browser=chrome", "--config=" + config_file.name)
            run("resize", "1440", "900")
            for index, url in enumerate(urls, start=1):
                run("goto", url)
                file = directory / f"{index:02d}-page.png"
                run("screenshot", "--filename=" + file.name)
                if not file.is_file():
                    raise ValueError("Playwright CLI 未生成截图，请检查本机服务并重试。")
                captured.append((file, url))
        finally:
            with contextlib.suppress(ValueError):
                run("close")
    return captured


def _list(payload: dict, key: str) -> list[str]:
    values = payload.get(key, [])
    if not isinstance(values, list) or not all(isinstance(v, str) and v for v in values):
        raise ValueError(f"截图参数 {key} 必须为字符串数组。")
    return values


def apply_screenshots(workdir: Path, payload: dict, items: list[dict]) -> tuple[str, list[dict]]:
    method = normalize_method(payload.get("method"))
    paths = _list(payload, "paths")
    urls = _list(payload, "urls")
    if "url" in payload:
        urls = [payload["url"], *urls]
    urls = [_validated_url(url) for url in urls]
    if (paths and method != "user-supplied") or (urls and method != "playwright-cli"):
        raise ValueError("图片路径用于自行截图，网址用于自动截图。")

    library = _library(workdir)
    result = [dict(item) for item in items]
    known = {item["id"] for item in result}
    for key in ("remove", "order", "selected"):
        ids = _list(payload, key)
        if not set(ids) <= known or len(ids) != len(set(ids)):
            raise ValueError("截图清单已变化，请刷新后重试。")
    removed = set(payload.get("remove", []))
    result = [item for item in result if item["id"] not in removed]
    if "order" in payload:
        order = payload["order"]
        if set(order) != {item["id"] for item in result}:
            raise ValueError("排序时请包含截图库中全部保留的图片。")
        by_id = {item["id"]: item for item in result}
        result = [by_id[uid] for uid in order]
    if "selected" in payload:
        selected = set(payload["selected"])
        for item in result:
            if item["method"] == method:
                item["selected"] = item["id"] in selected

    if not paths and not urls:
        return method, result
    if len(result) + len(paths) + len(urls) > 100:
        raise ValueError("截图库最多保留 100 张图片，请先移除不使用的截图。")
    library.mkdir(parents=True, exist_ok=True)
    added = []
    try:
        with tempfile.TemporaryDirectory(prefix="softreg-capture-") as tmp:
            sources = [(Path(value), "") for value in paths]
            if any(not path.is_absolute() for path, _ in sources):
                raise ValueError("请选择截图图片的绝对路径。")
            if urls:
                sources = _capture(urls, Path(tmp))
            for source, url in sources:
                data = _checked_image(source)
                item = dict(id=uuid.uuid4().hex, extension=source.suffix.lower(), name=source.name,
                            method=method, url=url, selected=True, sha256=hashlib.sha256(data).hexdigest())
                destination = _image_path(library, item)
                with destination.open("xb") as stream:
                    added.append(item)
                    stream.write(data)
                _thumbnail(destination)
    except BaseException:
        cleanup_removed(workdir, added, [])
        raise
    return method, result + added


def cleanup_removed(workdir: Path, before: list[dict], after: list[dict]) -> None:
    library = _library(workdir)
    retained = {item["id"] for item in after}
    for item in before:
        if item["id"] not in retained:
            path = _image_path(library, item)
            path.unlink(missing_ok=True)
            _child(library, path.stem + ".thumb.jpg").unlink(missing_ok=True)


def screenshot_view(workdir: Path, items: list[dict]) -> list[dict]:
    library = _library(workdir)
    view = []
    for item in items:
        path = _image_path(library, item)
        exists = path.is_file()
        preview = ""
        if exists:
            thumb = _child(library, path.stem + ".thumb.jpg")
            source = thumb if thumb.is_file() and thumb.stat().st_size > 0 else path
            if source.stat().st_size <= PREVIEW_LIMIT:
                with contextlib.suppress(OSError, ValueError):
                    encoded = base64.b64encode(_checked_image(source)).decode("ascii")
                    preview = f"data:{MIME[source.suffix]};base64,{encoded}"
            else:
                preview = path.as_uri()
        view.append(dict(id=item["id"], name=item["name"], method=item["method"], selected=item["selected"],
                         url=item.get("url", ""), exists=exists, previewUrl=preview))
    return view


def _selection(workdir: Path, method: str, items: list[dict]):
    library = _library(workdir)
    for item in items:
        if item["method"] != method or not item["selected"] or method == "skip":
            continue
        path = _image_path(library, item)
        if not path.is_file():
            raise ValueError(f"已选截图缺失，请重新导入或取消选择：{item['name']}")
        data = _checked_image(path)
        if hashlib.sha256(data).hexdigest() != item["sha256"]:
            raise ValueError(f"已选截图内容已改变，请重新导入或取消选择：{item['name']}")
        yield item, path, data


def screenshot_fingerprint(workdir: Path, method: str, items: list[dict]) -> str:
    entries = [(item["id"], item["sha256"], item.get("url", "")) for item, _, _ in _selection(workdir, method, items)]
    return hashlib.sha256(json.dumps([method, entries], ensure_ascii=False).encode("utf-8")).hexdigest()


def _write_atomic(path: Path, data: bytes) -> None:
    fd, filename = tempfile.mkstemp(dir=path.parent)
    tmp = Path(filename)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def write_screenshot_manifest(workdir: Path, method: str, items: list[dict], output_dir: Path | None = None) -> dict:
    destination = _child(output_dir or workdir, "截图")
    destination.mkdir(parents=True, exist_ok=True)
    method = normalize_method(method)
    entries = []
    for item, path, data in _selection(workdir, method, items):
        # The builder looks next to the manifest for a bare filename. Maintain a
        # relocatable snapshot independent of future changes in the image library.
        _write_atomic(_child(destination, path.name), data)
        entries.append({"path": path.name, "source": item["name"], "route": "", "url": item.get("url", "")})
    manifest = dict(status="ok" if entries else "empty", method=method, screenshots=entries, errors=[])
    _write_atomic(_child(destination, "截图清单.json"), json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))
    return manifest
