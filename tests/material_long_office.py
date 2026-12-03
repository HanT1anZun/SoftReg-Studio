"""Opt-in long-project acceptance. Arguments: [OfficeCLI bin dir] [measure-word-pages.ps1]."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

from material_drafts import ROOT, valid_business

import build_docx_from_md as builder
from export_material import builder_adapter
from officecli_backend import OfficeCli, structural_error_count
from source_material import read_code_pages


def request(project, action, **payload):
    message = {"action": "material." + action, "project": str(project), "payload": payload}
    proc = subprocess.run([sys.executable, "-B", "-X", "utf8", str(ROOT / "engine/studio.py")],
                          input=json.dumps(message, ensure_ascii=False), capture_output=True,
                          encoding="utf-8", timeout=1200, check=True)
    response = json.loads(proc.stdout)
    if not response["ok"]:
        raise ValueError(response["error"])
    return response["data"]


def paragraphs(docx):
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    with ZipFile(docx) as archive:
        root = ElementTree.fromstring(archive.read("word/document.xml"))
    return ["".join(s.text or "" for s in p.findall(".//w:t", ns)) for p in root.findall("./w:body/w:p", ns)]


def independent_pagination(qa_root, verifier, files):
    # The QA verifier puts its probe beside its script. Keep that probe in TEMP.
    script = qa_root / "measure-word-pages.ps1"
    shutil.copyfile(verifier, script)
    powershell = shutil.which("pwsh") or Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    command = """
        $ErrorActionPreference = 'Stop'
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        [string[]]$docs = ConvertFrom-Json -InputObject $env:SOFTREG_QA_DOCS
        $data = & $env:SOFTREG_QA_VERIFIER -Document $docs
        $data | ConvertTo-Json
    """
    env = {**os.environ, "SOFTREG_QA_DOCS": json.dumps(files, ensure_ascii=False), "SOFTREG_QA_VERIFIER": str(script)}
    check = subprocess.run([str(powershell), "-NoProfile", "-NonInteractive", "-Command", command], env=env,
                           capture_output=True, encoding="utf-8", errors="replace", timeout=150)
    if check.returncode:
        raise RuntimeError(check.stderr.strip())
    return json.loads(check.stdout)


def verify(qa_root, report):
    cli = OfficeCli()
    assert cli.version == "1.0.151"
    project = qa_root / "软著材料工作台"
    project.mkdir()
    scripts = ROOT / ".agents/skills/software-copyright-materials/scripts"
    for source in sorted(scripts.glob("*.py")):
        shutil.copyfile(source, project / source.name)
    (project / "docs").mkdir()
    shutil.copyfile(ROOT / "docs/development.md", project / "docs/development.md")
    workdir = project / "软件著作权申请资料"
    report.update(project=str(project), officecli=cli.version, checks=[])
    view = request(project, "load")
    report.update(sourceFiles=len(view["files"]), sourceLines=int(view["fields"]["源程序量"]))
    view = request(project, "update", selectedFiles=[item["path"] for item in view["files"]])
    assert len(view["codePreview"]) == 3360
    fields = {"开发完成日期": "2026-12-03", "著作权人": "测试项目", "发表状态": "未发表",
              "开发的硬件环境": "Windows x64 测试机", "运行的硬件环境": "Windows x64 测试机",
              "开发该软件的操作系统": "Windows 11", "软件开发环境 / 开发工具": "Python 3",
              "该软件的运行平台 / 操作系统": "Windows 11", "软件运行支撑环境 / 支持软件": "Python、OfficeCLI"}
    model = valid_business()
    model["source_documents"] = ["docs/development.md"]
    request(project, "update", fields=fields, business=model, screenshotMethod="skip")
    for stage in ("business", "code-selection", "application-fields", "screenshot-method", "markdown"):
        view = request(project, "confirm", stage=stage)
        assert view["confirmations"][stage], stage
    report["checks"] = request(project, "preflight")["checks"]
    assert all(c["status"] == "pass" for c in report["checks"]), report["checks"]
    print("确认和预检通过，开始实际 Word 导出。", flush=True)
    try:
        report["receipt"] = request(project, "export")
    except ValueError as error:
        report["exportError"] = str(error)
        print(error, flush=True)
    draft = workdir / "草稿"
    volumes = {}
    report["volumes"] = volumes
    for part in ("前30页", "后30页"):
        md = draft / f"代码-{part}.md"
        name = f"{view['fields']['软件全称']}-代码({part}).docx"
        if "receipt" in report:
            docx = Path(report["receipt"]["directory"]) / name
        else:
            # Diagnostic outputs stay outside the project and the product's formal directory.
            docx = qa_root / "诊断" / name
            docx.parent.mkdir(exist_ok=True)
            with builder_adapter({}):
                builder.build_code_docx(cli, md, docx, view["fields"]["软件全称"], view["fields"]["版本号"])
        expected = [row for _, rows in read_code_pages(md) for row in rows]
        actual = paragraphs(docx)
        volumes[part] = {
            "file": str(docx), "xmlErrors": structural_error_count(cli.validate(docx)),
            "sourceRows": len(expected), "documentParagraphs": len(actual),
            "matchesEverySourceRow": actual == expected,
        }
    verifier = Path(sys.argv[2]) if len(sys.argv) >= 3 else ROOT / "qa/measure-word-pages.ps1"
    verify_pages(qa_root, verifier, report)


def verify_pages(qa_root, verifier, report):
    volumes = report["volumes"]
    report["word"] = independent_pagination(qa_root, verifier, [item["file"] for item in volumes.values()])
    for native, (part, item) in zip(report["word"][1:], volumes.items(), strict=True):
        assert Path(native["File"]) == Path(item["file"])
        item["pageCount"] = native["Pages"]
        print(part, item["pageCount"], "页", flush=True)
    assert "exportError" not in report, report["exportError"]
    assert not any("未取得 Word 原生页数" in warning for warning in report["receipt"]["warnings"]), report["receipt"]
    for item in volumes.values():
        assert item["pageCount"] == 30, item
        assert item["xmlErrors"] == 0 and item["matchesEverySourceRow"], item


def main():
    if len(sys.argv) > 1:
        os.environ["PATH"] = str(Path(sys.argv[1]).resolve(strict=True)) + os.pathsep + os.environ["PATH"]
    os.environ["OFFICECLI_SKIP_UPDATE"] = "1"
    qa_root = Path(tempfile.mkdtemp(prefix="softreg-long-qa-"))
    target = qa_root / "分页验证.json"
    report = {}
    print(target, flush=True)
    try:
        verify(qa_root, report)
        report["passed"] = True
    except Exception as error:
        report.update(passed=False, error=str(error))
        raise
    finally:
        target.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
