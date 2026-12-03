"""Adapt the pinned material skill to a directory explicitly opened in Studio."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from collections import Counter, defaultdict
from pathlib import Path

import analyze_project as analyzer
import common
import extract_code_material as code
import generate_business_context as context
import propose_code_selection as proposal
from confirm_stage import write_confirmation


DEFAULT_LINES_PER_PAGE = 56
EVIDENCE_CHARS = 8_000
PACKAGE_PATHS = ("package.json", "frontend/package.json", "client/package.json", "web/package.json", "app/package.json")
PRIVATE_FILE = re.compile(
    r"(^|[._-])(secrets?|credentials?|passwords?|private[-_]?key|access[-_]?tokens?)([._-]|$)"
)
SKIP_NAMES = {"secrets", "credentials", "venv", "__pypackages__", "id_rsa", "id_dsa",
              "id_ecdsa", "id_ed25519", "token.json", "tokens.json", "service-account.json", "service_account.json"}
SKIP_SUFFIXES = {".env", ".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".kdbx"}


def _skip_name(path: Path) -> bool:
    name = path.name.lower()
    return (common.is_excluded(Path(name)) or name.startswith(".") or name in SKIP_NAMES
            or path.suffix.lower() in SKIP_SUFFIXES or bool(PRIVATE_FILE.search(name)))


def _entry_mode(path: Path) -> int:
    info = path.lstat()
    if getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return 0
    return info.st_mode


def _walk(project: Path):
    def scan_error(error):
        raise ValueError(f"无法读取项目目录，请检查权限：{error.filename}") from error

    for dirname, dirs, files in os.walk(project, onerror=scan_error):
        directory = Path(dirname)
        dirs[:] = sorted(d for d in dirs if not _skip_name(directory / d) and stat.S_ISDIR(_entry_mode(directory / d)))
        for name in sorted(files):
            path = directory / name
            if not _skip_name(path) and stat.S_ISREG(_entry_mode(path)):
                yield path


def _checked_path(project: Path, relative: str) -> Path:
    # Recheck every component when using an inventory after the initial walk.
    path = project
    parts = Path(relative)
    if parts.anchor or not parts.parts or ".." in parts.parts:
        raise ValueError("文件路径超出当前项目。")
    for part in parts.parts:
        path = path / part
        mode = _entry_mode(path)
        if _skip_name(path) or not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
            raise ValueError(f"文件已移动或是不可读取的链接，请重新扫描：{relative}")
    if not stat.S_ISREG(mode):
        raise ValueError(f"文件已移动，请重新扫描：{relative}")
    return path


def _source(path: Path) -> tuple[str, str]:
    with path.open("rb") as stream:
        raw = stream.read(common.MAX_SOURCE_FILE_BYTES + 1)
    if len(raw) > common.MAX_SOURCE_FILE_BYTES:
        raise ValueError(f"源码大小已变化，请重新扫描：{path.name}")
    if raw.startswith((b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")):
        text = raw.decode("utf-32")
    elif raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        text = raw.decode("utf-16")
    else:
        for encoding in ("utf-8-sig", "gb18030", "latin-1"):
            try:
                text = raw.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
    return text, hashlib.sha256(raw).hexdigest()


def _fingerprint(values: list) -> str:
    encoded = json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _is_document(path: Path, project: Path, size: int) -> bool:
    if path.suffix.lower() in common.DOCUMENT_EXTS or path.name.lower().startswith(common.DOCUMENT_FILE_PREFIXES):
        return True
    if path.suffix.lower() in common.KNOWN_SOURCE_HINT_EXTS:
        return False
    return size <= context.MAX_DOCUMENT_FILE_BYTES and common.is_document_candidate(path, project)


def _package(project: Path, documents: dict) -> tuple[dict, str]:
    for relative in PACKAGE_PATHS:
        if relative in documents and documents[relative]["size"] <= common.MAX_SOURCE_FILE_BYTES:
            try:
                package = common.read_json(_checked_path(project, relative))
                if isinstance(package, dict):
                    return package, relative
            except (ValueError, OSError):
                continue
    return {}, ""


def scan(project: Path) -> dict:
    project = project.resolve(strict=True)
    files = []
    documents = {}
    categories = defaultdict(list)
    extensions = Counter()
    routes = {"/"}
    for path in _walk(project):
        relative = path.relative_to(project).as_posix()
        size = path.stat().st_size
        if relative in PACKAGE_PATHS or _is_document(path, project, size):
            # Oversized documents can be listed but the evidence reader never opens them.
            digest = common.file_sha256(path) if size <= context.MAX_DOCUMENT_FILE_BYTES else "oversize"
            documents[relative] = {"size": size, "sha256": digest}
            continue
        if not common.is_source_candidate(path):
            continue
        text, digest = _source(path)
        raw_lines = text.splitlines()
        nonblank = sum(bool(line.strip()) for line in raw_lines)
        if not nonblank:
            continue
        body_lines = len(code.material_code_lines(text))
        marker_lines = len(code.wrap_display_line(code.marker_for(path, project)))
        category = analyzer.classify(path, project)
        categories[category].append(relative)
        extensions[path.suffix.lower()] += 1
        if category in {"route", "page", "entry"} and path.suffix.lower() in common.FRONTEND_EXTS:
            routes.update(analyzer.extract_route_paths(path))
        files.append({"path": relative, "lines": len(raw_lines), "nonblank": nonblank,
                      "materialLines": body_lines + marker_lines, "sha256": digest})
    files.sort(key=lambda item: code.category_weight(project / item["path"], project))

    package, package_path = _package(project, documents)
    # Pass structured dependencies only; a malformed optional manifest must not break scanning.
    deps = {k: v for k, v in package.items() if k in ("dependencies", "devDependencies", "peerDependencies") and isinstance(v, dict)}
    paths = [project / item["path"] for item in files]
    frameworks = analyzer.detect_frameworks(deps, paths, project)
    scripts = package.get("scripts") if isinstance(package.get("scripts"), dict) else {}
    name = str(package.get("name") or "")
    total_lines = sum(item["lines"] for item in files)
    analysis = {
        "project_root": str(project), "project_name": project.name,
        "software_name_candidate": common.normalize_title(name or project.name),
        "package": {"name": name, "path": package_path, "version": str(package.get("version") or "V1.0"),
                    "scripts": scripts, "dependency_names": sorted({dep for group in deps.values() for dep in group})},
        "frameworks": frameworks, "language": analyzer.infer_language(extensions, frameworks),
        "routes": sorted(routes)[:80], "run_command_candidates": analyzer.infer_run_commands(scripts),
        "source": {"file_count": len(files), "line_count": total_lines, "total_file_count": len(files),
                   "total_line_count": total_lines, "extension_counts": dict(extensions),
                   "category_counts": {key: len(items) for key, items in categories.items()},
                   "categorized_files": {key: items[:80] for key, items in categories.items()}},
    }
    source_digest = _fingerprint([(item["path"], item["sha256"]) for item in files])
    doc_hashes = [(path, item["sha256"], item["size"]) for path, item in sorted(documents.items())]
    return {"files": files, "analysis": analysis, "documents": documents, "fingerprint": source_digest,
            "evidenceFingerprint": _fingerprint([source_digest, doc_hashes])}


def evidence(project: Path, inventory: dict, paths: list[str] | None = None) -> list[dict]:
    sources = {item["path"]: item for item in inventory["files"]}
    documents = inventory["documents"]
    allowed = dict.fromkeys([*documents, *sources])
    if paths is None:
        paths = list(allowed)
    if not isinstance(paths, list) or any(not isinstance(path, str) or path not in allowed for path in paths):
        raise ValueError("证据选择包含未列出的文件，请重新选择。")
    result = []
    for relative in dict.fromkeys(paths):
        path = _checked_path(project, relative)
        if relative in sources:
            text, digest = _source(path)
            if digest != sources[relative]["sha256"]:
                raise ValueError(f"源码已变更，请重新加载：{relative}")
        elif path.stat().st_size > context.MAX_DOCUMENT_FILE_BYTES:
            text = "文档已发现，文件过大，未自动提取正文。"
        else:
            if common.file_sha256(path) != documents[relative]["sha256"]:
                raise ValueError(f"文档在扫描后已变更，请重新加载：{relative}")
            text, note = context.read_project_document(path)
            text = text or note
        if len(text) > EVIDENCE_CHARS:
            text = text[:EVIDENCE_CHARS] + "\n（其余内容未包含在证据预览中）"
        result.append({"path": relative, "text": text})
    return result


def _selected(inventory: dict, paths: list[str]) -> list[dict]:
    available = {item["path"]: item for item in inventory["files"]}
    if not isinstance(paths, list) or any(not isinstance(p, str) or p not in available for p in paths):
        raise ValueError("选中的源码包含已移除或未列出的文件，请重新选择。")
    if len(set(paths)) != len(paths):
        raise ValueError("源码选择包含重复路径。")
    return [available[p] for p in paths]


def validate_lines_per_page(value: int) -> int:
    if type(value) is not int or not 50 <= value <= 65:
        raise ValueError("代码每页选材行数必须是 50 至 65 之间的整数。")
    return value


def _pages(rows: int, lines_per_page: int) -> int:
    return (rows + lines_per_page - 1) // lines_per_page


def submitted_pages(inventory: dict, selected_files: list[str], lines_per_page: int = DEFAULT_LINES_PER_PAGE) -> int:
    validate_lines_per_page(lines_per_page)
    rows = sum(item["materialLines"] for item in _selected(inventory, selected_files))
    return min(60, _pages(rows, lines_per_page))


def selection_issue(inventory: dict, selected_files: list[str], lines_per_page: int = DEFAULT_LINES_PER_PAGE) -> str | None:
    try:
        validate_lines_per_page(lines_per_page)
        items = _selected(inventory, selected_files)
    except ValueError as error:
        return str(error)
    if not items:
        return "请选择至少一个有内容的源码文件。"
    included = set(selected_files)
    remaining = [item for item in inventory["files"] if item["path"] not in included]
    selected_rows = sum(item["materialLines"] for item in items)
    if not remaining or selected_rows >= 60 * lines_per_page:
        return None
    available_rows = sum(item["materialLines"] for item in inventory["files"])
    available_pages = _pages(available_rows, lines_per_page)
    sample = "、".join(item["path"] for item in remaining[:5])
    if available_pages < 60:
        return f"项目源码共约 {available_pages} 页，不足 60 页，须选择全部源码。尚缺 {len(remaining)} 个文件：{sample}"
    missing_rows = min(60 * lines_per_page, available_rows) - selected_rows
    return (f"已选约 {_pages(selected_rows, lines_per_page)} 页，候选共约 {available_pages} 页，"
            f"请补选至 60 页，尚需 {missing_rows} 个物理行。可补选：{sample}")


def _submission(project: Path, items: list[dict], lines_per_page: int) -> tuple[list[str], list[str], list[dict]]:
    """Keep bounded slices of one continuous sequence, including both real endpoints."""
    total = sum(item["materialLines"] for item in items)
    split = _pages(total, lines_per_page) >= 60
    front_end = 30 * lines_per_page if split else total
    back_start = max(front_end, total - 30 * lines_per_page) if split else total
    front, back, entries = [], [], []
    offset = 0
    for item in items:
        end = offset + item["materialLines"]
        if offset < front_end or end > back_start:
            path = _checked_path(project, item["path"])
            text, digest = _source(path)
            if digest != item["sha256"]:
                raise ValueError(f"源码在扫描后已变更，请重新加载：{item['path']}")
            rows = code.wrap_display_line(code.marker_for(path, project)) + code.material_code_lines(text)
            if offset < front_end:
                front.extend(rows[:front_end - offset])
            if end > back_start:
                back.extend(rows[max(0, back_start - offset):])
        entries.append({"path": item["path"], "source_sha256": item["sha256"],
                        "source_line_count": item["lines"], "blank_line_count": item["lines"] - item["nonblank"],
                        "selected_line_start": 1, "selected_line_end": item["lines"],
                        "selected_line_count": item["nonblank"], "material_line_count": item["materialLines"],
                        "material_line_start": offset + 1, "material_line_end": end})
        offset = end
    return front, back, entries


def code_preview(project: Path, inventory: dict, selected_files: list[str],
                 lines_per_page: int = DEFAULT_LINES_PER_PAGE) -> list[str]:
    validate_lines_per_page(lines_per_page)
    front, back, _ = _submission(project, _selected(inventory, selected_files), lines_per_page)
    return front + back


def matched_recommendations(inventory: dict, business: dict | None) -> list[dict[str, str]]:
    """Keep the first attributed recommendation for each exact inventory path."""
    suggestions = business.get("code_recommendations") if isinstance(business, dict) else None
    if not isinstance(suggestions, list):
        return []
    available = {item["path"] for item in inventory["files"]}
    matched = {}
    for entry in suggestions:
        if not isinstance(entry, dict):
            continue
        path, reason = entry.get("path"), entry.get("reason")
        if isinstance(path, str) and path in available and isinstance(reason, str) and reason.strip():
            matched.setdefault(path, reason.strip())
    return [{"path": path, "reason": reason} for path, reason in matched.items()]


def _table_cell(text: str) -> str:
    return " ".join(text.splitlines()).replace("\\", "\\\\").replace("|", "\\|")


ORIGIN_LABELS = {"model": "模型建议", "user": "用户选择", "": ""}


def build_code(project: Path, draft_dir: Path, inventory: dict, selected_files: list[str],
               software_name: str, version: str, lines_per_page: int = DEFAULT_LINES_PER_PAGE,
               recommendations: list[dict] | None = None) -> dict:
    """Materialize a selection made by the user after its explicit confirmation."""
    issue = selection_issue(inventory, selected_files, lines_per_page=lines_per_page)
    if issue:
        raise ValueError(issue)
    items = _selected(inventory, selected_files)
    front, back, entries = _submission(project, items, lines_per_page)
    selected_paths = set(selected_files)
    ordered = items + [item for item in inventory["files"] if item["path"] not in selected_paths]
    matched = matched_recommendations(inventory, {"code_recommendations": recommendations})
    reasons = {item["path"]: item["reason"] for item in matched}
    for entry in entries:
        reason = reasons.get(entry["path"], "")
        entry.update(model_reason=reason, selection_origin="model" if reason else "user")
    candidates = []
    for item in ordered:
        relative = item["path"]
        chosen = relative in selected_paths
        reason = reasons.get(relative, "")
        origin = "user" if chosen else ""
        candidates.append({"path": relative, "selected": chosen, "line_count": item["lines"],
                           "source_sha256": item["sha256"], "material_line_count": item["materialLines"],
                           "evidence": proposal.evidence_for(project / relative, project),
                           "model_reason": reason, "selection_origin": "model" if reason else origin})
    selected_rows = sum(item["materialLines"] for item in items)
    all_rows = sum(item["materialLines"] for item in inventory["files"])
    selected_pages = _pages(selected_rows, lines_per_page)
    all_pages = _pages(all_rows, lines_per_page)
    draft_dir.mkdir(parents=True, exist_ok=True)
    selection_path = draft_dir / "代码文件选择.json"
    selection = {"project_root": str(project), "selection_required": True, "model_selection_required": False,
                 "target_pages": 60, "lines_per_page": lines_per_page, "files": candidates,
                 "estimated_selected_lines": selected_rows, "estimated_selected_pages": selected_pages,
                 "estimated_all_candidate_lines": all_rows, "estimated_all_candidate_pages": all_pages}
    write_confirmation(selection_path, selection, "user_confirmed", "用户在工作台确认完整源码文件选择。")
    lines = ["# 代码文件候选清单", "", f"用户已确认 {len(items)} 个文件，选中源码约 {selected_pages} 页。", "",
             "| 文件 | 源码行数 | 文件类型 | 抽取 | 选材来源 | 模型理由 |", "| --- | ---: | --- | --- | --- | --- |"]
    for item in candidates:
        label = "已选" if item["selected"] else "未选"
        lines.append(f"| {_table_cell(item['path'])} | {item['line_count']} | {item['evidence']} | {label} | "
                     f"{ORIGIN_LABELS[item['selection_origin']]} | {_table_cell(item['model_reason'])} |")
    (draft_dir / "代码文件候选清单.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    outputs = {}
    if back:
        outputs["代码-前30页.md"] = ("代码材料（前30页）", front, 1)
        outputs["代码-后30页.md"] = ("代码材料（后30页）", back, 31)
    else:
        outputs["代码-全部.md"] = ("代码材料（全部）", front, 1)
    page_counts = {}
    for filename, (title, rows, start) in outputs.items():
        pages = code.paginate(rows, lines_per_page)
        code.write_pages_md(draft_dir / filename, title, software_name, version, list(enumerate(pages, start=start)))
        page_counts[filename] = [len(page) for page in pages]
    for stale in common.KNOWN_CODE_DRAFTS - outputs.keys():
        (draft_dir / stale).unlink(missing_ok=True)
    manifest = {
        "software_name": software_name, "version": version, "project_root": str(project),
        "file_count": len(items), "material_line_count": selected_rows,
        "source_line_count": sum(item["lines"] for item in items),
        "selected_source_line_count": sum(item["nonblank"] for item in items),
        "lines_per_page": lines_per_page, "max_code_columns": code.MAX_CODE_COLUMNS,
        "total_pages": selected_pages, "submitted_page_count": min(60, selected_pages),
        "target_pages": 60, "available_candidate_line_count": all_rows, "available_candidate_pages": all_pages,
        "supplement_status": "候选源码可达到前30页/后30页要求" if back else "候选源码不足60页，按全部代码材料生成",
        "mode": "front30_back30" if back else "all_under_60_pages", "selection_file": selection_path.name,
        "outputs": list(outputs), "files": entries, "safe_software_filename": common.safe_filename(software_name),
        "page_line_counts": page_counts,
    }
    common.write_json(draft_dir / "代码提取清单.json", manifest)
    manifest_md = draft_dir / "代码提取清单.md"
    code.write_manifest_md(manifest_md, manifest)
    with manifest_md.open("a", encoding="utf-8") as handle:
        handle.write("\n## 选材来源\n\n| 文件 | 选材来源 | 模型理由 |\n| --- | --- | --- |\n")
        for item in entries:
            handle.write(f"| {_table_cell(item['path'])} | {ORIGIN_LABELS[item['selection_origin']]} | "
                         f"{_table_cell(item['model_reason'])} |\n")
    return manifest


def read_code_pages(md_path: Path) -> list[tuple[int, list[str]]]:
    """Use the extraction manifest so Markdown examples in source remain literal code."""
    manifest = common.read_json(md_path.parent / "代码提取清单.json")
    counts = manifest["page_line_counts"][md_path.name]
    lines = md_path.read_text(encoding="utf-8").splitlines()
    cursor = 5  # Title, blank, software name, version, blank.
    pages = []
    first_page = 31 if md_path.name == "代码-后30页.md" else 1
    for index, count in enumerate(counts, start=first_page):
        end = cursor + 3 + count
        if (lines[cursor:cursor + 3] != [f"## 第 {index} 页", "", "```text"]
                or lines[end:end + 1] != ["```"]):
            raise ValueError(f"代码草稿与提取清单不符，请重新确认源码：{md_path.name}")
        pages.append((index, lines[cursor + 3:end]))
        cursor = end + 2
    if cursor - 1 != len(lines):
        raise ValueError(f"代码草稿末尾与清单不符：{md_path.name}")
    return pages
