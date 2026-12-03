"""Drive the real one-request Studio material interface against a real QA project."""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

from prepare_fixtures import CACHE, LONG_FILES, QA


def engine_hashes(engine: Path) -> dict[str, str]:
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(engine.parent.iterdir()) if p.suffix.lower() in {".py", ".ps1"}}


def smoke(case: str, engine: Path, worker_python: Path, expected_short_pages: str,
          run: str, check_wrong_page: bool) -> None:
    project = CACHE / "studio-projects" / run / case
    source = CACHE / "projects" / case
    if project.exists():
        raise ValueError(f"Choose a fresh --run identifier: {project}")
    shutil.copytree(source, project)
    inputs = QA / "fixtures" / case
    fields = json.loads((inputs / "answers.json").read_text(encoding="utf-8"))
    model = json.loads((inputs / "model.json").read_text(encoding="utf-8"))
    selection = CACHE / "inventory" / case / "代码文件选择.json"
    files = [item["path"] for item in json.loads(selection.read_text(encoding="utf-8"))["files"]
             if case == "short-flaskr" or item["path"] in LONG_FILES]
    log = CACHE / f"{run}-{case}-rpc.jsonl"

    def record(row):
        with log.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(row, ensure_ascii=False) + "\n")

    def rpc(action: str, payload=None, expect_error=False):
        data = json.dumps({"action": "material." + action, "project": str(project),
                           "payload": payload or {}}, ensure_ascii=False)
        result = subprocess.run([str(worker_python), "-B", str(engine)],
                                input=data.encode("utf-8"), capture_output=True, timeout=900, check=True)
        decoded = json.loads(result.stdout.decode("utf-8-sig"))
        record({"action": action, "stage": (payload or {}).get("stage"),
                "ok": decoded["ok"], "error": decoded.get("error")})
        if expect_error and decoded["ok"]:
            raise AssertionError(f"Unconfirmed export unexpectedly succeeded: {action}")
        if not expect_error and not decoded["ok"]:
            raise RuntimeError(decoded["error"])
        return decoded.get("error") if expect_error else decoded.get("data")

    tested_modules = engine_hashes(engine)
    version = subprocess.check_output([str(worker_python), "--version"], text=True).strip()
    record({"engine": str(engine), "modules": tested_modules,
            "workerPython": str(worker_python), "workerVersion": version})
    start = rpc("load")
    assert start["path"] == str(project)
    assert files and set(files).issubset({f["path"] for f in start["files"]})
    assert rpc("evidence", {"paths": [files[0]]})[0]["path"] == files[0]
    rpc("export", expect_error=True)
    if case == "short-flaskr":
        fields["页数"] = expected_short_pages
    rpc("update", {"fields": fields, "business": model, "selectedFiles": files})
    rpc("screenshots", {"method": "skip"})
    for gate in ("business", "application-fields", "code-selection", "screenshot-method", "markdown"):
        rpc("confirm", {"stage": gate})
    saved = rpc("load")
    assert all(saved["confirmations"].values()) and saved["selectedFiles"] == files
    assert saved["manual"] and saved["screenshotMethod"] == "skip"
    stale = rpc("update", {"manual": saved["manual"] + "\n经核对的 QA 备注。\n"})
    assert not stale["confirmations"]["markdown"]
    rpc("export", expect_error=True)
    rpc("update", {"manual": saved["manual"]})
    rpc("confirm", {"stage": "markdown"})
    checks = rpc("preflight")["checks"]
    record({"preflight": checks})
    assert all(x["status"] == "pass" for x in checks), checks
    export = rpc("export")
    assert all(Path(p).stat().st_size > 0 for p in export["files"])
    record({"export": export})
    if check_wrong_page:
        if case != "short-flaskr":
            raise ValueError("The rejected page-count test uses the short-code case.")
        def snapshot():
            return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in Path(export["directory"]).rglob("*") if p.is_file()}

        prior = snapshot()
        rpc("update", {"fields": {"页数": str(int(expected_short_pages) + 1)}})
        rpc("confirm", {"stage": "application-fields"})
        rpc("confirm", {"stage": "markdown"})
        message = rpc("export", expect_error=True)
        if expected_short_pages not in message or "页" not in message:
            raise AssertionError(f"Unexpected rejection: {message}")
        assert snapshot() == prior, "A failed export changed the previous delivery."
        rpc("update", {"fields": {"页数": expected_short_pages}})
        rpc("confirm", {"stage": "application-fields"})
        rpc("confirm", {"stage": "markdown"})
        record({"wrongPageCountRejected": True, "previousExportUnchanged": True})
    if engine_hashes(engine) != tested_modules:
        raise RuntimeError("The material engine changed during the smoke run. Repeat against the final revision.")
    print(json.dumps(export, ensure_ascii=False))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("case", choices=["short-flaskr", "long-datasette"])
    cli.add_argument("--engine", type=Path, default=QA.parent / "engine/studio.py")
    cli.add_argument("--worker-python", type=Path, default=Path(sys.executable))
    cli.add_argument("--short-pages", default="13")
    cli.add_argument("--run", required=True)
    cli.add_argument("--check-wrong-page", action="store_true")
    args = cli.parse_args()
    if not args.run.isascii() or not args.run.replace("-", "").isalnum():
        cli.error("--run accepts ASCII letters, digits and hyphens")
    smoke(args.case, args.engine.resolve(strict=True), args.worker_python.resolve(strict=True),
          args.short_pages, args.run, args.check_wrong_page)
