"""One locked Studio request, operating on a single project's local materials."""
from __future__ import annotations

from pathlib import Path
import re
import tempfile
import shutil

import common
import confirm_stage
import drafts
from export_material import build_export, office_status, MANUAL_LAYOUT_NOTE
import screenshots
import source_material as source
from storage import (DRAFT, FINAL, METHOD_RECORD, SHOTS, STATE, digest, files, plain,
                     publish, read, staging, target, write)

STAGES = ("business", "application-fields", "code-selection", "screenshot-method", "markdown")
LABELS = dict(zip(STAGES, ("业务理解", "申请表字段", "代码选材", "截图方式", "材料终稿")))
CODE_FILES = ["代码文件选择.json", "代码文件候选清单.md", "代码提取清单.md", "代码提取清单.json",
              *sorted(common.KNOWN_CODE_DRAFTS)]
NOTE = "用户已在 SoftReg Studio 核对并确认。"


def hashes(folder, names):
    result = {}
    for name in names:
        path = target(folder, name)
        result[name] = common.file_sha256(path) if path.is_file() else None
    return result


def initial_state(workdir, inventory):
    paths = [f["path"] for f in inventory["files"]]
    selection = paths if source.submitted_pages(inventory, paths) < 60 else []
    state = dict(schema=1, overrides={}, business=None, context=None, selectedFiles=selection,
                 codeLinesPerPage=source.DEFAULT_LINES_PER_PAGE,
                 manualEdited=False, screenshotItems=[], screenshotMethod="", confirmed={}, lastExport={})
    # Import editable content from an existing upstream workdir. Fresh Studio
    # confirmations bind it to the current source tree and screenshot library.
    def prior(name):
        return target(workdir, f"{DRAFT}/{name}")
    app = prior("申请表信息.md")
    if app.is_file():
        for line in app.read_text(encoding="utf-8-sig").splitlines():
            field, sep, value = line.removeprefix("➤").partition("：")
            if sep and line.startswith("➤") and field in drafts.application.FIELD_ORDER:
                state["overrides"][field] = value
        # Imported upstream projects can already have official documents from
        # an older selection mode. Track their exact filenames and contents.
        name = state["overrides"].get("软件全称")
        if name and prior("代码提取清单.json").is_file():
            stem = common.safe_filename(name)
            known = [f"{stem}-代码({label}).docx" for label in ("全部", "前30页", "后30页")]
            known.extend([f"{stem}_操作手册.docx", "申请表信息.txt", "生成报告.md"])
            rel = [f"{FINAL}/{n}" for n in known]
            rel.extend(f"{FINAL}/预览/{Path(n).stem}.png" for n in known if n.endswith(".docx"))
            state["lastExport"] = {p: h for p, h in hashes(workdir, rel).items() if h}
    model = prior("业务模型初稿.json")
    if not model.is_file():
        model = prior("业务理解.json")
    if model.is_file():
        state["business"] = read(model)
    if prior("代码文件选择.json").is_file():
        selected = read(prior("代码文件选择.json")).get("files", [])
        allowed = set(paths)
        state["selectedFiles"] = list(dict.fromkeys(
            e["path"] for e in selected if isinstance(e, dict) and e.get("selected") and e.get("path") in allowed))
    state["manualEdited"] = prior("操作手册.md").is_file()
    return state


class Session:
    def __init__(self, project, workdir, control):
        self.project, self.workdir, self.control = project, workdir, control
        self.inventory = source.scan(project)
        path = plain(workdir / STATE)
        if path.exists():
            self.state = read(path)
            if not isinstance(self.state, dict) or self.state.get("schema") != 1:
                raise ValueError("此项目的工作台数据版本无法识别，请检查工作台版本。")
        else:
            self.state = initial_state(workdir, self.inventory)
        if not self.state.get("manualFooterMigrated"):
            with staging(workdir, control) as (stage, baseline):
                if not (stage / DRAFT / "申请表信息.md").exists():
                    self.write_fields(stage)
                manual_path = stage / DRAFT / "操作手册.md"
                if manual_path.is_file():
                    raw = manual_path.read_bytes().decode("utf-8")
                    clean = drafts.strip_workflow_footer(raw)
                    if clean != raw:
                        manual_path.write_bytes(clean.encode("utf-8"))
                        self.state["confirmed"].pop("markdown", None)
                self.state["manualFooterMigrated"] = True
                write(stage / STATE, self.state)
                publish(workdir, control, stage, baseline)

    @property
    def selected(self):
        available = {f["path"] for f in self.inventory["files"]}
        return [p for p in self.state["selectedFiles"] if p in available]

    @property
    def code_lines(self):
        return source.validate_lines_per_page(self.state.get("codeLinesPerPage", source.DEFAULT_LINES_PER_PAGE))

    def estimate(self):
        pages = source.submitted_pages(self.inventory, self.selected, lines_per_page=self.code_lines)
        selected = set(self.selected)
        rows = sum(f["materialLines"] for f in self.inventory["files"] if f["path"] in selected)
        return {"submitted_page_count": pages, "total_pages": (rows + self.code_lines - 1) // self.code_lines,
                "mode": "front30_back30" if pages == 60 else "all_under_60_pages"}

    def fields(self):
        default = drafts.field_defaults(self.inventory["analysis"], self.estimate(), self.state["context"])
        return {**default, **self.state["overrides"]}

    def write_fields(self, stage):
        drafts.write_fields(stage / DRAFT, self.fields(), self.inventory["analysis"],
                            self.estimate(), self.state["context"])

    def manual(self, folder):
        path = target(folder, f"{DRAFT}/操作手册.md")
        return path.read_text(encoding="utf-8") if path.is_file() else ""

    def write_manual(self, stage, text):
        drafts.write_manual(stage / DRAFT, text, self.inventory["analysis"], self.fields(), self.state["context"])

    def signatures(self, folder):
        draft = plain(folder / DRAFT)
        fields = self.fields()
        model = self.state["business"]
        business = digest([model, fields["软件全称"], self.inventory["evidenceFingerprint"],
                           hashes(draft, ["业务理解.md", "业务理解.json", "业务模型初稿.json"])])
        code = digest([self.selected, source.matched_recommendations(self.inventory, model), self.code_lines,
                       self.inventory["fingerprint"], fields["软件全称"], fields["版本号"],
                       hashes(draft, CODE_FILES)])
        application = digest([business, fields, self.code_lines, hashes(draft, ["申请表信息.md", "申请表字段确认.json"])])
        self.screenshot_error = ""
        try:
            pictures = screenshots.screenshot_fingerprint(self.workdir, self.state["screenshotMethod"],
                                                           self.state["screenshotItems"])
        except ValueError as exc:
            pictures = None
            self.screenshot_error = str(exc)
        shot_files = [f"{SHOTS}/截图清单.json", *(f"{SHOTS}/{name}" for name in self.state.get("snapshotHashes", {}))]
        shot = digest([pictures, hashes(folder, [METHOD_RECORD, *shot_files])]) if pictures else ""
        rest = [p.relative_to(draft).as_posix() for p in files(draft)
                if p.suffix.lower() in {".json", ".md"}]
        markdown = digest([business, code, application, shot, hashes(draft, rest)])
        return dict(zip(STAGES, (business, application, code, shot, markdown)))

    def confirmations(self, folder):
        current = self.signatures(folder)
        valid = {key: bool(sig) and self.state["confirmed"].get(key) == sig for key, sig in current.items()}
        valid["application-fields"] &= valid["business"]
        valid["markdown"] &= all(valid[key] for key in STAGES[:-1])
        return valid

    def view(self):
        return dict(path=str(self.project), fields=self.fields(), manual=self.manual(self.workdir),
                    files=[{"path": f["path"], "lines": f["lines"]} for f in self.inventory["files"]],
                    business=self.state["business"], selectedFiles=self.selected,
                    codeRecommendations=source.matched_recommendations(self.inventory, self.state["business"]),
                    confirmations=self.confirmations(self.workdir), screenshotMethod=self.state["screenshotMethod"],
                    screenshots=screenshots.screenshot_view(self.workdir, self.state["screenshotItems"]),
                    codeLinesPerPage=self.code_lines,
                    codePreview=source.code_preview(self.project, self.inventory, self.selected,
                                                   lines_per_page=self.code_lines))

    def update(self, stage, payload):
        allowed = {"fields", "business", "manual", "selectedFiles", "screenshotMethod", "codeLinesPerPage"}
        if set(payload) - allowed:
            raise ValueError("材料更新包含未知字段。")
        before = self.fields()
        if "business" in payload:
            model = payload["business"]
            if model is not None and not isinstance(model, dict):
                raise ValueError("业务理解应为 JSON 对象。")
            if model != self.state["business"]:
                self.state["business"] = model
                write(stage / DRAFT / "业务模型初稿.json", model)
        if "codeLinesPerPage" in payload:
            self.state["codeLinesPerPage"] = source.validate_lines_per_page(payload["codeLinesPerPage"])
        if "selectedFiles" in payload:
            source.submitted_pages(self.inventory, payload["selectedFiles"], lines_per_page=self.code_lines)
            self.state["selectedFiles"] = payload["selectedFiles"]
        if "fields" in payload:
            self.state["overrides"].update(drafts.validate_field_patch(payload["fields"]))
        if "screenshotMethod" in payload:
            self.state["screenshotMethod"] = screenshots.normalize_method(payload["screenshotMethod"])
        after = self.fields()
        if before != after or "fields" in payload:
            self.write_fields(stage)
        text = self.manual(stage)
        if "manual" in payload:
            text = payload["manual"]
            self.state["manualEdited"] = True
            self.write_manual(stage, text)
        elif text and any(before[key] != after[key] for key in ("软件全称", "版本号")):
            text = drafts.sync_manual_identity(text, before, after)
            self.write_manual(stage, text)

    def field_issues(self, stage):
        issues = drafts.field_issues(stage / DRAFT)
        if self.estimate()["submitted_page_count"] == 60 and self.fields()["页数"] != "60":
            issues.append("前、后两卷合计 60 页，请将申请表“页数”填写为 60。")
        return issues

    def confirm(self, stage, key):
        if key not in STAGES:
            raise ValueError("确认阶段无效。")
        draft = stage / DRAFT
        fields = self.fields()
        if key == "business":
            # The model service owns provenance; preserve only referenced document
            # names when creating the manual's list of related project documents.
            raw = self.state["business"]
            docs = self.inventory["documents"]
            refs = (raw or {}).get("source_documents", [])
            references = []
            if isinstance(refs, list):
                for item in refs:
                    path = item.get("path") if isinstance(item, dict) else item
                    if isinstance(path, str) and path in docs:
                        references.append({"path": path, "size": docs[path]["size"]})
            reviewed = dict(raw, code_recommendations=source.matched_recommendations(self.inventory, raw)) if raw else raw
            ctx = drafts.normalize_business(reviewed, fields["软件全称"], references)
            self.state["context"] = ctx
            write(draft / "业务模型初稿.json", raw)
            drafts.write_business(draft, ctx)
            confirm_stage.confirm_business(stage, NOTE)
            self.write_fields(stage)
            manual = (self.manual(stage) if self.state["manualEdited"] else
                      drafts.generated_manual(self.inventory["analysis"], self.fields(), ctx))
            self.write_manual(stage, manual)
        elif key == "application-fields":
            if not self.confirmations(stage)["business"]:
                raise ValueError("请先确认当前业务理解。")
            self.write_fields(stage)
            issues = self.field_issues(stage)
            if issues:
                raise ValueError("\n".join(issues))
            confirm_stage.confirm_application_fields(stage, NOTE)
        elif key == "code-selection":
            source.build_code(self.project, draft, self.inventory, self.selected, fields["软件全称"],
                              fields["版本号"], lines_per_page=self.code_lines,
                              recommendations=source.matched_recommendations(self.inventory, self.state["business"]))
        elif key == "screenshot-method":
            method = self.state["screenshotMethod"]
            if not method:
                raise ValueError("请先选择截图方式。")
            manifest = screenshots.write_screenshot_manifest(self.workdir, method, self.state["screenshotItems"], output_dir=stage)
            retained = {e["path"] for e in manifest["screenshots"]}
            old_snapshots = self.state.get("snapshotHashes", {})
            for name, checksum in old_snapshots.items():
                if name not in retained and re.fullmatch(r"[a-f0-9]{32}\.(png|jpg|jpeg|webp)", name):
                    path = target(stage / SHOTS, name)
                    if path.is_file() and common.file_sha256(path) == checksum:
                        path.unlink()
            self.state["snapshotHashes"] = hashes(stage / SHOTS, retained)
            confirm_stage.confirm_screenshot_method(stage, NOTE, method)
        else:
            valid = self.confirmations(stage)
            missing = [LABELS[k] for k in STAGES[:-1] if not valid[k]]
            if missing:
                raise ValueError("请先确认" + "、".join(missing) + "。")
            self.write_manual(stage, self.manual(stage))
            issues = drafts.manual_issues(draft)
            if issues:
                raise ValueError("操作手册需修订。\n" + "\n".join(issues))
            confirm_stage.confirm_markdown(stage, NOTE)
        self.state["confirmed"][key] = self.signatures(stage)[key]

    def change(self, action, payload):
        old_items = self.state["screenshotItems"]
        old_snapshots = self.state.get("snapshotHashes", {})
        with staging(self.workdir, self.control) as (stage, baseline):
            try:
                if action == "material.update":
                    self.update(stage, payload)
                elif action == "material.screenshots":
                    method, items = screenshots.apply_screenshots(self.workdir, payload, old_items)
                    self.state.update(screenshotMethod=method, screenshotItems=items)
                else:
                    self.confirm(stage, payload.get("stage"))
                valid = self.confirmations(stage)
                self.state["confirmed"] = {k: sig for k, sig in self.state["confirmed"].items() if valid[k]}
                write(stage / STATE, self.state)
                removals = [f"{DRAFT}/{name}" for name in common.KNOWN_CODE_DRAFTS if not (stage / DRAFT / name).exists()]
                if action == "material.confirm" and payload.get("stage") == "screenshot-method":
                    removals.extend(f"{SHOTS}/{name}" for name in old_snapshots
                                    if re.fullmatch(r"[a-f0-9]{32}\.(png|jpg|jpeg|webp)", name)
                                    and not (stage / SHOTS / name).exists())
                publish(self.workdir, self.control, stage, baseline, removals)
            except BaseException:
                screenshots.cleanup_removed(self.workdir, self.state["screenshotItems"], old_items)
                raise
        screenshots.cleanup_removed(self.workdir, old_items, self.state["screenshotItems"])
        return self.view()

    def preflight(self):
        current = self.confirmations(self.workdir)
        checks = []
        for key in STAGES:
            issues = []
            if key == "application-fields":
                issues = self.field_issues(self.workdir)
            elif key == "code-selection":
                issue = source.selection_issue(self.inventory, self.selected, lines_per_page=self.code_lines)
                issues = [issue] if issue else []
            elif key == "screenshot-method" and self.screenshot_error:
                issues = [self.screenshot_error]
            elif key == "markdown":
                issues = drafts.manual_issues(self.workdir / DRAFT)
            if not current[key]:
                issues.insert(0, "请核对当前内容并确认。")
            checks.append(dict(name=LABELS[key], status="fail" if issues else "pass",
                               detail="\n".join(issues) if issues else "已核对，内容指纹一致。"))
            if key == "markdown":
                checks[-1]["detail"] += "\n" + MANUAL_LAYOUT_NOTE
        status, detail = office_status()
        checks.append(dict(name="OfficeCLI", status=status, detail=detail))
        return {"checks": checks}

    def export(self):
        issues = [c for c in self.preflight()["checks"] if c["status"] == "fail"]
        if issues:
            raise ValueError("暂不能导出。\n" + "\n".join(c["name"] + "：" + c["detail"] for c in issues))
        with staging(self.workdir, self.control, track_final=True) as (stage, baseline):
            if not self.confirmations(stage)["markdown"]:
                raise ValueError("材料在导出准备期间已改变。请重新核对并确认材料。")
            names, warnings = build_export(stage, self.fields())
            # External editors and source control are outside Studio's process lock.
            # Revalidate live inputs before replacing the last successful export.
            self.inventory = source.scan(self.project)
            if not self.confirmations(self.workdir)["markdown"]:
                raise ValueError("导出期间项目内容已改变。请重新核对并确认材料。")
            with tempfile.TemporaryDirectory(dir=self.control, prefix="发布-") as tmp:
                release = Path(tmp)
                shutil.move(stage / FINAL, release / FINAL)
                current = {p.relative_to(release).as_posix(): common.file_sha256(p) for p in files(release / FINAL)}
                removals = []
                for rel, checksum in self.state["lastExport"].items():
                    if rel not in current and Path(rel).parts[0] == FINAL:
                        path = target(self.workdir, rel)
                        if path.is_file() and common.file_sha256(path) == checksum:
                            removals.append(rel)
                self.state["lastExport"] = current
                write(release / STATE, self.state)
                publish(self.workdir, self.control, release, baseline, removals)
        directory = self.workdir / FINAL
        return dict(directory=str(directory), files=[str(directory / n) for n in names], warnings=warnings)
