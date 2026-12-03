"""Exercise the desktop protocol, confirmation dependencies and durable publication."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from material_drafts import valid_business

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine"))
import studio
import storage

FACTS = {
    "软件全称": "登记工作台软件", "版本号": "V1.2", "著作权人": "示例作者", "开发完成日期": "2026-03-15",
    "发表状态": "未发表", "开发的硬件环境": "x64，16GB", "运行的硬件环境": "x64，8GB",
    "开发该软件的操作系统": "Windows 11", "软件开发环境 / 开发工具": "Windows 11、VS Code",
    "该软件的运行平台 / 操作系统": "Windows 11", "软件运行支撑环境 / 支持软件": "Python 3.12",
}


class MaterialsFlow(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name) / "中文 项目"
        self.project.mkdir()
        (self.project / "entry.py").write_text("print('运行')\n", encoding="utf-8")
        (self.project / "格式.own").write_text("value := 9\n", encoding="utf-8")
        (self.project / "README.md").write_text("# 登记示例\n中文说明。", encoding="utf-8")
        self.output = self.project / "软件著作权申请资料"

    def call(self, action, **payload):
        return studio.handle({"project": str(self.project), "action": "material." + action, "payload": payload})

    def confirm(self, stage):
        return self.call("confirm", stage=stage)

    def prepare(self):
        self.call("update", business=valid_business(), fields=FACTS, screenshotMethod="skip")
        for stage in ("business", "application-fields", "code-selection", "screenshot-method", "markdown"):
            result = self.confirm(stage)
        self.assertTrue(all(result["confirmations"].values()))
        return result

    def test_isolated_utf8_protocol_persistence_and_concurrent_patches(self):
        def send(action, payload):
            return json.dumps(dict(action="material." + action, payload=payload,
                                   project=str(self.project)), ensure_ascii=False).encode()
        cmd = [sys.executable, "-I", "-B", str(ROOT / "engine/studio.py")]
        def ipc(data):
            proc = subprocess.run(cmd, input=data, capture_output=True, check=True)
            return json.loads(proc.stdout.decode("utf-8"))
        first = ipc(send("load", {}))
        self.assertTrue(first["ok"], first)
        self.assertEqual(len(first["data"]["fields"]), 25)
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(ipc, send("update", {"fields": {key: value}}))
                    for key, value in (("著作权人", "甲方"), ("软件简称", "登记台"))]
            for job in jobs:
                self.assertTrue(job.result()["ok"])
        view = self.call("load")
        self.assertEqual(view["fields"]["著作权人"], "甲方")
        self.assertEqual(view["fields"]["软件简称"], "登记台")
        self.assertTrue(view["codePreview"])
        self.assertFalse(ipc(b'{"bad":')['ok'])

    def test_manual_edit_and_external_draft_source_or_manifest_changes_expire(self):
        view = self.prepare()
        edited = view["manual"] + "\n附录记载此次演示中的操作。\n"
        updated = self.call("update", manual=edited)
        self.assertFalse(updated["confirmations"]["markdown"])
        self.assertTrue(updated["confirmations"]["business"])
        self.assertEqual(self.call("load")["manual"], edited)
        self.confirm("markdown")
        app_md = self.output / "草稿/申请表信息.md"
        app_md.write_text(app_md.read_text(encoding="utf-8") + "外部更改", encoding="utf-8")
        state = self.call("load")["confirmations"]
        self.assertFalse(state["application-fields"])
        self.assertFalse(state["markdown"])
        self.confirm("application-fields")
        self.confirm("markdown")
        (self.output / "截图/截图清单.json").write_text('{"screenshots":[]}', encoding="utf-8")
        self.assertFalse(self.call("load")["confirmations"]["screenshot-method"])
        self.confirm("screenshot-method")
        self.confirm("markdown")
        (self.project / "entry.py").write_text("print('修改')\n", encoding="utf-8")
        state = self.call("load")["confirmations"]
        self.assertFalse(state["code-selection"])
        self.assertFalse(state["business"])
        self.assertFalse(state["markdown"])
        self.assertTrue(state["screenshot-method"])
        with self.assertRaisesRegex(ValueError, "暂不能导出"):
            self.call("export")

    def test_selection_evidence_and_incomplete_model(self):
        rows = self.call("evidence", paths=["README.md"])
        self.assertEqual([item["path"] for item in rows], ["README.md"])
        with self.assertRaisesRegex(ValueError, "证据"):
            self.call("evidence", paths=["../other"])
        self.call("update", business={"industry": "软件"}, fields={"软件全称": "用户填写的软件"})
        with self.assertRaisesRegex(ValueError, "业务理解"):
            self.confirm("business")
        self.call("update", selectedFiles=["entry.py"])
        with self.assertRaisesRegex(ValueError, "格式.own"):
            self.confirm("code-selection")
        self.assertEqual(self.call("load")["fields"]["软件全称"], "用户填写的软件")
        self.assertFalse((self.output / "正式资料").exists())

    def test_selection_density_persists_and_invalidates_three_confirmations(self):
        self.assertEqual(self.prepare()["codeLinesPerPage"], 56)
        for value in (True, 49, 66, "56", 55.5):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "整数"):
                self.call("update", codeLinesPerPage=value)
        result = self.call("update", codeLinesPerPage=57)
        self.assertEqual(self.call("load")["codeLinesPerPage"], 57)
        self.assertEqual({key for key, ok in result["confirmations"].items() if not ok},
                         {"code-selection", "application-fields", "markdown"})

    def test_long_project_recommendations_need_an_explicit_selection(self):
        (self.project / "entry.py").write_text("call()\n" * 3600, encoding="utf-8")
        self.assertEqual(self.call("load")["selectedFiles"], [])
        model = valid_business()
        wanted = {"path": "entry.py", "reason": "包含实际项目入口。"}
        model["code_recommendations"] = [wanted, {"path": "../other.py", "reason": "无匹配证据"}]
        view = self.call("update", business=model)
        self.assertEqual(view["codeRecommendations"], [wanted])
        self.assertEqual(view["selectedFiles"], [])
        self.call("update", selectedFiles=["entry.py"])
        self.assertTrue(self.confirm("code-selection")["confirmations"]["code-selection"])
        manifest = storage.read(self.output / "草稿/代码提取清单.json")
        self.assertEqual(manifest["files"][0]["model_reason"], wanted["reason"])
        model["code_recommendations"][0]["reason"] = "补充项目进入流程。"
        self.assertFalse(self.call("update", business=model)["confirmations"]["code-selection"])

    def test_migration_preserves_user_words_and_removes_only_exact_trailing_fence(self):
        import drafts
        raw = []
        drafts.manual_engine.append_stop(raw)
        footer = "\r\n".join(raw)
        custom = "# 编辑稿\r\n\r\n示例提及 STOP_FOR_USER。\r\n\r\n"
        draft = self.output / "草稿/操作手册.md"
        draft.parent.mkdir(parents=True)
        draft.write_bytes((custom + footer).encode("utf-8"))
        self.assertIn("示例提及 STOP_FOR_USER。", self.call("load")["manual"])
        self.assertEqual(draft.read_bytes(), custom.encode("utf-8"))
        sample = custom + footer + "\r\n用户自己的末段。"
        self.assertEqual(drafts.strip_workflow_footer(sample), sample)

    def test_import_tracks_existing_upstream_code_volumes_only(self):
        draft = self.output / "草稿"
        final = self.output / "正式资料"
        draft.mkdir(parents=True)
        final.mkdir()
        (draft / "申请表信息.md").write_text("➤软件全称：登记系统\n", encoding="utf-8")
        (draft / "代码提取清单.json").write_text('{"outputs":["代码-全部.md"]}', encoding="utf-8")
        (final / "登记系统-代码(全部).docx").write_bytes(b"old code")
        (final / "用户笔记.docx").write_bytes(b"other")
        self.call("load")
        state = storage.read(self.output / storage.STATE)
        self.assertEqual(list(state["lastExport"]), ["正式资料/登记系统-代码(全部).docx"])

    def test_external_edit_during_screenshot_is_preserved(self):
        self.prepare()
        manual = self.output / "草稿/操作手册.md"
        def change_during_capture(workdir, payload, items):
            manual.write_text("外部编辑器刚保存的内容", encoding="utf-8")
            return "user-supplied", items
        with patch("screenshots.apply_screenshots", side_effect=change_during_capture):
            view = self.call("screenshots", method="user-supplied")
        self.assertEqual(view["manual"], "外部编辑器刚保存的内容")
        self.assertFalse(view["confirmations"]["markdown"])

    def test_same_file_conflict_preserves_external_edit_and_old_state(self):
        self.prepare()
        app = self.output / "草稿/申请表信息.md"
        from drafts import write_fields
        def conflicting_projection(*args):
            write_fields(*args)
            app.write_text("外部申请表更新", encoding="utf-8")
        with patch("drafts.write_fields", side_effect=conflicting_projection), self.assertRaisesRegex(ValueError, "其他程序修改"):
            self.call("update", fields={"软件简称": "冲突编辑"})
        self.assertEqual(app.read_text(encoding="utf-8"), "外部申请表更新")
        self.assertNotEqual(self.call("load")["fields"]["软件简称"], "冲突编辑")

    def test_failed_office_build_preserves_the_previous_export(self):
        self.prepare()
        final = self.output / "正式资料"
        final.mkdir()
        old = final / "申请表信息.txt"
        old.write_text("已成功的上一版", encoding="utf-8")
        def failing(stage, fields):
            (stage / "正式资料").mkdir()
            (stage / "正式资料/申请表信息.txt").write_text("不完整", encoding="utf-8")
            raise RuntimeError("OfficeCLI 失败")
        with patch("material_session.office_status", return_value=("pass", "1.0.151")), \
             patch("material_session.build_export", side_effect=failing), \
             self.assertRaisesRegex(RuntimeError, "OfficeCLI"):
            self.call("export")
        self.assertEqual(old.read_text(encoding="utf-8"), "已成功的上一版")
        self.assertTrue(self.call("load")["confirmations"]["markdown"])

    def test_partial_publication_recovers_previous_files(self):
        self.call("load")
        control = self.output / ".studio"
        destination = self.output / "草稿/申请表信息.md"
        original = destination.read_bytes()
        replace = os.replace
        with storage.staging(self.output, control) as (stage, baseline):
            (stage / "草稿/申请表信息.md").write_text("未完整写入", encoding="utf-8")
            (stage / "草稿/业务理解.md").write_text("模拟写失败", encoding="utf-8")
            def fail_second(src, dest):
                if Path(src) == stage / "草稿/业务理解.md":
                    raise OSError("模拟文件占用")
                replace(src, dest)
            with patch("storage.os.replace", side_effect=fail_second), self.assertRaises(OSError):
                storage.publish(self.output, control, stage, baseline)
        self.assertEqual(destination.read_bytes(), original)
        self.assertFalse((self.output / "草稿/业务理解.md").exists())
        self.assertFalse((control / "transaction").exists())


if __name__ == "__main__":
    unittest.main()
