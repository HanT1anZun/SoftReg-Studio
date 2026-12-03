import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { filename, prepareRuntime, runtimeRoot, version } from '../scripts/prepare-runtime.mjs';

const run = promisify(execFile);
const archive = process.env.SOFTREG_PYTHON_ARCHIVE || path.join(runtimeRoot, 'cache', filename);
const windows = process.platform === 'win32';

async function temporaryRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'SoftReg 中文 runtime '));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('rejects an invalid offline archive and preserves the last prepared directory', { skip: !windows }, async (t) => {
  const root = await temporaryRoot(t);
  const invalid = path.join(root, 'invalid.zip');
  const installed = path.join(root, 'python');
  await mkdir(installed);
  await writeFile(path.join(installed, 'saved'), 'previous');
  await writeFile(invalid, 'invalid archive');
  await assert.rejects(prepareRuntime({ root, archive: invalid }), /SHA-256 mismatch/);
  assert.equal(await readFile(path.join(installed, 'saved'), 'utf8'), 'previous');
  assert.deepEqual((await readdir(root)).sort(), ['invalid.zip', 'python']);
});

test('prepares and restores the official x64 interpreter, license and module paths', {
  skip: !windows || (!process.env.SOFTREG_PYTHON_ARCHIVE && !existsSync(archive) && !process.env.CI)
    ? 'Requires Windows and a verified archive (--archive or a prepared default cache)'
    : false,
}, async (t) => {
  const root = await temporaryRoot(t);
  const installed = await prepareRuntime({ root, archive });
  const license = await readFile(path.join(installed, 'LICENSE.txt'), 'utf8');
  assert.match(license, /PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2/i);

  const engine = path.join(root, 'engine');
  const skills = path.join(root, '.agents', 'skills', 'software-copyright-materials', 'scripts');
  await mkdir(engine);
  await mkdir(skills, { recursive: true });
  await writeFile(path.join(engine, 'runtime_probe.py'), 'value = "engine"');
  await writeFile(path.join(skills, 'skill_probe.py'), 'value = "skill"');
  const exe = path.join(installed, 'python.exe');
  const probe = [
    'import runtime_probe, skill_probe, sys, struct, ssl',
    'print(sys.version.split()[0], struct.calcsize("P") * 8, sys.flags.isolated, runtime_probe.value, skill_probe.value)',
  ].join('; ');
  const { stdout } = await run(exe, ['-B', '-c', probe], {
    cwd: root, windowsHide: true, env: { ...process.env, PYTHONPATH: root },
  });
  assert.equal(stdout.trim(), `${version} 64 1 engine skill`);

  // A second run uses the build cache and repairs the entire prepared directory.
  await mkdir(path.join(root, 'cache'));
  await copyFile(archive, path.join(root, 'cache', filename));
  await writeFile(path.join(installed, 'LICENSE.txt'), 'damaged');
  await writeFile(path.join(installed, 'stale-module.py'), 'unexpected');
  assert.equal(await prepareRuntime({ root }), installed);
  assert.equal(await readFile(path.join(installed, 'LICENSE.txt'), 'utf8'), license);
  assert.equal(existsSync(path.join(installed, 'stale-module.py')), false);
});
