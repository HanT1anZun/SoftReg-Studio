import base64
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import zlib

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine"))
sys.path.insert(0, str(ROOT / ".agents/skills/software-copyright-materials/scripts"))

import screenshots as shots
from build_docx_from_md import screenshot_paths_from_manifest
import studio


PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
)
JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIs"
    "IxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAA"
    "AAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q=="
)


def png_chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))


class ScreenshotTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="材料截图 ")
        self.addCleanup(tmp.cleanup)
        self.project = Path(tmp.name)
        self.workdir = self.project / "软件著作权申请资料"
        self.images = [self.project / name for name in ("订单首页.png", "收入 报表.png")]
        for image in self.images:
            image.write_bytes(PNG)

    def apply(self, items=(), **payload):
        return shots.apply_screenshots(self.workdir, payload, list(items))

    def imported(self):
        return self.apply(method="user", paths=[str(p) for p in self.images])[1]

    def test_order_selection_manifest_relocation_and_upstream_read(self):
        items = self.imported()
        reverse_ids = [item["id"] for item in reversed(items)]
        method, reverse = self.apply(items, method="user-supplied", order=reverse_ids)
        self.assertNotEqual(shots.screenshot_fingerprint(self.workdir, method, items),
                            shots.screenshot_fingerprint(self.workdir, method, reverse))
        # Import owns a separate copy. Moving the whole export staging directory must
        # keep the selected screenshot available to the real Word builder.
        self.images[0].unlink()
        stage = self.project / "stage"
        stage.mkdir()
        manifest = shots.write_screenshot_manifest(self.workdir, method, reverse, stage)
        self.assertEqual([e["source"] for e in manifest["screenshots"]], [p.name for p in reversed(self.images)])
        published = stage.rename(self.project / "用户发布目录")
        resolved, warnings = screenshot_paths_from_manifest(published / "截图/截图清单.json", published)
        self.assertEqual(warnings, [])
        self.assertEqual([p.read_bytes() for p in resolved], [PNG, PNG])
        method, one = self.apply(reverse, method=method, selected=reverse_ids[:1])
        self.assertEqual(len(shots.write_screenshot_manifest(self.workdir, method, one)["screenshots"]), 1)

    def test_preview_skip_and_switching_methods(self):
        items = self.imported()
        for row in shots.screenshot_view(self.workdir, items):
            self.assertEqual(base64.b64decode(row["previewUrl"].split(",")[1]), PNG)
            self.assertTrue(row["exists"])
        for method in ("auto", "skip"):
            method, retained = self.apply(items, method=method)
            self.assertEqual(items, retained)
            self.assertEqual(shots.write_screenshot_manifest(self.workdir, method, retained)["screenshots"], [])

    @unittest.skipUnless(os.name == "nt", "Windows 原生缩略图编码器")
    def test_large_image_has_embeddable_small_windows_preview(self):
        ihdr = struct.pack(">IIBBBBB", 256, 256, 8, 2, 0, 0, 0)
        scanlines = b"".join(b"\0" + os.urandom(256 * 3) for _ in range(256))
        self.images[0].write_bytes(b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr)
                                   + png_chunk(b"IDAT", zlib.compress(scanlines)) + png_chunk(b"IEND", b""))
        method, items = self.apply(method="user", paths=[str(self.images[0])])
        preview = shots.screenshot_view(self.workdir, items)[0]["previewUrl"]
        self.assertTrue(preview.startswith("data:image/jpeg;base64,"))
        self.assertLess(len(preview), shots.PREVIEW_LIMIT)

    def test_changed_file_blocks_until_deselected_or_reimported(self):
        items = self.imported()
        image = self.workdir / "截图库" / (items[0]["id"] + ".png")
        image.unlink()
        with self.assertRaisesRegex(ValueError, "缺失"):
            shots.screenshot_fingerprint(self.workdir, "user-supplied", items)
        image.write_bytes(PNG[:-12] + png_chunk(b"tEXt", b"Source\0changed") + PNG[-12:])
        with self.assertRaisesRegex(ValueError, "已改变"):
            shots.write_screenshot_manifest(self.workdir, "user-supplied", items)
        method, retained = self.apply(items, method="user", remove=[items[0]["id"]])
        self.assertEqual(len(shots.write_screenshot_manifest(self.workdir, method, retained)["screenshots"]), 1)
        shots.cleanup_removed(self.workdir, items, retained)
        self.assertFalse(image.exists())
        self.assertEqual(self.images[0].read_bytes(), PNG)

    def test_bad_input_rolls_back_only_managed_copies(self):
        self.images[1].write_bytes(b"renamed text file")
        with self.assertRaisesRegex(ValueError, "图片"):
            self.imported()
        self.assertEqual(list((self.workdir / "截图库").iterdir()), [])
        self.assertEqual(self.images[0].read_bytes(), PNG)
        with self.assertRaisesRegex(ValueError, "绝对路径"):
            self.apply(method="user", paths=["some.png"])
        with self.assertRaisesRegex(ValueError, "刷新"):
            self.apply(method="user", remove=["../.."])

    def test_truncated_or_corrupt_png_jpeg_cannot_enter_gallery(self):
        path = self.project / "照片.jpg"
        path.write_bytes(JPEG)
        _, good = self.apply(method="user", paths=[str(path)])
        self.assertTrue(shots.screenshot_view(self.workdir, good)[0]["previewUrl"].startswith("data:image/jpeg;"))
        for name, data in (
            ("坏.png", PNG[:-8]), ("坏.png", PNG[:30] + b"X" + PNG[31:]),
            ("坏.jpg", JPEG[:-2]), ("坏.jpeg", JPEG[:46] + JPEG[-2:]),
        ):
            with self.subTest(name=name, size=len(data)):
                path = self.project / name
                path.write_bytes(data)
                with self.assertRaisesRegex(ValueError, "损坏"):
                    self.apply(good, method="user", paths=[str(path)])
        self.assertEqual(len(list((self.workdir / "截图库").iterdir())), 1)

    def test_autocapture_accepts_only_loopback_http_without_credentials(self):
        urls = ["https://example.com/", "http://127.0.0.1@out.invalid/", "http://[::1]:0/",
                "http://localhost\\@bad.invalid", "file:///a.png", "http://user@localhost/",
                "http://127.0.0.1:99999/", "http://127.0.0.1/\n--config", "http://127.0.0.1.bad/"]
        with patch.object(shots, "check_playwright_cli", side_effect=AssertionError("unexpected probe")):
            for url in urls:
                with self.subTest(url=url), self.assertRaisesRegex(ValueError, "本机"):
                    self.apply(method="auto", url=url)
        for url in ["https://[::1]:443/", "http://localhost:4200/#/订单", "http://127.0.0.2:12/?a=1&b=2"]:
            self.assertEqual(shots._validated_url(url), url)

    def test_failed_version_check_preserves_library_and_working_directory(self):
        items = self.imported()
        cwd = Path.cwd()
        with patch.object(shots, "check_playwright_cli", return_value={"ready": False, "next_action": "缺少固定版本"}):
            with self.assertRaisesRegex(ValueError, "固定版本"):
                self.apply(items, method="auto", url="http://localhost:10001")
        self.assertEqual(Path.cwd(), cwd)
        self.assertEqual(len(list((self.workdir / "截图库").iterdir())), 2)

    def test_automatic_capture_invokes_fixed_commands_then_imports_real_png(self):
        commands = []

        def run(argv, **kwargs):
            commands.append(argv)
            if argv[2] == "open":
                config_path = Path(kwargs["cwd"]) / argv[-1].split("=", 1)[1]
                config = json.loads(config_path.read_text(encoding="utf-8"))
                self.assertIn("127.0.0.1", config["browser"]["launchOptions"]["proxy"]["server"])
            if argv[2] == "screenshot":
                (Path(kwargs["cwd"]) / argv[3].split("=", 1)[1]).write_bytes(PNG)
            return shots.subprocess.CompletedProcess(argv, 0, "", "")

        probe = {"ready": True, "executable": str(self.project / "playwright-cli.exe")}
        url = "http://localhost:5173/#/业务?a=1&b=2"
        with patch.object(shots, "check_playwright_cli", return_value=probe), patch.object(shots.subprocess, "run", run):
            method, items = self.apply(method="auto", url=url)
        self.assertEqual([cmd[2] for cmd in commands], ["open", "resize", "goto", "screenshot", "close"])
        self.assertEqual(commands[2][3:], [url])
        self.assertEqual(items[0]["method"], method)
        self.assertEqual(shots.write_screenshot_manifest(self.workdir, method, items)["screenshots"][0]["url"], url)

    def test_single_request_session_invalidates_manual_and_gallery_snapshots(self):
        def invoke(action, **payload):
            return studio.handle({"project": str(self.project), "action": action, "payload": payload})

        (self.project / "主程序.py").write_text("print('订单')\n", encoding="utf-8")
        view = invoke("material.screenshots", method="user", paths=[str(self.images[0])])
        self.assertFalse(view["confirmations"]["screenshot-method"])
        view = invoke("material.confirm", stage="screenshot-method")
        self.assertTrue(view["confirmations"]["screenshot-method"])
        manifest = json.loads((self.workdir / "截图/截图清单.json").read_text(encoding="utf-8"))
        (self.workdir / "截图" / manifest["screenshots"][0]["path"]).unlink()
        self.assertFalse(invoke("material.load")["confirmations"]["screenshot-method"])
        self.assertTrue(invoke("material.confirm", stage="screenshot-method")["confirmations"]["screenshot-method"])
        (self.workdir / "截图库" / (view["screenshots"][0]["id"] + ".png")).unlink()
        result = invoke("material.preflight")["checks"]
        report = next(c for c in result if c["name"] == "截图方式")
        self.assertEqual(report["status"], "fail")
        self.assertIn("缺失", report["detail"])
        invoke("material.screenshots", method="skip")
        self.assertTrue(invoke("material.confirm", stage="screenshot-method")["confirmations"]["screenshot-method"])
        self.assertEqual(json.loads((self.workdir / "截图/截图清单.json").read_text(encoding="utf-8"))["screenshots"], [])


if __name__ == "__main__":
    unittest.main()
