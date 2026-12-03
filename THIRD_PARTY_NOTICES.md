# 第三方软件声明

本项目的应用代码采用 GNU Affero General Public License v3.0 only（SPDX `AGPL-3.0-only`）。第三方组件保留各自的版权、许可证和声明。完整的 AGPL 正文见 [LICENSE](LICENSE)。

## 软著申请资料生成技能

项目内的 `.agents/skills/software-copyright-materials/` 来自 Fokkyp 的 SoftwareCopyright-Skill，采用 `AGPL-3.0-only`。上游版本固定为 `1159f6d280783616e1247f768690eac97c1a3f6e`。本项目的 `LICENSE` 与该提交的许可证逐字节一致，Git blob 为 `be3f7b28e564e7dd05eaf59d64adba1a4065ac0e`。[上游源代码](https://github.com/Fokkyp/SoftwareCopyright-Skill/tree/1159f6d280783616e1247f768690eac97c1a3f6e/software-copyright-materials) · [上游许可说明](https://github.com/Fokkyp/SoftwareCopyright-Skill/blob/1159f6d280783616e1247f768690eac97c1a3f6e/README.md) · [上游许可证](https://github.com/Fokkyp/SoftwareCopyright-Skill/blob/1159f6d280783616e1247f768690eac97c1a3f6e/LICENSE)

## 桌面运行时与界面

| 组件 | 许可与署名 | 随发行包保留的材料 |
| --- | --- | --- |
| Electron | MIT，Electron contributors 和 GitHub Inc. | 使用实际 Electron 发行包的 `LICENSE` 或重命名后的 `LICENSE.electron.txt`。 |
| Chromium 和内嵌组件 | Chromium 的 BSD 风格许可证及其各依赖的许可证 | 保留 Electron 同版发行包的 `LICENSES.chromium.html`。 |
| Node.js | Node.js contributors 的 MIT 许可证，以及所含第三方软件的条款 | 按 Electron 实际内嵌的 Node.js 版本保留完整 `LICENSE`，包含第三方声明。 |
| React、React DOM、Scheduler | MIT，Meta Platforms, Inc. and affiliates | 保留实际打入前端产物的 npm 包中的 `LICENSE`，并保留打包器导出的第三方声明。 |
| CPython 与标准库 | Python Software Foundation License Version 2，以及发行版所列的历史和第三方许可 | 保留随对应 Windows 嵌入式发行包提供的完整 `LICENSE.txt`，以及同包提供的其他许可与声明。 |

来源见 [Electron 许可](https://github.com/electron/electron/blob/main/LICENSE)、[Chromium 许可](https://chromium.googlesource.com/chromium/src/+/HEAD/LICENSE)、[Node.js 许可](https://github.com/nodejs/node/blob/main/LICENSE)、[React 许可](https://github.com/react/react/blob/main/LICENSE) 和 [CPython 许可](https://docs.python.org/3/license.html)。

Windows 安装器由 electron-builder 和 NSIS 构建。electron-builder 采用 MIT 许可证。NSIS 的安装器代码、压缩模块和插件依组件适用不同许可。制作发行包时，保留实际采用的 NSIS 构建和随安装器分发的插件所附声明。[electron-builder 许可](https://github.com/electron-userland/electron-builder/blob/master/LICENSE) · [NSIS 许可](https://nsis.sourceforge.io/License)

OfficeCLI 作为独立安装的外部程序运行。上游技能验证的 `v1.0.151` 采用 Apache License 2.0，附有独立的版权和第三方声明。[OfficeCLI 许可](https://github.com/iOfficeAI/OfficeCLI/blob/v1.0.151/LICENSE) · [NOTICE](https://github.com/iOfficeAI/OfficeCLI/blob/v1.0.151/NOTICE) · [第三方声明](https://github.com/iOfficeAI/OfficeCLI/blob/v1.0.151/THIRD-PARTY-NOTICES.txt)

## 再分发

发行安装器时，请随包提供本文件、根目录 `LICENSE` 以及所捆绑组件对应版本的完整许可证和声明。通过下载页面发布安装器时，可在同一页面提供该版本应用的完整对应源代码，包括修改过的技能及用于构建、安装的脚本。修改受 AGPL 约束的代码时，应标明变更及日期。修改版支持远程网络交互时，适用该许可证第 13 条。
