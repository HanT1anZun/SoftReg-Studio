# SoftReg Studio 开发约定

Windows x64 安装版使用 Electron、React、TypeScript、Vite 和随应用分发的 Python 材料引擎。登记材料和模型设置保存在用户电脑上。模型由用户配置。工作台包括基础信息、操作手册、源代码材料、登记申请表、材料预检。模型设置独立呈现。

## 共享边界

- 渲染进程只使用 `window.studio.invoke(action, payload?)`。主进程只处理显式允许的操作。异步调用成功返回 JSON 数据，失败抛出可显示的中文错误。
- `project.open` 打开原生目录选择器，取消返回 null。 `project.recent` 返回最近项目的绝对路径数组。 `project.resume` 接收已登记路径 `{path}`。打开或恢复返回 ProjectView。项目类和材料类后续操作绑定当前打开的目录。
- `material.load` 读取 ProjectView。 `material.update` 接收 `{fields?, manual?, selectedFiles?, business?, screenshotMethod?}`。 `material.confirm` 接收 `{stage}`。 `material.evidence` 返回允许用户核对和选择的 `{path,text}[]`。 `material.screenshots` 接收 `{method, ...}`。 `material.preflight` 返回 `{checks:[{name,status,detail}]}`。 `material.export` 返回 `{directory,files,warnings}`。更新、确认和截图操作返回最新 ProjectView。
- ProjectView 至少含 `{path:string, fields:Record<string,string>, manual:string, files:{path:string,lines:number}[], selectedFiles:string[], business:object|null, confirmations:Record<string,boolean>, screenshotMethod:string, codePreview?:string[]}`。表单键名采用上游字段名。确认阶段是 business、application-fields、code-selection、screenshot-method、markdown。
- `model.list` 返回提供方公共信息数组。 `model.save` 接收 `{id?, name, baseUrl, model, apiKey?}`，空缺密钥保留旧值。`model.test`、`model.default`、`model.delete` 接收 `{id}`。 `model.analyze` 接收 `{paths:string[]}`，主进程从当前项目的材料引擎读取并约束证据，只发送界面勾选的证据，返回上游格式的业务 JSON，由工作台调用 material.update 保存。界面不接收已保存的密钥。
- 分析请求同时携带预览时的 `providerId`、`providerRevision` 和 `evidenceHashes`（每段预览文本的 UTF-8 SHA-256）。发送前验证提供方版本和文本摘要，变化时提示重新核对。
- 主控组织 React 入口、构建和依赖清单。工作台导出 `src/workbench/Workbench.tsx` 的默认 React 组件，接受 `{onSettings:()=>void}`。模型设置导出 `src/models/ModelSettings.tsx` 的默认组件，接受 `{onClose:()=>void}`。分别维护所属目录内的样式。
- 模型后端导出 `desktop/models.cjs` 的 `createModelService({userData, safeStorage, getEvidence})`，返回 `(action,payload)=>Promise<result>`；getEvidence 返回当前项目 `{path,text}[]`。主控将该服务接入桌面 IPC。Python 引擎入口 `engine/studio.py`，以 UTF-8 stdin 收单次 JSON `{action,project,payload}`，stdout 输出 `{ok:true,data}` 或 `{ok:false,error}`。桌面壳只接受原生选择或历史登记的有效项目目录。

## 审查与版本

主分支由主控集成。工作台、模型、材料和 Windows 打包由独立开发对话实现。每个 PR 提交验证方式、结果和未覆盖项。v0.1 验收项目、配置、保存。v0.5 验收材料链路。v1.0 最终验收干净 Windows 安装升级、凭据保护、短长项目源代码和真实 Word 分页。上游固定 1159f6d280783616e1247f768690eac97c1a3f6e；公开仓库为 HanT1anZun/SoftReg-Studio。
