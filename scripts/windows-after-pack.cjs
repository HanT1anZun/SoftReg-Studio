// electron-builder calls this after extraResources and before signing/archiving.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { copyFile, mkdir, readFile, stat } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { extractFile } = require('@electron/asar');
const { collectInstallerLicenses } = require('./windows-installer-licenses.cjs');

module.exports = async function afterPack({ appOutDir, packager }) {
  const { projectDir } = packager;
  const resources = path.join(appOutDir, 'resources');
  const licenses = path.join(resources, 'licenses');
  const skill = '.agents/skills/software-copyright-materials';
  const projectFiles = ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'engine/studio.py',
    `${skill}/SKILL.md`, `${skill}/scripts/build_docx_from_md.py`];
  for (const file of projectFiles) {
    assert((await readFile(path.join(resources, file))).equals(await readFile(path.join(projectDir, file))),
      `Packaged file differs from the source: ${file}`);
  }
  for (const file of ['LICENSE.electron.txt', 'LICENSES.chromium.html', 'resources/python/python.exe',
    'resources/python/python312.zip', 'resources/python/LICENSE.txt']) {
    assert((await stat(path.join(appOutDir, file))).size > 0, `Missing runtime resource: ${file}`);
  }

  const asar = path.join(resources, 'app.asar');
  const manifest = JSON.parse(extractFile(asar, 'package.json'));
  assert.equal(manifest.main, 'desktop/main.cjs');
  for (const file of [manifest.main, 'desktop/preload.cjs', 'dist/index.html']) {
    assert(extractFile(asar, file).equals(await readFile(path.join(projectDir, file))),
      `Packaged entry differs from the source: ${file}`);
  }

  await mkdir(licenses, { recursive: true });
  for (const name of ['react', 'react-dom', 'scheduler', 'electron-builder']) {
    await copyFile(path.join(projectDir, 'node_modules', name, 'LICENSE'), path.join(licenses, `${name}.txt`));
  }
  const executable = path.join(appOutDir, `${packager.appInfo.productFilename}.exe`);
  const { stdout } = await promisify(execFile)(executable, ['-p', 'JSON.stringify(process.versions)'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 30000,
  });
  const versions = JSON.parse(stdout);
  const electron = JSON.parse(await readFile(path.join(projectDir, 'node_modules/electron/package.json')));
  assert.equal(versions.electron, electron.version, 'Packaged Electron must match the dependency lock');
  assert.match(versions.node, /^\d+\.\d+\.\d+$/);
  const nodeLicense = `node-v${versions.node}.txt`;
  await copyFile(path.join(__dirname, 'licenses', nodeLicense), path.join(licenses, nodeLicense));
  // The bundle's makensis.cmd reparses quoted NSIS /X directives on Windows.
  // Point builder at the same bundle's native Bin/makensis.exe to preserve them.
  process.env.ELECTRON_BUILDER_NSIS_DIR = await collectInstallerLicenses(licenses, {
    projectDir, nsisVersion: packager.config.toolsets.nsis,
  });
  console.log(`Verified packaged entries and licenses for Electron ${versions.electron} / Node ${versions.node}.`);
};
