"""Exercise the upstream material scripts on the pinned QA fixtures only."""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

from prepare_fixtures import CACHE, LONG_FILES, QA, SCRIPTS

sys.path.insert(0, str(SCRIPTS))
from build_docx_from_md import build_code_docx
from common import read_json, write_json
from confirm_stage import confirm_code_selection
from extract_code_material import extract
from officecli_backend import OfficeCli


CASES = {
    "short-flaskr": ("Flaskr QA", "V3.1.2"),
    "long-datasette": ("Datasette QA", "V0.65.2"),
}


def code_case(name: str, lines_per_page: int) -> None:
    title, version = CASES[name]
    work = CACHE / "cases" / name
    draft = work / "草稿"
    draft.mkdir(parents=True, exist_ok=True)
    selection = draft / "代码文件选择.json"
    candidates = read_json(CACHE / "inventory" / name / selection.name)
    for item in candidates["files"]:
        path = item["path"]
        reason = LONG_FILES.get(path)
        if name == "short-flaskr":
            reason = ("Flaskr 的测试与数据用例，核验短项目所有候选文件均入选。"
                      if path.startswith("tests/") else f"短项目全部源码：{path}。")
        if reason:
            item["selected"] = True
            item["model_reason"] = reason
    write_json(selection, candidates)
    confirm_code_selection(work, "QA 测试夹具的自动化选择，未作登记或真实用户权属确认。")
    manifest = extract(CACHE / "projects" / name, draft, title, version, lines_per_page, selection)
    output = work / "code-evidence"
    output.mkdir(exist_ok=True)
    cli = OfficeCli()
    for md in manifest["outputs"]:
        doc = output / (Path(md).stem + ".docx")
        pages = build_code_docx(cli, draft / md, doc, title, version)
        print(json.dumps({"input": md, "output": str(doc), "draft_pages": pages,
                          "officecli": cli.version}, ensure_ascii=False), flush=True)


def formal_case(name: str, native_evidence: Path) -> None:
    """Run this after measuring the unchanged code layout with Microsoft Word."""
    work = CACHE / "cases" / name
    project = CACHE / "projects" / name
    inputs = QA / "fixtures" / name
    draft = work / "草稿"
    analysis = work / "analysis" / "project.json"
    note = "QA 测试夹具，确认仅限模拟验收；不作登记或真实用户权属确认。"
    answers = read_json(inputs / "answers.json")
    title, version = answers["软件全称"], answers["版本号"]
    records = json.loads(native_evidence.read_text(encoding="utf-8-sig"))
    docs = sorted((work / "code-evidence").glob("*.docx"))
    pages = {Path(row["File"]).resolve(): row for row in records
             if str(row.get("Engine", "")).upper().endswith("WINWORD.EXE") and row.get("SHA256")}
    expected_docs = 2 if name == "long-datasette" else 1
    if len(docs) != expected_docs or any(path.resolve() not in pages for path in docs):
        raise ValueError("Supply the matching verified Microsoft Word page-count evidence")
    counts = []
    for path in docs:
        row = pages[path.resolve()]
        if hashlib.sha256(path.read_bytes()).hexdigest() != row["SHA256"]:
            raise ValueError(f"Code DOCX changed after its Microsoft Word measurement: {path}")
        counts.append(int(row["Pages"]))
    if name == "long-datasette" and counts != [30, 30]:
        raise ValueError(f"Long case needs 30/30 pages; Microsoft Word reported {counts}")
    if name == "short-flaskr" and not 0 < counts[0] < 60:
        raise ValueError(f"Short case must have 1–59 pages: {counts}")
    answers["页数"] = str(sum(counts))
    write_json(work / "qa-answers.json", answers)

    def run(script, *args):
        subprocess.run([sys.executable, "-B", str(SCRIPTS / (script + ".py")),
                        *map(str, args)], check=True)

    def confirm(stage, *options):
        run("confirm_stage", "--workdir", work, "--stage", stage, "--note", note, *options)

    run("check_environment", "--out-dir", work)
    run("analyze_project", "--project", project, "--out", analysis)
    run("generate_business_context", "--project", project, "--analysis", analysis,
        "--software-name", title, "--out-dir", draft, "--model-context", inputs / "model.json")
    confirm("business")
    run("generate_application_info", "--analysis", analysis, "--business-context", draft / "业务理解.json",
        "--code-manifest", draft / "代码提取清单.json", "--answers", work / "qa-answers.json",
        "--software-name", title, "--version", version, "--out-dir", draft)
    confirm("application-fields")
    run("generate_manual_draft", "--analysis", analysis, "--business-context", draft / "业务理解.json",
        "--software-name", title, "--version", version, "--out-dir", draft)
    confirm("screenshot-method", "--method", "skip")
    confirm("markdown")
    run("build_docx_from_md", "--workdir", work, "--software-name", title, "--version", version)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=list(CASES))
    parser.add_argument("--lines-per-page", type=int, default=55)
    parser.add_argument("--formal-with-native-evidence", type=Path)
    args = parser.parse_args()
    if args.formal_with_native_evidence:
        formal_case(args.case, args.formal_with_native_evidence)
    else:
        code_case(args.case, args.lines_per_page)
