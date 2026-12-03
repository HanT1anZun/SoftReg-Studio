"""Opt-in integration with the real, pinned OfficeCLI on the test process PATH."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

from material_drafts import ROOT, valid_business
from material_screenshots import PNG
import drafts
from word_pages import native_page_count


@unittest.skipUnless(os.environ.get("SOFTREG_TEST_OFFICE") == "1", "需显式启用真实 OfficeCLI 导出")
class RealOfficeExport(unittest.TestCase):
    def test_short_project_with_user_screenshot(self):
        temp = tempfile.mkdtemp(prefix="SoftReg-中文短项目-")
        if not os.environ.get("SOFTREG_KEEP_EXPORT"):
            self.addCleanup(shutil.rmtree, temp)
        project = Path(temp) / "工作台入口实例"
        project.mkdir()
        shutil.copyfile(ROOT / "engine/studio.py", project / "studio.py")
        (project / "docs").mkdir()
        shutil.copyfile(ROOT / "docs/development.md", project / "docs/development.md")
        software = "软著工作台验收软件"
        version = "V1.0.0"
        model = valid_business()
        model["source_documents"] = [{"path": "docs/development.md"}]
        context = drafts.normalize_business(model, software)
        old_draft = project / "软件著作权申请资料/草稿/操作手册.md"
        old_draft.parent.mkdir(parents=True)
        old, _, _ = drafts.manual_engine.build_manual_text({}, software, version, context)
        custom = "项目团队补充：核对登记表后请保留本次送审日期。"
        old = old.replace("\n```text\nSTOP_FOR_USER", f"\n{custom}\n\n```text\nSTOP_FOR_USER")
        self.assertIn("NEXT_ACTION:", old)
        old_draft.write_text(old, encoding="utf-8")
        photo = Path(temp) / "工作台页面.png"
        if os.environ.get("SOFTREG_TEST_SCREENSHOT"):
            shutil.copyfile(os.environ["SOFTREG_TEST_SCREENSHOT"], photo)
        else:
            photo.write_bytes(PNG)

        def invoke(action, **payload):
            result = subprocess.run(
                [sys.executable, "-B", str(ROOT / "engine/studio.py")],
                input=json.dumps(dict(action="material." + action, project=str(project), payload=payload)).encode(),
                capture_output=True, check=True, timeout=900,
            )
            response = json.loads(result.stdout)
            if not response["ok"]:
                raise ValueError(response["error"])
            return response["data"]

        view = invoke("load")
        self.assertIn(custom, view["manual"])
        self.assertNotIn("STOP_FOR_USER", view["manual"])
        self.assertNotIn("NEXT_ACTION", view["manual"])
        self.assertEqual(view["selectedFiles"], ["studio.py"])
        self.assertEqual(invoke("evidence", paths=["docs/development.md"])[0]["path"], "docs/development.md")
        fields = {
            "软件全称": software, "版本号": version, "著作权人": "虚构验收主体",
            "开发完成日期": "2026-01-05", "发表状态": "未发表",
            "开发的硬件环境": "测试用 x64 处理器", "运行的硬件环境": "测试用 x64 处理器",
            "开发该软件的操作系统": "Windows 11", "该软件的运行平台 / 操作系统": "Windows 11",
            "软件开发环境 / 开发工具": "开发环境: Windows 11/开发工具: 文本编辑器",
            "软件运行支撑环境 / 支持软件": "Python",
        }
        invoke("update", fields=fields, business=model)
        invoke("confirm", stage="business")
        invoke("confirm", stage="application-fields")
        invoke("confirm", stage="code-selection")
        view = invoke("screenshots", method="user", paths=[str(photo)])
        self.assertEqual(len(view["screenshots"]), 1)
        invoke("confirm", stage="screenshot-method")
        view = invoke("confirm", stage="markdown")
        self.assertTrue(all(view["confirmations"].values()), view["confirmations"])
        checks = invoke("preflight")["checks"]
        self.assertTrue(all(check["status"] == "pass" for check in checks), checks)
        try:
            result = invoke("export")
        except ValueError as exc:
            mismatch = re.search(r"Word 实测代码材料为 (\d+) 页", str(exc))
            if not mismatch:
                raise
            invoke("update", fields={"页数": mismatch[1]})
            invoke("confirm", stage="application-fields")
            view = invoke("confirm", stage="markdown")
            result = invoke("export")
        directory = Path(result["directory"])
        print("导出目录", directory, flush=True)
        if result["warnings"]:
            print("导出提示", *result["warnings"], sep="\n", flush=True)
        code = directory / f"{software}-代码(全部).docx"
        manual = directory / f"{software}_操作手册.docx"
        self.assertEqual({Path(p).name for p in result["files"]},
                         {code.name, manual.name, "申请表信息.txt", "生成报告.md"})
        txt = (directory / "申请表信息.txt").read_text(encoding="utf-8")
        self.assertEqual(len(txt.splitlines()), 25)
        self.assertIn("➤页数：" + view["fields"]["页数"], txt)
        report = (directory / "生成报告.md").read_text(encoding="utf-8")
        self.assertIn("已通过 OfficeCLI 插入 1 张操作截图", report)
        self.assertIn("OpenXML 结构错误 0 个", report)

        def inspect(*args):
            proc = subprocess.run(["officecli", *map(str, args)], check=True, capture_output=True, timeout=180,
                                  env={**os.environ, "OFFICECLI_SKIP_UPDATE": "1", "OFFICECLI_NO_AUTO_RESIDENT": "1"})
            return proc.stdout.decode("utf-8")

        body = inspect("view", manual, "text")
        self.assertIn(software + "操作手册", body)
        self.assertIn("登记申请表", body)
        self.assertIn(custom, body)
        self.assertNotIn("STOP_FOR_USER", body)
        self.assertNotIn("NEXT_ACTION", body)
        self.assertNotIn("【截图预留", body)
        self.assertIn("def handle(request)", inspect("view", code, "text"))
        for doc in (code, manual):
            header = inspect("get", doc, "/header[1]", "--depth", "4", "--json")
            self.assertIn(software, header)
            self.assertIn(fields["版本号"], header)
        images = json.loads(inspect("query", manual, "picture", "--json"))["data"]
        self.assertEqual(images["matches"], 1)
        image = Path(temp) / "Word中嵌入的截图.png"
        inspect("get", manual, images["results"][0]["path"], "--save", image, "--json")
        self.assertEqual(image.read_bytes(), photo.read_bytes())
        if os.environ.get("SOFTREG_TEST_WORD"):
            expected = int(view["fields"]["页数"])
            self.assertEqual(native_page_count(code), expected)
            self.assertIn(f"Word 自动分页为 {expected} 页", report)
            self.assertGreater(native_page_count(manual), 0)


if __name__ == "__main__":
    unittest.main()
