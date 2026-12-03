# SoftReg Studio 材料引擎

桌面主进程为每次操作启动一次 `python -I -B engine/studio.py`。标准输入输出均为 UTF-8。成功返回 `{"ok":true,"data":…}`，失败返回 `{"ok":false,"error":"中文错误"}`。项目目录由桌面主进程的目录选择器或最近项目记录确定。

```json
{"action":"material.update","project":"D:/项目/登记工作台","payload":{"fields":{"著作权人":"项目登记主体"}}}
```

## 操作

| action | payload | 返回值 |
| --- | --- | --- |
| `material.load` | `{}` | 最新 ProjectView |
| `material.evidence` | `{}` 返回候选预览，可用 `{"paths":["README.md"]}` 只取指定文件 | `{path,text}[]`，路径相对项目根 |
| `material.update` | 可选 `fields`、`manual`、`selectedFiles`、`business`、`screenshotMethod`、`codeLinesPerPage` | 最新 ProjectView |
| `material.confirm` | `{"stage":"business"}` 等五个阶段之一 | 最新 ProjectView |
| `material.screenshots` | 截图方式及下表对应参数 | 最新 ProjectView |
| `material.preflight` | `{}` | `{checks:[{name,status,detail}]}`，逐项显示通过或阻断原因，状态为 `pass` 或 `fail` |
| `material.export` | `{}` | `{directory,files,warnings}`，目录与文件均为绝对路径，文件列表含生成报告 |

ProjectView 包含 `path, fields, manual, files, selectedFiles, business, confirmations, screenshotMethod, screenshots, codePreview, codeLinesPerPage`。每个源码候选含 `path,lines`。每张截图含 `id,name,method,selected,exists,previewUrl,url`。代码预览为可分组展示的物理行数组，大小和顺序与当前选材一致。

`fields` 是以上游 25 个中文字段为键的增量更新，值为字符串。可先保存未填完的草稿。模型服务返回业务 JSON 后，工作台调用 `material.update({business})` 保存，再由用户确认 `business`。确认时按上游业务结构检查用途、行业、用户群、功能说明、页面模块、操作步骤、系统要求、常见问题和术语表。手动填写的登记字段和手册正文会保留。引擎在本地读取证据，外部模型调用由桌面模型服务负责。

`selectedFiles` 是有序的候选路径数组。首次打开的短项目预选全部有效候选，漏选文件会阻断确认并显示缺少的路径。长项目先呈现候选清单，按用户确认的完整文件顺序提取首尾两卷。`business.code_recommendations` 可提供 `[{path,reason}]`；`ProjectView.codeRecommendations` 返回与本项目候选精确匹配的非空理由。采用建议时，工作台显式更新 `selectedFiles`。选择清单与提取清单记录实际选择来源和理由，未经推荐的入选项标为用户选择。旧业务稿可省略此数组。

提取清单保留路径、SHA-256、行数和材料行范围。`codeLinesPerPage` 是估算每页选材的物理行数，初始 56，可填写 50 至 65 的整数。修改后须重新确认代码、申请表和终稿。Word 原生分页决定最终页数。字段顺序和填写口径见[上游申请表说明](../.agents/skills/software-copyright-materials/references/application_fields.md)。

## 人工确认与持久化

| stage | 用户核对的内容 | 常见失效原因 |
| --- | --- | --- |
| `business` | 业务研判及依据 | 模型稿、软件全称、项目证据或已确认的业务草稿发生变化 |
| `application-fields` | 已确认业务对应的 25 项登记信息 | 字段、业务、估算行数或申请表草稿变化 |
| `code-selection` | 候选、文件顺序、首尾代码预览 | 源文件新增、删除、内容修改，顺序、软件名称、版本、每页行数或代码草稿变化 |
| `screenshot-method` | 截图方式、已选图片及顺序 | 方式、选图、顺序改变，已选图库原图或导出快照缺失、被修改 |
| `markdown` | 上述四项及当前手册、草稿和自检结果 | 任一前置确认失效，草稿、手册、清单或自检记录改变 |

可独立准备代码和截图。确认申请表前需先确认业务，确认终稿前需完成四项前置确认。手册保留可见截图预留；最终确认时对当前文本复核。状态保存到项目下 `软件著作权申请资料/工作台.json`。草稿位于 `草稿/`，导入原图位于 `截图库/`，导出采用的图片快照及清单位于 `截图/`。已有上游草稿可导入并重新确认；导入手册时清除固定上游生成的末尾流程提示。

## 截图

| method | 参数与行为 |
| --- | --- |
| `user-supplied` | 主进程弹出原生文件选择器，将绝对图片路径以 `paths:string[]` 交给引擎。支持 PNG、JPEG、WebP，复制到当前项目图库。 |
| `playwright-cli` | `url:string` 截取已启动的本机 HTTP(S) 页面。引擎也接受 `urls:string[]` 批量按顺序截图。固定使用全局 `@playwright/cli@0.1.20` 与 Chrome。 |
| `skip` | 显式跳过截图，正式手册保留预留位置。 |

可用 `order:string[]` 排列全部图库 ID，`selected:string[]` 选择当前方式中的图片，`remove:string[]` 移除指定 ID。方法可通过 `material.update` 单独选择。切换方式后保留图库，Word 只使用当前已确认方式的选图。自动捕获失败可重试、导入或跳过。

## 导出与验证

运行环境从系统 PATH 查找 OfficeCLI 1.0.151。引擎复用固定上游脚本生成 Word/TXT，检查 OpenXML、主题字体，并从生成的 Word 逐行比对源码。源码正文按字面字符写入，页眉使用独立的页码域。

Windows 上若可启动 Microsoft Word，引擎对独立进程执行两页探针并读取实际分页。已测得的前后两卷均须为 30 页；页数不符时可调整每页选材行数并重新确认。如果短卷的实际页数与申请表不同，须修改申请表“页数”并重新确认。无法取得 Word 原生页数时，生成报告和返回提示会要求人工复核。

导出先在暂存目录完成。成功后发布 `正式资料/申请表信息.txt`、操作手册 DOCX、完整代码 DOCX 或前后卷、生成报告和可用预览。项目写操作使用进程锁和文件内容摘要。并发外部编辑发生在同一目标文件时，本次写操作返回冲突；上次成功成品可在导出失败后继续使用。

```powershell
python -B -m unittest discover -s tests -p "material*.py"
```

真实短项目 Word 验收可在测试进程的 PATH 配好固定版 OfficeCLI 后，设置 `SOFTREG_TEST_OFFICE=1` 并运行 `material_office.py` 用例；长卷可运行 `python tests/material_long_office.py`。完整分页验收要求该 Windows 账户可启动已激活的 Microsoft Word。
