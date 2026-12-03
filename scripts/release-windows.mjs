import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const outputDirectory = '.runtime/release-assets';

async function git(args) {
  const { stdout } = await exec('git', args, { windowsHide: true });
  return stdout.trimEnd();
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifyWindowsExecutable(filename) {
  const stat = await lstat(filename);
  if (!stat.isFile()) throw new Error(`安装包必须是普通文件：${filename}`);
  const file = await open(filename, 'r');
  try {
    const header = Buffer.alloc(64);
    const dos = await file.read(header, 0, 64, 0);
    const peOffset = header.readUInt32LE(60);
    const signature = Buffer.alloc(4);
    if (dos.bytesRead !== 64 || header.toString('ascii', 0, 2) !== 'MZ' ||
        peOffset < 64 || peOffset + 24 > stat.size ||
        (await file.read(signature, 0, 4, peOffset)).bytesRead !== 4 ||
        signature.toString('hex') !== '50450000') {
      throw new Error(`安装包缺少 Windows PE 文件头：${filename}`);
    }
  } finally {
    await file.close();
  }
}

async function authenticodeStatement(filename) {
  if (process.platform !== 'win32') throw new Error('请在 Windows 上生成发布资产，以便检查 Authenticode 签名。');
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    'Import-Module "$PSHOME/Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1"',
    '(Get-AuthenticodeSignature -LiteralPath $env:SOFTREG_RELEASE_EXE).Status.ToString()',
  ].join('\n');
  const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    env: { ...process.env, SOFTREG_RELEASE_EXE: filename }, windowsHide: true, timeout: 120000,
  });
  const status = stdout.trim();
  if (status === 'NotSigned') return '本版 Windows 安装包未做 Authenticode 签名。发行前使用 `Get-AuthenticodeSignature` 检查的结果为 `NotSigned`。';
  if (status === 'Valid') return '发行前使用 `Get-AuthenticodeSignature` 检查了本版 Windows 安装包，签名状态为 `Valid`。';
  throw new Error(`Windows 无法验证安装包的 Authenticode 状态（${status}）。`);
}

function releaseNotes(version, revision, installer, source, signature) {
  return `# SoftReg Studio ${version} Windows x64

本版提供基础信息、操作手册、源代码材料、登记申请表和材料预检。项目材料保存在本机。使用模型分析时，可在模型设置中配置服务，并在发送前选择项目证据。

## 安装与升级

${signature}

下载 \`${installer}\` 和 \`SHA256SUMS\`。在 PowerShell 中运行 \`Get-FileHash -Algorithm SHA256 '.\\${installer}'\`，核对结果与清单中同名文件的摘要一致后运行安装程序。它为当前用户安装，内置 CPython 和 Electron，运行应用无需另装 Python 或 Node.js。导出 Word 文档需要可用的 OfficeCLI，项目第三方声明列有上游验证版本。

升级时请先关闭 SoftReg Studio，再运行新安装包。卸载请使用 Windows 设置中的“已安装的应用”。

## 对应源代码

\`${source}\` 对应 Git 提交 \`${revision}\`，内含上游材料技能、许可声明和构建脚本。在 Windows x64 上解压，在含有 \`package.json\` 的目录使用工作流指定的 Node.js 版本运行 \`npm ci\` 和 \`npm run package:win\`。首次构建会下载对应版本的运行时和打包工具。

安装包、源码归档和本说明的 SHA-256 均列在 \`SHA256SUMS\` 中。应用和上游技能的许可证见源码中的 \`LICENSE\`，第三方组件见 \`THIRD_PARTY_NOTICES.md\`。
`;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--tag')) {
    throw new Error('用法：node scripts/release-windows.mjs [--tag v1.0.0]');
  }
  process.chdir(await git(['rev-parse', '--show-toplevel']));
  const revision = await git(['rev-parse', 'HEAD']);
  const { version } = JSON.parse(await git(['show', `${revision}:package.json`]));
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version)) {
    throw new Error('package.json 缺少有效版本号。');
  }
  const tag = args[1];
  if (tag !== undefined && (tag !== `v${version}` ||
      await git(['rev-parse', '--verify', `refs/tags/${tag}^{commit}`]) !== revision)) {
    throw new Error('发布标签、应用版本和当前提交必须一致。');
  }
  const changes = await git(['status', '--porcelain', '--untracked-files=normal', '--', '.', ':(exclude).runtime']);
  if (changes) throw new Error(`发布前请确认源码已提交：\n${changes}`);
  const lock = JSON.parse(await git(['show', `${revision}:package-lock.json`]));
  if (lock.packages?.['']?.version !== version) throw new Error('package-lock.json 与发布版本不同。');
  const tracked = new Set((await git(['ls-tree', '-r', '--name-only', revision])).split('\n'));
  const required = [
    'LICENSE', 'THIRD_PARTY_NOTICES.md', '.agents/skills/software-copyright-materials/SKILL.md',
    '.agents/skills/software-copyright-materials/scripts/analyze_project.py', 'desktop/main.cjs',
    'engine/studio.py', 'electron-builder.yml', 'scripts/prepare-runtime.mjs',
  ];
  for (const filename of required) {
    if (!tracked.has(filename)) throw new Error(`当前提交的对应源代码缺少 ${filename}`);
  }

  const prefix = `SoftReg-Studio-${version}`;
  const installer = `${prefix}-win-x64.exe`;
  const source = `${prefix}-source.zip`;
  const installerPath = path.join('release', installer);
  await verifyWindowsExecutable(installerPath);

  const output = path.resolve(outputDirectory);
  const existing = await lstat(output).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing) throw new Error(`发布目录已存在，请先移走 ${outputDirectory} 再运行。`);
  const parent = path.dirname(output);
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(path.join(parent, 'release-stage-'));
  try {
    const stagedInstaller = path.join(stage, installer);
    await copyFile(installerPath, stagedInstaller);
    const signature = await authenticodeStatement(stagedInstaller);
    await git(['archive', '--format=zip', `--prefix=${prefix}/`, `--output=${path.join(stage, source)}`, revision]);
    const notes = 'RELEASE-NOTES.md';
    await writeFile(path.join(stage, notes), releaseNotes(version, revision, installer, source, signature));
    const lines = [];
    for (const filename of [installer, source, notes]) {
      lines.push(`${await sha256(path.join(stage, filename))}  ${filename}`);
    }
    await writeFile(path.join(stage, 'SHA256SUMS'), `${lines.join('\n')}\n`);
    await rename(stage, output);
  } finally {
    if (path.dirname(path.resolve(stage)) === parent && path.basename(stage).startsWith('release-stage-')) {
      await rm(stage, { recursive: true, force: true });
    }
  }
  console.log(output);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
