"""Tests of the editable draft adapter against the pinned upstream material engine."""

import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine"))
sys.path.insert(0, str(ROOT / ".agents/skills/software-copyright-materials/scripts"))

import drafts
from build_docx_from_md import parse_application_lines
from common import confirmation_is_current, read_json
from confirm_stage import confirm_business


def valid_business():
    """Model-shaped test input describing the repository's registration workbench."""
    title = "登记申请表"
    steps = [
        "在工作台打开登记申请表，核对从项目分析带入的软件全称、版本号、编程语言和源程序量；如果显示的是项目目录名称，可以直接在软件全称框中填写申报采用的正式名称",
        "填写实际开发和运行使用的设备、操作系统及支持软件，把硬件配置与工具名称放入各自对应的文本框。对同一名称有正式全称与简称时，分别填写两个字段",
        "根据软件实际情况设置发表状态，已发表的软件需要填写首次发表日期。确认开发完成日期、著作权人及权利取得方式，并检查输入的日期格式",
        "阅读主要功能、开发目的、行业与技术特点，核对这些文字是否与已经认可的业务理解一致。遇到错误可以保留此前的字段内容，单独修正有疑问的描述",
        "保存登记表后点击申请表确认，返回材料预检查看确认状态。如果登记信息随后有变动，应在预检中找到需要重新确认的阶段，再行核对",
    ]
    function_text = "".join([
        "软件面向整理计算机软件著作权登记材料的开发人员。用户从桌面工作台选择本地项目目录，工作台读取该项目可供核对的代码文件和业务资料，并显示项目的软件全称、版本以及源码数量等登记信息。",
        "用户可以从业务资料中勾选需要分析的项目证据，检查可见文本并提交分析。模型给出的业务理解稿保存在当前项目内，可通过工作台编辑并确认产品用途、所属行业、操作流程与主要功能。",
        "在登记申请表中，用户逐项填写开发日期、发表情况、著作权人、开发设备、运行环境等信息。已经保存的内容会随项目恢复。编辑主要功能或技术特点后，用户可以再次核对并确认申请表。",
        "在操作手册中，用户可阅读按业务理解形成的模块说明，直接修订页面入口、输入要求、操作步骤和反馈说明。可从截图方式中选择自动截图、导入用户截图或跳过截图，等待后续补充。",
        "通过代码材料页面，用户检查项目候选源文件的相对路径和行数，选择需要优先展示的文件，再从代码预览核对选定材料。较短项目呈现完整源码，达到规定页数时呈现前后两段。",
        "在材料预检页面，用户逐项查看业务理解、登记申请表、代码选择、截图方式及最终草稿的确认情况。如果已确认的材料再次修改，对应确认需要重做。用户完成核对后可导出正式资料。",
        "导出结果包括登记表文本、代码鉴别材料和操作手册。工作台提示正式资料的输出目录，使开发人员可以打开文档继续检查软件名称、版本及截图、源码排版情况。",
    ])
    return {
        "product_positioning": "软著工作台用于从本地软件项目整理登记材料。",
        "industry": "软件登记",
        "target_users": ["软件开发人员"],
        "core_value": "用同一份申报信息填写手册、申请表和代码页眉。",
        "business_features": [title],
        "business_feature_details": {title: "编辑登记字段，确认完成后导出申请表信息。"},
        "operation_flow": ["打开本地项目", "核对业务理解和申请表内容", "保存并确认"],
        "application_purpose": "整理软件登记所需的申请表、代码与手册。",
        "main_functions": function_text,
        "technical_characteristics": "保存本地项目材料，按内容指纹检查确认记录。",
        "manual_sections": [],
        "manual_modules": [{
            "title": title,
            "evidence": ["docs/development.md"],
            "purpose": "在统一的表单中补全软件登记所需的二十五个字段。",
            "usage": "申请人在准备提交资料前，需要对照本次软件的实际开发情况检查字段，确定软件全称和版本并写明开发设备、操作系统和运行支持软件。",
            "entry": "选择项目后打开工作台的登记申请表。",
            "visible_elements": ["软件全称", "版本号", "主要功能", "著作权人"],
            "operation_steps": steps,
            "validation_rules": ["已发表时填写首次发表日期。"],
            "feedback": ["申请表更新后展示当前确认状态及需要重新核对的项目。"],
            "screenshot": "登记申请表中的软件名称、版本及字段确认位置",
        }],
        "system_requirements": [{"item": "操作系统", "minimum": "Windows x64", "recommended": "Windows x64"}],
        "faq": [{"question": "修改字段后如何复核？", "answer": "保存申请表，在材料预检中查看当前状态。"}],
        "glossary": [{"term": "源程序量", "definition": "当前项目全部源程序的总行数。"}],
    }


class DraftTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.workdir = Path(self.temp.name) / "申请测试" / "软件著作权申请资料"
        self.path = self.workdir / "草稿"
        self.analysis = {"project_name": "登记工作台", "language": "Python", "source": {"total_line_count": 4500}}
        self.manifest = {"mode": "front30_back30", "total_pages": 90, "submitted_page_count": 60}

    def test_non_business_fields_editable_without_generated_claims(self):
        fields = drafts.field_defaults(self.analysis, self.manifest, None)
        self.assertEqual(len(fields), 25)
        self.assertEqual(fields["页数"], "60")
        self.assertEqual(fields["源程序量"], "4500")
        self.assertEqual(fields["软件的主要功能"], "")
        self.assertEqual(drafts.generated_manual(self.analysis, fields, None), "")
        self.assertEqual(fields["开发的硬件环境"], "")

    def test_normalization_preserves_references_and_drops_confirmation_claim(self):
        model = valid_business()
        model.update(user_confirmed=True, related_documents=[{"name": "开发约定", "path": "docs/development.md"}])
        ctx = drafts.normalize_business(model, "登记工作台", [{"path": "docs/development.md", "size": 2450}])
        self.assertFalse(ctx["user_confirmed"])
        drafts.write_business(self.path, ctx)
        confirm_business(self.workdir, "项目负责人确认")
        self.assertTrue(confirmation_is_current(read_json(self.path / "业务理解.json")))
        fields = drafts.field_defaults(self.analysis, self.manifest, ctx)
        body = drafts.generated_manual(self.analysis, fields, ctx)
        self.assertIn("docs/development.md", body)
        self.assertIn("【截图预留：", body)
        self.assertNotIn("STOP_FOR_USER", body)
        drafts.write_manual(self.path, body, self.analysis, fields, ctx)
        self.assertEqual(drafts.manual_issues(self.path), [])
        adapted = "# 手册\n\n用户修改后的手册段落。"
        drafts.write_manual(self.path, adapted, self.analysis, fields, ctx)
        self.assertEqual((self.path / "操作手册.md").read_text(encoding="utf-8"), adapted)
        self.assertTrue(drafts.manual_issues(self.path))

    def test_normalization_rejects_incomplete_shape_before_projection(self):
        for model in ({}, valid_business() | {"faq": [{"title": "缺少答案"}]},
                      valid_business() | {"main_functions": "过短"}):
            with self.subTest(keys=list(model)), self.assertRaisesRegex(ValueError, "业务理解"):
                drafts.normalize_business(model, "登记工作台")
        self.assertFalse(self.path.exists())

    def test_business_recommendations_keep_exact_paths_reasons_and_order(self):
        choices = [
            {"path": "src/页面 [登记]/草稿`编辑`.py", "reason": "保存用户手工编辑的申请信息。"},
            {"path": "engine/studio.py", "reason": "提供项目入口。\n校验材料操作参数。"},
        ]
        ctx = drafts.normalize_business(valid_business() | {"code_recommendations": choices}, "登记工作台")
        drafts.write_business(self.path, ctx)
        self.assertEqual(read_json(self.path / "业务理解.json")["code_recommendations"], choices)
        md = (self.path / "业务理解.md").read_text(encoding="utf-8")
        self.assertLess(md.index(choices[0]["path"]), md.index(choices[1]["path"]))
        self.assertLess(md.index("## 源码文件建议"), md.index("## 待确认"))
        for recommendation in choices:
            for line in recommendation["reason"].splitlines():
                self.assertIn(line, md)

        legacy = drafts.normalize_business(valid_business(), "登记工作台")
        self.assertEqual(legacy["code_recommendations"], [])
        drafts.write_business(self.path, legacy)
        self.assertNotIn("## 源码文件建议", (self.path / "业务理解.md").read_text(encoding="utf-8"))

    def test_field_rename_preserves_user_additions_and_line_endings(self):
        ctx = drafts.normalize_business(valid_business(), "旧A系统")
        before = {"软件全称": "旧A系统", "版本号": "V1.0"}
        after = {"软件全称": "新B系统", "版本号": "V2.1"}
        body = drafts.generated_manual({}, before, ctx)
        custom = "可查阅上一代旧A系统 V1.0的登记记录。"
        edited = (body + "\n" + custom + "\n").replace("\n", "\r\n")
        self.assertTrue(drafts.identity_issues(edited, after))
        synced = drafts.sync_manual_identity(edited, before, after)
        self.assertEqual(drafts.identity_issues(synced, after), [])
        self.assertIn(custom + "\r\n", synced)
        self.assertIn("V2.1适用于", synced)
        self.assertEqual(synced.count("\r\n"), edited.count("\r\n"))
        user_title = "# 工作台使用指南\n\n旧A系统 V1.0 的名字出现在历史说明中。"
        self.assertEqual(drafts.sync_manual_identity(user_title, before, after), user_title)
        self.assertEqual(drafts.identity_issues(user_title, after), [])

    def test_manual_local_images_must_be_part_of_the_screenshot_folder(self):
        ctx = drafts.normalize_business(valid_business(), "登记工作台")
        fields = {"软件全称": "登记工作台", "版本号": "V1.0"}
        body = drafts.generated_manual({}, fields, ctx)
        self.workdir.mkdir(parents=True)
        (self.workdir / "私人.png").write_bytes(b"test")
        drafts.write_manual(self.path, body + "![截图](../私人.png)", {}, fields, ctx)
        self.assertTrue(any("截图库" in issue for issue in drafts.manual_issues(self.path)))

    def test_ordered_single_line_fields_and_upstream_validation(self):
        fields = drafts.field_defaults(self.analysis, self.manifest, None)
        fields.update({"软件全称": "登记软件", "软件的主要功能": "段落甲。\n段落乙。", "开发完成日期": "2025-02-29"})
        drafts.write_fields(self.path, fields, self.analysis, self.manifest, None)
        lines, _ = parse_application_lines(self.path / "申请表信息.md")
        self.assertEqual(len(lines), 25)
        self.assertIn("➤软件的主要功能：段落甲。 段落乙。", lines)
        self.assertTrue(any("必须是有效" in issue for issue in drafts.field_issues(self.path)))
        self.assertEqual(fields["软件的主要功能"], "段落甲。\n段落乙。")
        for patch in ({"未知": "值"}, {"软件全称": ["名称"]}):
            with self.assertRaises(ValueError):
                drafts.validate_field_patch(patch)


if __name__ == "__main__":
    unittest.main()
