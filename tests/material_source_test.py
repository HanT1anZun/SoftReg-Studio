"""Regression tests for Studio's source submission and per-file evidence."""

import os
import shutil
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / ".agents/skills/software-copyright-materials/scripts"
sys.path[:0] = [str(ROOT / "engine"), str(SCRIPTS)]

import common
import source_material as source


class SourceMaterialTests(unittest.TestCase):
    def setUp(self):
        self.sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(self.sandbox.cleanup)
        self.project = Path(self.sandbox.name) / "中文项目 空格"
        self.project.mkdir()
        self.drafts = self.project / "软件著作权申请资料/草稿"

    def write(self, relative, content, encoding="utf-8"):
        target = self.project / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding=encoding)
        return target

    def contents(self, name):
        return [line for _, page in source.read_code_pages(self.drafts / name) for line in page]

    def build(self, inventory, paths):
        return source.build_code(self.project, self.drafts, inventory, paths, "中文软件", "V1.0")

    def test_real_upstream_source_chinese_path_and_scoped_evidence(self):
        # Use an actual application module, including its non-ASCII strings.
        shutil.copyfile(SCRIPTS / "extract_code_material.py", self.project / "代码抽取.py")
        self.write("脚本/未知语言.customlang", "调用(订单)\n", "gb18030")
        self.write("package.json", '{"name":"archive-ui","version":"1.2","dependencies":{"vue":"3"}}')
        self.write("docs/流程.notes", "从列表中选择项目后查看登记信息。")
        self.write("node_modules/vendor.js", "excluded()")
        self.write(".git/objects/example", "excluded()")
        self.write("client-key.pem", "excluded()")
        self.write("credentials.json", '{"token":"secret"}')
        self.write("credentials/README.md", "private")
        self.write("env.production.env", "private")
        self.write("软件著作权申请资料/正式资料/申请表信息.txt", "不属于证据")
        doc = self.project / "设计文档.docx"
        with zipfile.ZipFile(doc, "w") as archive:
            archive.writestr("word/document.xml", '<doc xmlns:w="urn:word"><w:p><w:t>总体设计正文</w:t></w:p></doc>')
        inventory = source.scan(self.project)
        paths = [item["path"] for item in inventory["files"]]
        self.assertCountEqual(paths, ["代码抽取.py", "脚本/未知语言.customlang"])
        self.assertEqual(inventory["analysis"]["package"]["version"], "1.2")
        self.assertIn("Vue", inventory["analysis"]["frameworks"])
        self.assertEqual(source.evidence(self.project, inventory, ["设计文档.docx"]),
                         [{"path": "设计文档.docx", "text": "总体设计正文"}])
        self.assertEqual(source.evidence(self.project, inventory, []), [])
        with self.assertRaises(ValueError):
            source.evidence(self.project, inventory, ["credentials.json"])
        self.assertIn("尚缺", source.selection_issue(inventory, paths[:1]))
        with self.assertRaisesRegex(ValueError, "不足 60"):
            self.build(inventory, paths[:1])
        manifest = self.build(inventory, paths)
        self.assertEqual(manifest["outputs"], ["代码-全部.md"])
        self.assertTrue(common.confirmation_is_current(common.read_json(self.drafts / "代码文件选择.json")))
        actual = self.contents("代码-全部.md")
        self.assertIn("调用(订单)", actual)
        self.assertIn("def marker_for(path: Path, project: Path) -> str:", actual)
        self.assertEqual(actual, source.code_preview(self.project, inventory, paths))
        excerpt = next(item for item in manifest["files"] if item["path"] == "代码抽取.py")
        upstream_lines = (SCRIPTS / "extract_code_material.py").read_text(encoding="utf-8").splitlines()
        self.assertEqual(actual[excerpt["material_line_start"]], upstream_lines[0])
        self.assertEqual(actual[excerpt["material_line_end"] - 1], upstream_lines[-1])
        self.assertEqual(source.scan(self.project)["evidenceFingerprint"], inventory["evidenceFingerprint"])

    def test_long_real_modules_endpoints_and_manifest_match_source(self):
        names = sorted(SCRIPTS.glob("*.py"))
        for path in names:
            shutil.copyfile(path, self.project / path.name)
        inventory = source.scan(self.project)
        selected = [path.name for path in names]
        manifest = self.build(inventory, selected)
        self.assertGreater(manifest["total_pages"], 60)
        first, last = [self.contents(name) for name in manifest["outputs"]]
        self.assertEqual(first[0], "// File: " + names[0].name)
        first_source = names[0].read_text(encoding="utf-8").splitlines()
        last_source = names[-1].read_text(encoding="utf-8").splitlines()
        self.assertEqual(first[1], first_source[0])
        self.assertEqual(last[-1], last_source[-1])
        original_count = sum(len(path.read_text(encoding="utf-8").splitlines()) for path in names)
        self.assertEqual(manifest["source_line_count"], original_count)
        self.assertEqual(inventory["analysis"]["source"]["total_line_count"], original_count)
        self.assertEqual(len(first), 1680)
        self.assertEqual(len(last), 1680)

    def test_first_and_last_thirty_are_contiguous_and_include_true_end(self):
        self.write("主程序.future", "\n".join(f"route({i})" for i in range(3701)))
        self.write("开关.py", "enabled = True")
        inventory = source.scan(self.project)
        self.assertIn("补选至 60 页", source.selection_issue(inventory, ["开关.py"]))
        selected = ["主程序.future"]
        manifest = self.build(inventory, selected)
        self.assertEqual(manifest["submitted_page_count"], 60)
        self.assertEqual(source.submitted_pages(inventory, selected), 60)
        early, late = [self.contents(name) for name in manifest["outputs"]]
        self.assertEqual(early, ["// File: 主程序.future"] + [f"route({i})" for i in range(1679)])
        self.assertEqual(late, [f"route({i})" for i in range(2021, 3701)])
        self.assertEqual(source.code_preview(self.project, inventory, selected), early + late)
        for name in manifest["outputs"]:
            self.assertEqual(len(source.read_code_pages(self.drafts / name)), 30)
        self.write("主程序.future", "route(0)")
        inventory = source.scan(self.project)
        manifest = self.build(inventory, ["主程序.future", "开关.py"])
        self.assertFalse((self.drafts / "代码-前30页.md").exists())
        self.assertFalse((self.drafts / "代码-后30页.md").exists())
        self.assertEqual(manifest["outputs"], ["代码-全部.md"])

    def test_sixtieth_partial_page_and_markdown_inside_source_do_not_lose_rows(self):
        self.write("manual_gen.py", 'text = """\n```\n## 第 20 页\n```text\n"""\n' + "run()\n" * 3299)
        inventory = source.scan(self.project)
        paths = ["manual_gen.py"]
        manifest = self.build(inventory, paths)
        rows = [row for name in manifest["outputs"] for row in self.contents(name)]
        self.assertEqual(len(rows), 3305)
        self.assertEqual(manifest["submitted_page_count"], 60)
        self.assertEqual(rows[1:6], ['text = """', '```', '## 第 20 页', '```text', '"""'])
        self.assertEqual(rows.count("run()"), 3299)
        self.write("extra.py", "run_extra()\n" * 80)
        self.assertIn("尚需 55 个物理行", source.selection_issue(source.scan(self.project), paths))

    def test_adjusting_rows_changes_preview_mode_and_selection_gate(self):
        self.write("业务.py", "def show(): pass\n" * 3020)
        self.write("extra.py", "other()\n")
        inventory = source.scan(self.project)
        selected = ["业务.py"]
        self.assertEqual(source.submitted_pages(inventory, selected), 54)
        self.assertIn("尚缺", source.selection_issue(inventory, selected))
        self.assertIsNone(source.selection_issue(inventory, selected, lines_per_page=50))
        self.assertEqual(len(source.code_preview(self.project, inventory, selected, lines_per_page=50)), 3000)
        manifest = source.build_code(self.project, self.drafts, inventory, selected, "源码软件", "V1.0", lines_per_page=50)
        self.assertEqual(manifest["lines_per_page"], 50)
        self.assertEqual(manifest["submitted_page_count"], 60)
        self.assertEqual(len(self.contents("代码-后30页.md")), 1500)
        self.assertEqual(source.submitted_pages(inventory, selected, lines_per_page=65), 47)
        for value in (None, True, 49, 66, 50.5, "56"):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "整数"):
                source.submitted_pages(inventory, selected, lines_per_page=value)

    def test_model_reasons_match_exact_paths_and_survive_user_selection(self):
        self.write("src/主程序.py", "start()\n" * 3500)
        self.write("工具.py", "helper()")
        self.write("未采用.py", "unused()")
        self.write("其他.py", "other()")
        inventory = source.scan(self.project)
        suggestions = [
            {"path": "工具.py", "reason": "   "}, None, {"path": ["工具.py"], "reason": "类型不符"},
            {"path": "无此文件.py", "reason": "目录以外"}, {"path": "../工具.py", "reason": "跨路径"},
            {"path": "src/主程序.PY", "reason": "大小写不符"}, {"path": "工具.py", "reason": 25},
            {"path": "src/主程序.py", "reason": "  展示入口 | 调用\n登记流程。  "},
            {"path": "src/主程序.py", "reason": "重复建议"}, {"path": "未采用.py", "reason": "辅助入口"},
        ]
        expected = [{"path": "src/主程序.py", "reason": "展示入口 | 调用\n登记流程。"},
                    {"path": "未采用.py", "reason": "辅助入口"}]
        self.assertEqual(source.matched_recommendations(inventory, {"code_recommendations": suggestions}), expected)
        for business in (None, {}, {"code_recommendations": "格式不符"}):
            self.assertEqual(source.matched_recommendations(inventory, business), [])
        selected = ["src/主程序.py", "工具.py"]
        manifest = source.build_code(self.project, self.drafts, inventory, selected, "登记工作台", "V1.0",
                                     recommendations=suggestions)
        selection = common.read_json(self.drafts / "代码文件选择.json")
        self.assertTrue(common.confirmation_is_current(selection))
        candidates = {item["path"]: item for item in selection["files"]}
        extracted = {item["path"]: item for item in manifest["files"]}
        self.assertEqual(list(extracted), selected)
        for entries in (candidates, extracted):
            self.assertEqual(entries["src/主程序.py"]["model_reason"], expected[0]["reason"])
            self.assertEqual(entries["src/主程序.py"]["selection_origin"], "model")
            self.assertEqual(entries["工具.py"]["model_reason"], "")
            self.assertEqual(entries["工具.py"]["selection_origin"], "user")
        self.assertFalse(candidates["未采用.py"]["selected"])
        self.assertEqual(candidates["未采用.py"]["model_reason"], "辅助入口")
        self.assertEqual(candidates["其他.py"]["selection_origin"], "")
        for name in ("代码文件候选清单.md", "代码提取清单.md"):
            content = (self.drafts / name).read_text(encoding="utf-8")
            self.assertIn("模型建议 | 展示入口 \\| 调用 登记流程。", content)
            self.assertIn("用户选择 |  |", content)
        self.assertNotIn("未采用.py", (self.drafts / "代码提取清单.md").read_text(encoding="utf-8"))

    def test_content_hash_invalidates_same_size_rewrite_and_rejects_unknown_path(self):
        self.write("中文.py", "page(1)\n")
        self.write("README.md", "业务一")
        before = source.scan(self.project)
        self.write("README.md", "业务二")
        changed_doc = source.scan(self.project)
        self.assertEqual(before["fingerprint"], changed_doc["fingerprint"])
        self.assertNotEqual(before["evidenceFingerprint"], changed_doc["evidenceFingerprint"])
        self.write("中文.py", "page(2)\n")
        after = source.scan(self.project)
        self.assertNotEqual(before["fingerprint"], after["fingerprint"])
        self.assertIn("移除", source.selection_issue(after, ["../elsewhere.py"]))
        with self.assertRaisesRegex(ValueError, "变更"):
            self.build(before, ["中文.py"])
        self.assertFalse((self.drafts / "代码-全部.md").exists())

    def test_file_or_directory_link_outside_is_never_a_candidate(self):
        self.write("inside.py", "inside()\n")
        external = self.project.parent / "outside"
        external.mkdir()
        (external / "outside.py").write_text("private()", encoding="utf-8")
        try:
            (self.project / "outside.py").symlink_to(external / "outside.py")
            (self.project / "linked").symlink_to(external, target_is_directory=True)
        except OSError as error:
            self.skipTest(f"当前系统不允许创建符号链接：{error}")
        inventory = source.scan(self.project)
        self.assertEqual([item["path"] for item in inventory["files"]], ["inside.py"])
        self.assertEqual([item["path"] for item in source.evidence(self.project, inventory)], ["inside.py"])

    @unittest.skipUnless(os.name == "nt", "Windows 目录联接")
    def test_windows_junction_replacing_directory_cannot_read_outside(self):
        import _winapi

        file = self.write("模块/main.js", "openLocal()")
        external = self.project.parent / "外部目录"
        external.mkdir()
        (external / "main.js").write_text("outside()", encoding="utf-8")
        inventory = source.scan(self.project)
        file.unlink()
        file.parent.rmdir()
        _winapi.CreateJunction(str(external), str(file.parent))
        self.addCleanup(os.rmdir, file.parent)
        self.assertEqual(source.scan(self.project)["files"], [])
        with self.assertRaisesRegex(ValueError, "链接"):
            source.evidence(self.project, inventory, ["模块/main.js"])


if __name__ == "__main__":
    unittest.main()
