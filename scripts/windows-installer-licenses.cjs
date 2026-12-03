const { createHash } = require('node:crypto');
const { copyFile, mkdir, readFile, writeFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const path = require('node:path');

// Hashes of the Unicode DLLs present both in the pinned builder bundle and in the
// community archives identified by that bundle's build script (see SOURCES.md).
const plugins = {
  'nsis7z.dll': 'b393f05e8ff919ef071181050e1873c9a776e1a0ae8329aefff7007d0cadf592',
  'SpiderBanner.dll': '996a259e53ca18b89ec36d038c40148957c978c0fd600a268497d4c92f882a93',
  'StdUtils.dll': 'b72e9013a6204e9f01076dc38dabbf30870d44dfc66962adbf73619d4331601e',
  'UAC.dll': '2f7f8fc05dc4fd0d5cda501b47e4433357e887bbfed7292c028d99c73b52dc08',
  'WinShell.dll': '9be85b986ea66a6997dde658abe82b3147ed2a1a3dcb784bb5176f41d22815a6',
};

async function verifiedFile(filename, expected) {
  const contents = await readFile(filename);
  if (createHash('sha256').update(contents).digest('hex') !== expected) {
    throw new Error(`NSIS 文件与已核对许可的工具包不匹配：${filename}`);
  }
  return contents;
}

async function collectInstallerLicenses(destination, { projectDir, nsisVersion }) {
  if (nsisVersion !== '1.2.1') throw new Error(`请核对 NSIS ${nsisVersion} 的许可证与插件清单。`);
  const projectRequire = createRequire(path.resolve(projectDir, 'package.json'));
  const { getMakeNsisPath, getNsisPluginsPath } = projectRequire('app-builder-lib/out/toolsets/windows');
  const compiler = await getMakeNsisPath(nsisVersion);
  const bundle = compiler.env?.NSISDIR ? path.dirname(compiler.env.NSISDIR) : path.dirname(compiler.path);
  const license = await verifiedFile(path.join(bundle, 'LICENSE'),
    '6cc665347be5c84b76bf0fd6f85fbb0c33261e89b3408aa3e3e55dbe95e12d89');
  const pluginsDirectory = await getNsisPluginsPath(nsisVersion);
  for (const [filename, digest] of Object.entries(plugins)) {
    await verifiedFile(path.join(pluginsDirectory, 'x86-unicode', filename), digest);
  }
  const target = path.join(destination, 'nsis');
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'NSIS-3.12-LICENSE.txt'), license);
  for (const filename of [
    'SOURCES.md', 'Nsis7z-LZMA-SDK-License.txt', 'Nsis7z-ReadMe.txt', 'SpiderBanner-ReadMe.txt',
    'StdUtils-ReadMe.txt', 'StdUtils-LGPL.txt', 'StdUtils-LGPL-CLARIFICATION.txt', 'UAC-License.txt',
  ]) {
    await copyFile(path.join(__dirname, 'licenses', 'nsis', filename), path.join(target, filename));
  }
  return path.join(bundle, 'windows');
}

module.exports = { collectInstallerLicenses };
