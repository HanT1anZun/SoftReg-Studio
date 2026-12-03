# Windows 安装器许可来源

本应用使用 electron-builder 26.18.0 的 NSIS 工具集 1.2.1 和 NSIS 3.12，安装器采用 Unicode 插件。打包时从实际使用的工具包复制 NSIS 完整许可，并按 SHA-256 核对插件 DLL 和带有相应说明的上游版本。NSIS 的完整许可涵盖内置插件和压缩模块。工具包的 SHA-256 为 `56997fdefe25e7928a1a68b4583d08b240b66cf660234053b20131a74cc082f4`。[工具包](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis%401.2.1) · [下载各插件的构建脚本](https://github.com/electron-userland/electron-builder-binaries/blob/nsis%401.2.1/packages/nsis/assets/nsis-windows.sh) · [NSIS 对应源代码](https://github.com/kichik/nsis/tree/v312)

| 组件 | 上游声明及随附文件 | 原始发布包 SHA-256 | 来源 |
| --- | --- | --- | --- |
| Nsis7z 19.00 | `Nsis7z-ReadMe.txt` 载有作者的 LGPL 说明、源码和构建方法。`Nsis7z-LZMA-SDK-License.txt` 载有 Igor Pavlov 的 LZMA SDK 公有领域声明。 | `6f2f3730049926f40442ee0c8b7d3e3dee7ace544d82467ff8059ea3f4201c58` | [含插件源代码的发布包](https://nsis.sourceforge.io/mediawiki/images/6/69/Nsis7z_19.00.7z) · [LZMA SDK 19.00](https://www.7-zip.org/a/lzma1900.7z) |
| SpiderBanner | `SpiderBanner-ReadMe.txt` 保留 MouseHelmet Software 的原始署名。作者 Jason Ross 说明本插件可用于安装器。 | `45c79a024e5122834a3473a87649757bc11958a11602a3ce2d9f7ce006f0e2b7` | [含源码的发布包](https://nsis.sourceforge.io/mediawiki/images/4/4c/SpiderBanner_plugin.zip) |
| StdUtils 1.14 | `StdUtils-ReadMe.txt` 保留 LoRd_MuldeR 的署名。`StdUtils-LGPL.txt`、`StdUtils-LGPL-CLARIFICATION.txt` 保留 LGPL 2.1 正文与原作者对安装器使用方式的说明。 | `3ffe893dc7477fdb1cac551a86ae017509e1f2d0ebdc7185fd0fbaf20870688c` | [含源码及许可的发布包](https://github.com/lordmulder/stdutils/releases/download/1.14/StdUtils.2018-10-27.zip) |
| UAC | `UAC-License.txt` 为插件发布包中的 zlib/libpng 许可。 | `20e3192af5598568887c16d88de59a52c2ce4a26e42c5fb8bee8105dcbbd1760` | [含源码的发布包](https://nsis.sourceforge.io/mediawiki/images/8/8f/UAC.zip) |
| WinShell 20121005 | 作者 Anders。插件作者页面的原文为 “License: Freeware”。发布包内提供 ANSI 和 Unicode 两个 DLL。 | `34e111f8aacf64c540d848fd06b9d6f3e2c10cb825ec9329a01d1141973e749b` | [作者声明](https://nsis.sourceforge.io/mediawiki/index.php?title=WinShell_plug-in&oldid=25687) · [对应发布包](https://nsis.sourceforge.io/mediawiki/images/5/54/WinShell.zip) |
