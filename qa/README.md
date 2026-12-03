# 验收样例与脚本

本目录的四份 JSON 是 SoftReg Studio 的测试数据。业务稿依据开源项目的页面、视图和使用说明编写，登记身份、权利范围、日期与运行环境用于验证字段处理。测试材料不用于软著登记。源码按固定提交下载，保留其原许可证；仓库只保存复现步骤、模型稿和 QA 字段。

使用 Windows x64、Python 3.10+、OfficeCLI 1.0.151 和已安装的 Microsoft Word。在仓库根目录执行。预先配置测试进程的 PATH，让应用能找到该版本 OfficeCLI。

```powershell
python -B qa/prepare_fixtures.py
python -B qa/smoke-studio-engine.py short-flaskr --run smoke-01
python -B qa/smoke-studio-engine.py long-datasette --run smoke-01
$base = 'qa/.local/studio-projects/smoke-01'
$long = (Get-ChildItem "$base/long-datasette/软件著作权申请资料/正式资料/*代码*.docx").FullName
$short = (Get-ChildItem "$base/short-flaskr/软件著作权申请资料/正式资料/*代码*.docx").FullName
./qa/measure-word-pages.ps1 -Document $long -ExpectedPages 30,30
./qa/measure-word-pages.ps1 -Document $short -ExpectedPages 13
```

首次下载需联网。每次测试为 `--run` 指定新编号，分别生成可复查的项目副本和请求记录。短项目的 13 页是记录机上的实测值。其他电脑若计算出不同的真实页数，用 `--short-pages` 和新的运行编号复核。直接指定开发工作树入口可传 `--engine <路径>/engine/studio.py`。

验收已打包的引擎时，把 `--engine` 指向安装目录中的 `resources/engine/studio.py`，并传入 `--worker-python <安装目录>/resources/python/python.exe`。日志同时记录解释器版本以及本轮全部 Python、PowerShell 引擎文件的 SHA-256。

测试通过应用公开的材料接口打开项目、读取指定证据、保存模型稿和登记字段、选择完整源文件、跳过截图并完成五项确认。手册修改后会验证旧确认失效、导出被阻断，恢复草稿并确认后再导出。微软 Word 的独立核验脚本以只读方式打开生成的文件，记录实际进程、版本、哈希及原生页数。

为短项目添加 `--check-wrong-page` 可额外验证录入错误页数时的导出阻断和上一次成功交付的文件哈希。

上游脚本单独运行及 Windows 安装包的验收结果见 [发布验收记录](release-verification.md)。

桌面交互验收运行 `node qa/desktop-e2e.cjs`，也可通过 `--exe` 指向发布版可执行文件。它在临时用户配置下打开中文路径项目，验证编辑恢复、模型连接、密钥保护、三个窗口宽度和导出拦截。

运行 `qa/model-evidence-e2e.cjs` 可在打包应用内验证证据发送与代码选材的完整链路。先准备 Flaskr 样例，再使用脚本要求的可执行文件路径。用例创建独立项目副本，以本机兼容接口返回可复现的业务稿，核对实际发送的片段、用户确认操作与最终磁盘清单。

自动截图的独立用例位于 `qa/auto-screenshot-smoke.py`。在测试进程的 PATH 中提供固定版本 Playwright CLI、安装 Chrome 和测试用 Pillow 后，可按 `--help` 指定材料引擎入口及工具路径。用例仅向本机回环地址提供两个测试页面，核对生成图片的内容、大小、顺序和预览。
