"""Run the real Studio screenshot flow against two local pages. Requires Chrome, Playwright CLI 0.1.20 and Pillow."""

import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Thread

from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
PAGES = {"/orders?status=open&owner=qa": "#063c7e", "/notes?part=2": "#d47522"}


class FixturePage(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path not in PAGES:
            self.send_error(404)
            return
        self.server.hits.append(self.path)
        body = f"<meta charset=utf-8><body style='background:{PAGES[self.path]}'><h1>QA fixture</h1>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=ROOT / "engine/studio.py")
    parser.add_argument("--cli-prefix", type=Path)
    args = parser.parse_args()
    env = {**os.environ, "NO_UPDATE_NOTIFIER": "1"}
    if args.cli_prefix:
        env["PATH"] = str(args.cli_prefix.resolve()) + os.pathsep + env["PATH"]
    local = ROOT / "qa/.local"
    local.mkdir(exist_ok=True)
    project = Path(tempfile.mkdtemp(prefix="auto-screenshot-", dir=local)).resolve()
    fields = json.loads((ROOT / "qa/fixtures/short-flaskr/answers.json").read_text(encoding="utf-8"))
    (project / "fixture.py").write_text("print('QA fixture')\n", encoding="utf-8")

    def invoke(action, **payload):
        request = dict(action="material." + action, project=str(project), payload=payload)
        result = subprocess.run([sys.executable, "-B", "-X", "utf8", str(args.engine.resolve())],
                                input=json.dumps(request).encode(), capture_output=True, timeout=240, env=env)
        result.check_returncode()
        reply = json.loads(result.stdout)
        if not reply["ok"]:
            raise RuntimeError(reply["error"])
        return reply["data"]

    invoke("update", fields={"软件全称": fields["软件全称"], "著作权人": fields["著作权人"]})
    with ThreadingHTTPServer(("127.0.0.1", 0), FixturePage) as server:
        server.hits = []
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        urls = [f"http://127.0.0.1:{server.server_port}{page}" for page in PAGES]
        try:
            view = invoke("screenshots", method="playwright-cli", urls=urls)
        finally:
            server.shutdown()
            thread.join()
        assert list(dict.fromkeys(server.hits)) == list(PAGES), server.hits

    assert [shot["url"] for shot in view["screenshots"]] == urls
    assert not view["confirmations"]["screenshot-method"]
    view = invoke("confirm", stage="screenshot-method")
    assert view["confirmations"]["screenshot-method"]
    folder = project / "软件著作权申请资料/截图"
    manifest = json.loads((folder / "截图清单.json").read_text(encoding="utf-8"))
    assert manifest["status"] == "ok" and manifest["method"] == "playwright-cli"
    assert [item["url"] for item in manifest["screenshots"]] == urls
    audit = []
    for shot, entry, (page, color) in zip(view["screenshots"], manifest["screenshots"], PAGES.items(), strict=True):
        assert shot["selected"] and shot["exists"] and shot["method"] == "playwright-cli"
        data = (folder / entry["path"]).read_bytes()
        kind, encoded = shot["previewUrl"].split(",", 1)
        assert kind == "data:image/png;base64" and base64.b64decode(encoded, validate=True) == data
        with Image.open(io.BytesIO(data)) as image:
            assert image.format == "PNG" and image.size == (1440, 900)
            actual = "#%02x%02x%02x" % image.convert("RGB").getpixel((720, 450))
            assert actual == color, (page, actual, color)
        audit.append(dict(route=page, color=color, size=[1440, 900], bytes=len(data),
                          sha256=hashlib.sha256(data).hexdigest()))
    report = project / "audit.json"
    report.write_text(json.dumps(audit, indent=2), encoding="utf-8")
    print(report)
    print(json.dumps(audit))


if __name__ == "__main__":
    main()
