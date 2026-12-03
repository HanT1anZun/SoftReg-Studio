"""Publish only files produced and checked by the pinned OfficeCLI builder."""
import contextlib
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET

import build_docx_from_md as builder
from common import safe_filename
from officecli_backend import OfficeCli, OfficeCliError, TESTED_OFFICECLI_VERSION, json_data

from source_material import read_code_pages
from storage import FINAL, read

MANUAL_LAYOUT_NOTE = ("操作手册按文档鉴别材料一般每页不少于 30 行的口径核对。提交前请在 Word 中复核"
                      "自然末页以及含截图或表格的页面，并结合实际登记要求判断。")

def literal_paragraphs(pages):
    """OfficeCLI expands {page}/{pages} in paragraph.text. Runs carry literal text."""
    commands = []
    for index, paragraph in enumerate(_upstream_paragraphs(pages), start=1):
        props = paragraph["props"]
        line = props.pop("text")
        commands.append(paragraph)
        text = {key: props[key] for key in ("font", "font.ea", "size", "color")}
        commands.append({"command": "add", "parent": f"/body/p[{index}]", "type": "run",
                         "props": {**text, "text": line}})
    return commands


_upstream_paragraphs = builder.code_paragraph_commands


def verify_source_text(cli, path, expected):
    """Read back the actual OfficeCLI document body, preserving spaces and tabs."""
    namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    raw = cli.raw(path, "/document").get("data")
    if not isinstance(raw, str):
        raise OfficeCliError(f"{path.name} 无法读取 Word 正文以核对源码。")
    root = ET.fromstring(raw)
    paragraphs = root.findall(f"./{namespace}body/{namespace}p")
    if len(paragraphs) != len(expected):
        raise OfficeCliError(f"{path.name} 的 Word 段落数量与确认稿不一致。")
    for index, (paragraph, line) in enumerate(zip(paragraphs, expected), start=1):
        actual = "".join(e.text or "" if e.tag == namespace + "t" else "\t"
                         for e in paragraph.iter() if e.tag in (namespace + "t", namespace + "tab"))
        if actual != line or paragraph.find(f".//{namespace}instrText") is not None:
            raise OfficeCliError(f"{path.name} 正文第 {index} 行与确认的源码不一致。")


def office_status():
    try:
        cli = OfficeCli(require_tested_version=False)
    except (OfficeCliError, OSError, subprocess.TimeoutExpired):
        return "fail", f"未能调用 OfficeCLI。请在系统 PATH 中配置 {TESTED_OFFICECLI_VERSION} 版后重启工作台。"
    if cli.version != TESTED_OFFICECLI_VERSION:
        return "fail", f"当前 OfficeCLI 为 {cli.version}，请切换到 {TESTED_OFFICECLI_VERSION} 后重启工作台。"
    return "pass", f"OfficeCLI {cli.version}"


@contextlib.contextmanager
def builder_adapter(measurements):
    # The upstream single-request worker has separate hooks for Markdown parsing,
    # screenshot resolution and the CLI. Keep its actual writer and validators.
    class RecordingCli(OfficeCli):
        def stats(self, output, *, native_page_count=False):
            result = super().stats(output)
            if native_page_count:
                from word_pages import native_page_count as measure
                data = json_data(result)
                measurements[output.name] = measure(output)
                data["pages"] = measurements[output.name]
            return result

    def local_image(raw, workdir, manifest):
        path = manifest.parent / raw
        if not raw or Path(raw).name != raw or not path.is_file():
            raise ValueError("截图清单中的图片无效，请重新确认截图方式。")
        return path

    original = (builder.OfficeCli, builder.parse_code_pages, builder.resolve_screenshot_path,
                builder.code_paragraph_commands)
    try:
        builder.OfficeCli = RecordingCli
        builder.parse_code_pages = read_code_pages
        builder.resolve_screenshot_path = local_image
        builder.code_paragraph_commands = literal_paragraphs
        yield
    finally:
        (builder.OfficeCli, builder.parse_code_pages, builder.resolve_screenshot_path,
         builder.code_paragraph_commands) = original


def build_export(stage: Path, fields: dict):
    issues = builder.confirmation_issues(stage)
    if issues:
        raise ValueError("正式生成前需要重新核对材料。\n" + "\n".join(issues))
    measurements = {}
    name = builder.application_software_name(stage / "草稿")
    version = builder.application_version(stage / "草稿")
    with builder_adapter(measurements):
        try:
            result = builder.build_all(stage, name, version, skip_preview=False)
        except OfficeCliError as exc:
            if "不是要求的 30 页" in str(exc):
                raise OfficeCliError(f"{exc} 在“源代码材料”中调整“每页选材行数”后，重新确认代码、"
                                     "申请表和终稿。少于 30 页可增加行数，超过 30 页可减少行数。") from exc
            raise
    final = stage / FINAL
    manifest = read(stage / "草稿/代码提取清单.json")
    safe_name = safe_filename(name)
    code_docs = ([f"{safe_name}-代码(前30页).docx", f"{safe_name}-代码(后30页).docx"]
                 if manifest["mode"] == "front30_back30" else [f"{safe_name}-代码(全部).docx"])
    expected = ["申请表信息.txt", *code_docs, f"{safe_name}_操作手册.docx", "生成报告.md"]
    if any(not (final / filename).is_file() or not (final / filename).stat().st_size for filename in expected):
        raise ValueError("正式生成未产生完整的 Word、TXT 和生成报告。")
    cli = OfficeCli()
    for filename, markdown in zip(code_docs, manifest["outputs"], strict=True):
        rows = [line for _, page in read_code_pages(stage / "草稿" / markdown) for line in page]
        verify_source_text(cli, final / filename, rows)
    if all(measurements.get(doc) for doc in code_docs):
        actual = sum(measurements[doc] for doc in code_docs)
        if len(code_docs) == 1 and actual >= 60:
            raise ValueError(f"完整源码经 Word 实测为 {actual} 页，需要按前后两卷提交。"
                             "请在源代码材料中调低每页选材行数，再核对代码、申请表和终稿。")
        if actual != int(fields["页数"]):
            raise ValueError(f"Word 实测代码材料为 {actual} 页，已确认的申请表填写了 {fields['页数']} 页。"
                             f"请将登记字段“页数”修改为 {actual}，再确认申请表字段和材料终稿后导出。")
    else:
        result["warnings"].append("未取得 Word 原生页数，请用 Word 核对代码材料页数。")
    with (final / "生成报告.md").open("a", encoding="utf-8") as report:
        report.write("\n- 已通过 OfficeCLI 逐段读回代码 Word，与确认稿的源码物理行逐行比对一致。\n")
        report.write(f"- {MANUAL_LAYOUT_NOTE}\n")
    return expected, result["warnings"]
