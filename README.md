# SoftReg Studio

SoftReg Studio 是面向 Windows 的软件著作权材料工作台。它从本机项目读取源码，帮助使用者核对登记字段、选择代码、编写操作手册并导出登记材料。模型由使用者自行配置。准备好的文件由使用者自行提交登记。

![工作台中核对登记字段与 A4 实时预览的实际窗口](docs/images/workbench.png)

[查看模型设置实机界面](docs/images/model-settings.png)

## 安装与使用

1. 在 [GitHub Releases](https://github.com/HanT1anZun/SoftReg-Studio/releases) 选择对应版本的 Windows x64 安装包。下载后可用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 与随版本发布的校验值核对。安装包使用当前 Windows 用户的权限。
2. 打开模型设置，添加 DeepSeek、OpenAI 或兼容 Chat Completions 的提供方，填写地址、模型名和密钥。测试连接并设为默认。密钥使用当前 Windows 用户的凭据保护。
3. 选择本机的软件项目目录。核对要发送的证据文件和目标提供方后发起分析。源码分析、项目草稿和导出文件都与当前项目关联。
4. 确认业务理解，核对 25 项登记字段、真实代码文件和操作手册。截图可自动采集、从本机选择或留出可见位置。最终检查中修改过的材料需重新确认。
5. 在材料预检中核对问题，确认草稿后导出。成品在所选项目的 `软件著作权申请资料/正式资料/`，包括申请表信息 TXT、操作手册 DOCX、代码 DOCX 和生成报告。达到选材阈值的源代码形成前、后两卷。

### 导出依赖

正式 Word 导出使用 [OfficeCLI 1.0.151](https://github.com/iOfficeAI/OfficeCLI/releases/tag/v1.0.151)。请将该版本的 Windows x64 可执行文件作为 `officecli.exe` 加入用户 PATH 后重新打开工作台。应用内置 Python。Word 排版和字体会影响纸面分页，提交时请核对正式文档和生成报告。自动网页截图使用外部 [Playwright CLI 0.1.20](https://www.npmjs.com/package/@playwright/cli/v/0.1.20)；自行提供图片和预留截图位置均可用于没有该工具的电脑。

## 从源码运行

Windows x64 开发机建议使用 Node.js 24 LTS、npm、Git 和 Python 3.10+。在仓库根目录执行：

```powershell
npm ci
npx --no-install install-electron
npm start
```

构建安装包使用 `npm run package:win`。依赖版本由 `package-lock.json` 固定。Windows 构建还会下载并校验 CPython 官方嵌入式发行包。开发接口、代码审查方式见 [开发约定](docs/development.md)。

## 许可证

应用采用 [AGPL-3.0-only](LICENSE)。软著材料技能来自 Fokkyp 的 [SoftwareCopyright-Skill](https://github.com/Fokkyp/SoftwareCopyright-Skill)。随软件分发的组件和许可见 [第三方声明](THIRD_PARTY_NOTICES.md)。
