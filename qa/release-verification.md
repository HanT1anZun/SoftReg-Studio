# SoftReg Studio Windows 验收记录

记录日期为 2026-12-03。以下项目分开验收，以便在安装包、底层材料生成和本机 Office 配置之间定位问题。QA 配置中的身份、日期等为模拟字段，两份开源软件均保留上游权属和许可证。

## 测试环境

| 项目 | 本机实测 |
| --- | --- |
| Windows | x64，Build 26200，Home 地区版（注册表 EditionID 为 CoreCountrySpecific） |
| Microsoft Word | Office Home 2024 x64，Microsoft 签名有效，WINWORD.EXE 文件版本 16.0.20625.20142 |
| 原生分页 | 直接启动独立 WINWORD 进程，通过其 PID 绑定文档窗口。50 段自动换页 RTF，Word 16.0.20625 实测 2 页。未修改注册表、文件关联或用户文档 |
| 默认 Word COM | Word.Application 和 Word.Application.16 自报名称 Microsoft Word，实际路径在 Kingsoft，Build 12.1.0.29670。验收计数使用单独绑定的微软进程 |
| OfficeCLI | 全局 PATH 和官方默认安装目录均未发现。独立 QA 进程使用官方 1.0.151 二进制，SHA-256 为 `57cd0e597514a4948ca034ea187637a18ad5b44a6e6729dfb7799414e06a083f`。未全局安装 |
| 干净 Windows | 本机未发现 WindowsSandbox.exe 或 Sandbox 应用包。Hyper-V 管理命令与 WMI 虚拟机命名空间均不可用，常见 VMware、VirtualBox、QEMU 管理器和注册虚拟机目录未发现。虚拟计算服务正在运行，本次没有取得可启动的干净 Windows 实例 |

## 可复现的真实项目

在仓库根目录运行 `python -B qa/prepare_fixtures.py`。脚本校验下载的源码归档 SHA-256，短项目仅展开上游官方示例，长项目完整展开。生成的候选文件清单、源码和下载均保存在已忽略的 `qa/.local/`。该命令不安装样例运行依赖，也不启动样例服务。

| 样例 | 固定来源和许可 | 上游脚本的候选结果 |
| --- | --- | --- |
| Flaskr 博客 | Pallets Flask 3.1.2 的 examples/tutorial，提交 `2c1b30d0503cfb064f1cb252e6614a06915a362a`，示例自带 BSD-3-Clause LICENSE.txt | 18 个候选，含文件标记共 716 个物理行，估 14 页。短项目取全部 18 个 |
| Datasette 数据浏览器 | 0.65.2，提交 `6a141467f9f8b05c84bc00c10e157962e3e43960`，项目根目录保留 Apache-2.0 LICENSE；保留第三方文件各自声明 | 210 个候选，含标记共 37046 个物理行，估 674 页。实际选择数据库、入口和视图共 7 个核心文件，含标记 4203 行 |

在 QA 子进程中让固定版本 OfficeCLI 可从 PATH 找到，随后可用以下 PowerShell 步骤复核源代码材料。脚本中的 QA 确认专用于两个固定夹具。

```powershell
python -B qa/run-fixture-export.py short-flaskr
python -B qa/run-fixture-export.py long-datasette --lines-per-page 56
$root = 'qa/.local/cases'
$longDocs = @(Get-ChildItem "$root/long-datasette/code-evidence/*.docx" | Select-Object -ExpandProperty FullName)
$shortDocs = @(Get-ChildItem "$root/short-flaskr/code-evidence/*.docx" | Select-Object -ExpandProperty FullName)
$measured = ./qa/measure-word-pages.ps1 -Document ($shortDocs + $longDocs)
$measured | ConvertTo-Json | Set-Content -Encoding utf8 qa/.local/measured-pages.json
python -B qa/run-fixture-export.py short-flaskr --formal-with-native-evidence qa/.local/measured-pages.json
python -B qa/run-fixture-export.py long-datasette --formal-with-native-evidence qa/.local/measured-pages.json
```

## 原生分页与证据

| 用例 | 候选或选材估算 | 独立 Microsoft Word |
| --- | --- | --- |
| Flaskr 全部代码，55 行估算 | 14 页 | 13 页 |
| Datasette 前、后卷，55 行估算 | 30 + 30 页 | 30 + 29 页 |
| 同一组选中源码，56 行估算 | 30 + 30 页 | 30 + 30 页 |

第一组输出的三个 DOCX 均经 OfficeCLI validate 返回 0 个 OpenXML 错误。原始不合格长卷和测量记录保存在 `qa/.local/baseline-55/`；后一次测量记录为 `qa/.local/native-code-pages-56.json`。短项目申请表按最终实测页数核对。长项目遇到不符时重新选择连续源码的选材量、重新生成并实测；56 仅在本样例上验证。

## 真实项目正式导出

| 层次 | Flaskr | Datasette |
| --- | --- | --- |
| 上游材料脚本 | TXT 25 字段，源程序量 881 行，申报页数 13；代码 Word 原生 13 页，操作手册 4 页 | TXT 25 字段，源程序量 42324 行，申报页数 60；校准后代码 Word 原生 30 + 30 页，操作手册 4 页 |
| 产品材料引擎开发快照 `integration-1` | TXT 881 行、13 页；产品输出代码原生 13 页，操作手册 4 页 | TXT 42301 行、60 页；产品直接导出的代码原生 30 + 30 页，操作手册 4 页。23 行差值来自将 `docs/Makefile` 归为文档资料 |

两组产品测试均经过材料公开接口、五项确认、跨进程项目恢复、过期终稿导出阻断和重新确认。选择了跳过截图。两组均成功生成预览、报告和完整 Word/TXT，五份成品均通过 OpenXML 结构校验。独立微软 Word 二次测量记录（含文件 SHA-256）保存在 `qa/.local/native-studio-final.json`，测试时产品模块的 SHA-256 位于 `qa/.local/integration-1-*-rpc.jsonl`。

上游样例还逐段比对了代码材料。短文件的 716 段、长项目前卷 1680 段和后卷 1627 段与逐文件折行选材一致。五份 DOCX 的文件名、动态 PAGE 页码和页眉名称版本经核对；每份手册保留 3 个可见截图位置。OfficeCLI 另有内容/格式建议，包括给源码正文设置首行缩进的通用提示。详细结果见本地 `qa/.local/upstream-doc-audit.json`。

上游独立生成的两份手册末尾均出现了给操作员的 `STOP_FOR_USER`、`NEXT_ACTION` 指令。产品新建的两份手册已确认没有这两条指令，各有 3 处截图预留。产品导出的短、长前、长后三份代码分别有 716、1650 和 1650 个物理段落，全部与真实源码逐文件重建结果匹配。两份 TXT 各有 25 字段，5 份 Word 的页眉、动态页码及 5 张预览已核对，详情保存在 `qa/.local/studio-doc-audit.json`。导入已有上游手册须单独覆盖。

### 默认 56 行的产品回归

`integration-56` 两组用例使用新增的微软 Word 原生计页组件、OfficeCLI 逐段读回及产品默认的每页 56 行选材。两组完整导出均成功。短样例改填 14 页后再次导出，工作台提示实测为 13 页并阻止发布；逐文件复算 SHA-256，先前成功的交付物保持一致。

| 正式 DOCX | 微软 Word 原生页数 | Word 每页可见行数 |
| --- | ---: | --- |
| Flaskr 全部代码 | 13 | 前 12 页各 56 行，末页 44 行 |
| Datasette 前卷 | 30 | 每页 56 行 |
| Datasette 后卷 | 30 | 每页 56 行 |
| Flaskr 手册 | 4 | 33、35、29、10 |
| Datasette 手册 | 4 | 33、38、30、14 |

Word 的逐页结果及成品 SHA-256 位于 `qa/.local/native-studio-56.json`。两个项目的 RPC 记录位于 `qa/.local/integration-56-*-rpc.jsonl`。手册如按非末页至少 30 个可见行核对，Flaskr 第三页需补查排版。

### 分发解释器与定版提交复验

材料提交 `f4467b27f38c665d8e7193ad844411276a8fda12` 的引擎目录 Git tree 为 `3c2b6c1990ee6c282222a2430fa8d40993b1923b`。使用准备随 Windows 安装包分发的 CPython 3.12.10 完整重跑两个项目，两个测试进程记录的全部 9 个 Python/PowerShell 引擎文件 SHA-256 与对应提交的 Git 文件逐字节匹配，测试期间保持一致。

独立微软 Word 复核的五份成品页数及逐页行数均与上表一致。两份正式报告均包含源码逐段比对结果和手册自然末页、图片、表格页面的复核提示。错误页数 14 再次被真实 13 页阻断，上一份交付物哈希保持一致。

源码指纹详见 `qa/.local/material-f4467b2-source-proof.json`，成品指纹及每页行数详见 `qa/.local/native-materials-f4467b2.json`，请求记录为 `qa/.local/materials-f4467b2-*-rpc.jsonl`。

## 安装包和产品验收步骤

完整 Windows 候选桌面程序通过了真实窗口测试。开发构建和打包后的应用都在 375、1024 和 1440 像素宽度下完成五视图切换、A4 预览、暗色切换、中文路径项目保存和重启恢复。测试把每页选材行数从 56 改为 60，关闭重启后仍为 60。通过本机 HTTP 测试服务验证模型请求和密钥恢复，并扫描测试配置与项目文件，未发现该测试密钥的明文。

另一项测试在打包程序中打开了 Flaskr 源码副本。界面上勾选的 8 个证据片段与本机模型服务实际收到的文字逐段一致。用户采用的两条模型理由和手选文件分别进入源码候选清单和提取清单。两项测试使用可控的兼容服务，商用模型请求使用各用户自己的地址、模型权限与密钥。

Windows 安装器与升级流程由仓库的 [Windows x64 installer 工作流](https://github.com/HanT1anZun/SoftReg-Studio/actions/workflows/windows.yml) 在独立 Windows 构建和安装机上执行；每个版本的结论可按其 Git 标签查看。

首版候选在 GitHub 托管的全新 Windows Server 2022 x64 安装机上完成了实际验收：安装测试基线 0.0.1、写入模型设置、升级到 1.0.0、使用内置 Python 打开项目、卸载、重新安装并恢复配置。构建机和安装机分别运行，传输后的安装包在安装前重新核验 SHA-256。0.0.1 是升级测试夹具。[通过的构建与安装记录](https://github.com/HanT1anZun/SoftReg-Studio/actions/runs/47071738058)

1. 从全新 Windows x64 VM 的快照开始，记录系统 Build、初始 PATH、Word/OfficeCLI 状态及安装包 SHA-256。使用普通 Windows 用户从真正的分发入口安装并启动。记录启动界面、依赖检测、安装位置与卸载结果。
2. 在该版本应用内分别导入上述两个项目，核对打开项目、扫描进度、证据、用户补充信息、代码选择、截图设置与确认草稿。修改已确认的正文或选择，验证再次导出须重新确认，重启后可恢复项目。
3. 无 OfficeCLI 的环境测试缺失提示与报告。准备好固定版本后从应用导出，记录版本、ZIP/正式资料内容、文件尺寸、散列、结构校验、预览及实际 Word 页数。短项目只应有全部代码，长项目只应有前后两卷且各 30 页。
4. 逐卷抽查代码与所选源文件，核对软件全称、版本、页码及 TXT 登记页数。手册有真实截图时复核插图和顺序，跳过截图时逐章复核公开可见的预留文字。
5. 核对分发物中的许可证与归属声明。干净机安装、桌面 UI、升级或卸载和安装包许可核验均须从相应构建取得独立证据。
