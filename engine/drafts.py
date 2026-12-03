"""Translate editable Studio data into the pinned material engine's drafts."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

import confirm_stage
import generate_application_info as application
import generate_business_context as business_engine
import generate_manual_draft as manual_engine
from build_docx_from_md import IMAGE_RE, SCREENSHOT_EXTENSIONS
from common import read_json, write_json


def validate_field_patch(patch: dict) -> dict[str, str]:
    if not isinstance(patch, dict):
        raise ValueError("申请表字段应为对象。")
    for key, value in patch.items():
        if key not in application.FIELD_ORDER:
            raise ValueError(f"未知申请表字段：{key}")
        if not isinstance(value, str):
            raise ValueError(f"申请表字段“{key}”需要文本值。")
    return dict(patch)


def field_defaults(analysis: dict, manifest: dict, business: dict | None) -> dict[str, str]:
    """Offer scan facts and confirmed business text for fields the user hasn't edited."""
    fields = dict.fromkeys(application.FIELD_ORDER, "")
    context = business or {}
    fields.update({
        "软件全称": analysis.get("software_name_candidate") or analysis.get("project_name") or "",
        "版本号": application.project_version_candidate(analysis) or "V1.0",
        "软件分类": context.get("software_category") or "应用软件",
        "开发方式": "单独开发",
        "软件说明": "原创",
        "权利范围": "全部权利",
        "权利取得方式": "原始取得",
        "编程语言": analysis.get("language") or "",
        "源程序量": str(application.total_source_line_count(analysis, manifest)),
        "页数": str(application.submitted_code_page_count(manifest)),
        "开发目的": context.get("application_purpose", ""),
        "面向领域 / 行业": context.get("industry", ""),
        "软件的主要功能": context.get("main_functions", ""),
        "软件的技术特点": context.get("technical_characteristics", ""),
    })
    return fields


def normalize_business(
    model: dict, software_name: str, documents: list[dict] | None = None
) -> dict[str, Any]:
    """Validate at the business confirmation gate, retaining the original editable draft."""
    if not isinstance(model, dict):
        raise ValueError("请先填写并保存业务理解 JSON。")
    evidence = {"software_name": software_name, "documents": documents or []}
    try:
        context = business_engine.normalize_model_context(model, evidence, "")
        # The session has already matched these paths against the project scan.
        context["code_recommendations"] = [
            {"path": item["path"], "reason": item["reason"]}
            for item in model.get("code_recommendations", [])
        ]
        if model.get("related_documents"):
            context["related_documents"] = model["related_documents"]
        # Upstream's shape check only checks these lists are nonempty. Validate the
        # actual rows now so generating downstream drafts cannot fail after approval.
        modules = manual_engine.normalize_manual_modules(context, [])
        manual_engine.normalize_system_requirements(context)
        manual_engine.normalize_faq(context, software_name)
        manual_engine.normalize_glossary(context, modules, software_name)
    except (SystemExit, TypeError, AttributeError, KeyError) as exc:
        raise ValueError(f"业务理解字段未满足要求，请核对模型稿。{exc}") from exc
    return context


def write_business(draft_dir: Path, context: dict) -> None:
    draft_dir.mkdir(parents=True, exist_ok=True)
    path = draft_dir / "业务理解.md"
    business_engine.write_context_md(path, context)
    if context.get("code_recommendations"):
        # Indented Markdown preserves literal paths, including backticks and brackets.
        entries = ["## 源码文件建议", ""]
        for item in context["code_recommendations"]:
            entries.extend([f"    {item['path']}", ""])
            entries.extend("    " + line for line in item["reason"].splitlines())
            entries.append("")
        before, header, after = path.read_text(encoding="utf-8").rpartition("\n## 待确认\n")
        path.write_text(before + "\n" + "\n".join(entries) + header + after, encoding="utf-8")
    write_json(draft_dir / "业务理解.json", context)


def write_fields(
    draft_dir: Path, fields: dict, analysis: dict, manifest: dict, business: dict | None
) -> None:
    draft_dir.mkdir(parents=True, exist_ok=True)
    # The upstream Word/TXT pipeline reads one ➤ line per field. Keep multiline
    # text in the editor and join it only in this submission representation.
    projected = {
        key: " ".join(value.splitlines()).strip()
        for key, value in validate_field_patch(fields).items()
    }
    application.write_application_md(draft_dir / "申请表信息.md", projected, analysis, manifest, business)


def field_issues(draft_dir: Path) -> list[str]:
    return confirm_stage.application_field_issues(draft_dir / "申请表信息.md")


def strip_workflow_footer(text: str) -> str:
    """Remove only the exact trailing control fence emitted by the pinned upstream."""
    footer = []
    manual_engine.append_stop(footer)
    pattern = r"(?m)^" + r"\r?\n".join(re.escape(line) for line in footer[:-1]) + r"(?:\r?\n)*\Z"
    return re.sub(pattern, "", text)


def _manual_parts(analysis: dict, fields: dict, business: dict) -> tuple[str, list, list]:
    name = fields.get("软件全称") or business["software_name"]
    version = fields.get("版本号") or "V1.0"
    # Upstream otherwise invents three references when a project has no supplied
    # related_documents. Use the actual evidence list or explicitly show the gap.
    material = business.copy()
    if not material.get("related_documents"):
        material["related_documents"] = [
            {"name": Path(item["path"]).name, "path": item["path"], "description": "项目资料"}
            for item in material.get("source_documents", [])
        ] or [{"name": "暂无配套文档", "target": "—", "description": "本次未提供配套文档"}]
    text, records, modules = manual_engine.build_manual_text(analysis, name, version, material)
    # The command-line worker appends directions for its operator. Only the
    # manual body belongs in the editor and in the official Word document.
    body = strip_workflow_footer(text)
    return body.rstrip() + "\n", records, modules


def generated_manual(analysis: dict, fields: dict, business: dict | None) -> str:
    return _manual_parts(analysis, fields, business)[0] if business else ""


_INTRO = re.compile(
    r"^(.+?)(适用于.+?场景。用户进入系统后，可以围绕实际工作内容完成账号进入、业务创建、过程查看、结果确认和资料管理等操作。)$"
)


def _compact(value: str) -> str:
    return "".join(value.split())


def identity_issues(manual: str, fields: dict) -> list[str]:
    """Check the upstream identity lines while leaving custom prose to the reviewer."""
    name = fields.get("软件全称", "").strip()
    version = fields.get("版本号", "").strip()
    if not name:
        return []
    issues = []
    lines = manual.splitlines()
    title = next((line.strip() for line in lines if line.strip()), "")
    standard = re.fullmatch(r"#\s+(.+?)操作手册", title)
    if standard:
        accepted = {_compact(name), _compact(name + version)}
        if _compact(standard[1]) not in accepted:
            issues.append("操作手册标题的软件名称与申请表不一致。")
    if version:
        for line in lines:
            intro = _INTRO.fullmatch(line)
            if intro and _compact(intro[1]) != _compact(name + version):
                issues.append("操作手册说明中的软件名称或版本号与申请表不一致。")
                break
    return issues


def sync_manual_identity(manual: str, before_fields: dict, after_fields: dict) -> str:
    """Migrate exact upstream identity sentences without replacing names in user prose."""
    old = before_fields.get("软件全称", "").strip()
    new = after_fields.get("软件全称", "").strip()
    old_ver = before_fields.get("版本号") or "V1.0"
    new_ver = after_fields.get("版本号") or "V1.0"
    if not (old and new) or (old, old_ver) == (new, new_ver):
        return manual
    templates = (
        "# {}操作手册",
        "请确保实际运行环境满足以上要求，以保证{}能够正常打开页面、提交操作和展示处理结果。若部署方式、客户端形态或服务器环境与本表不同，应以实际确认的申请表环境字段为准。",
        "用户完成一次完整业务时，通常先进入{}，再选择或创建业务对象，随后按照页面提示处理内容并查看结果。",
    )
    tidy = manual_engine.tidy_manual_output
    known = {tidy(template.format(old)): tidy(template.format(new)) for template in templates}
    output = []
    for part in manual.splitlines(keepends=True):
        line = part.rstrip("\r\n")
        replacement = known.get(line, line)
        intro = _INTRO.fullmatch(line)
        if intro and _compact(intro[1]) == _compact(old + old_ver):
            replacement = tidy(f"{new} {new_ver}{intro[2]}")
        output.append(replacement + part[len(line):])
    return "".join(output)


def _image_issues(text: str, draft_dir: Path) -> list[str]:
    # Upstream resolves Markdown images relative to 草稿. Local files may only
    # come from the screenshot collection managed by this project.
    gallery = (draft_dir.parent / "截图").resolve()
    for match in IMAGE_RE.finditer(text):
        raw = match[2].strip().strip("<>")
        target = re.sub(r"""\s+["'][^"']*["']\s*$""", "", raw).strip()
        if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", target):
            continue  # OfficeCLI's adapter replaces URLs with visible text.
        image = Path(os.path.abspath(draft_dir / target))
        if (not image.is_relative_to(gallery) or not image.resolve().is_relative_to(gallery)
                or image.suffix.lower() not in SCREENSHOT_EXTENSIONS or not image.is_file()):
            return ["手册中引用的本地图片应位于本项目截图库。可将图片导入后使用截图预留位置。"]
    return []


def write_manual(
    draft_dir: Path, manual: str, analysis: dict, fields: dict, business: dict | None
) -> None:
    if not isinstance(manual, str):
        raise ValueError("操作手册需要 Markdown 文本。")
    draft_dir.mkdir(parents=True, exist_ok=True)
    records, modules = [], []
    if business:
        _, records, modules = _manual_parts(analysis, fields, business)
    issues = manual_engine.manual_quality_issues(manual, modules)
    issues.extend(identity_issues(manual, fields))
    issues.extend(_image_issues(manual, draft_dir))
    records.append({"round": len(records) + 1, "action": "工作台当前正文复核", "issues": issues})
    (draft_dir / "操作手册.md").write_text(manual, encoding="utf-8")
    manual_engine.write_review_records(draft_dir, records, modules)


def manual_issues(draft_dir: Path) -> list[str]:
    path = draft_dir / "操作手册自检记录.json"
    if not path.exists():
        return ["缺少操作手册自检记录。"]
    return read_json(path)["rounds"][-1]["issues"]
