import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/release-windows.mjs', import.meta.url));
const installer = 'SoftReg-Studio-1.0.0-win-x64.exe';
const source = 'SoftReg-Studio-1.0.0-source.zip';

async function fixture(t) {
  const temporary = path.resolve(os.tmpdir());
  const root = await mkdtemp(path.join(temporary, 'softreg-release-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), temporary);
    assert.ok(path.basename(root).startsWith('softreg-release-test-'));
    await rm(root, { recursive: true, force: true });
  });
  const git = async (...args) => (await exec('git', args, { cwd: root })).stdout.trimEnd();
  const commit = async () => {
    await git('add', '-A');
    await git('-c', 'user.name=Release Test', '-c', 'user.email=release@example.invalid', 'commit', '--no-gpg-sign', '-m', 'fixture');
  };
  const write = async (name, content) => {
    const filename = path.join(root, name);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, content);
  };
  await git('init', '-q');
  await write('.gitignore', 'release/\n.runtime/\n');
  await write('package.json', JSON.stringify({ name: 'softreg-studio', version: '1.0.0' }));
  await write('package-lock.json', JSON.stringify({ packages: { '': { version: '1.0.0' } } }));
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md', '.agents/skills/software-copyright-materials/SKILL.md',
    '.agents/skills/software-copyright-materials/scripts/analyze_project.py', 'desktop/main.cjs', 'engine/studio.py',
    'electron-builder.yml', 'scripts/prepare-runtime.mjs']) {
    await write(name, `fixture ${name}\n`);
  }
  const incomplete = Buffer.alloc(200);
  incomplete.write('MZ');
  incomplete.writeUInt32LE(128, 60);
  incomplete.write('PE\0\0', 128);
  const exe = path.join(root, 'release', installer);
  if (process.platform === 'win32') {
    await mkdir(path.dirname(exe));
    // The native trust provider distinguishes an unsigned executable from a truncated PE header.
    await exec(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference = "Stop"; Add-Type -TypeDefinition "public class Example { public static void Main() {} }" -OutputType ConsoleApplication -OutputAssembly $env:SOFTREG_TEST_EXE'],
      { env: { ...process.env, SOFTREG_TEST_EXE: exe }, windowsHide: true });
  } else {
    await write(`release/${installer}`, incomplete);
  }
  const pe = await readFile(exe);
  await commit();
  return { root, git, write, commit, pe, incomplete, output: path.join(root, '.runtime/release-assets'),
    run: (...args) => exec(process.execPath, [script, ...args], { cwd: root }) };
}

test('tagged release contains the committed sources, measured unsigned status and independently verifiable hashes', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t);
  await f.git('tag', 'v1.0.0');
  await f.write('.runtime/private-cache', 'cache');
  await f.write('release/SoftReg-Studio-0.9.0-win-x64.exe', 'previous installer');
  await f.run('--tag', 'v1.0.0');
  assert.deepEqual((await readdir(f.output)).sort(), [installer, source, 'SHA256SUMS', 'RELEASE-NOTES.md'].sort());
  const read = name => readFile(path.join(f.output, name));
  assert.deepEqual(await read(installer), f.pe);
  const expected = path.join(f.root, '.runtime/expected.zip');
  await f.git('archive', '--format=zip', '--prefix=SoftReg-Studio-1.0.0/', `--output=${expected}`, 'HEAD');
  assert.deepEqual(await read(source), await readFile(expected));
  const archived = (await read(source)).toString('latin1');
  assert.ok(archived.includes('SoftReg-Studio-1.0.0/.agents/skills/software-copyright-materials/SKILL.md'));
  assert.ok(archived.includes('SoftReg-Studio-1.0.0/THIRD_PARTY_NOTICES.md'));
  assert.equal(archived.includes('private-cache'), false);
  const notes = (await read('RELEASE-NOTES.md')).toString();
  assert.ok(notes.includes(await f.git('rev-parse', 'HEAD')));
  assert.ok(notes.includes('OfficeCLI'));
  assert.match(notes, /未做 Authenticode 签名.*`NotSigned`/);
  assert.ok(notes.includes('SHA256SUMS'));
  const expectedLines = [];
  for (const name of [installer, source, 'RELEASE-NOTES.md']) {
    const hash = createHash('sha256').update(await read(name)).digest('hex');
    expectedLines.push(`${hash}  ${name}`);
  }
  assert.equal((await read('SHA256SUMS')).toString(), `${expectedLines.join('\n')}\n`);
  await assert.rejects(f.run(), /发布目录已存在/);
  assert.deepEqual(await read(installer), f.pe);
});

test('branch build requires matching version, committed inputs and a Windows executable', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run('--tag', 'v0.9.0'), /发布标签/);
  await f.git('tag', 'v1.0.0');
  await f.write('desktop/main.cjs', 'new build input');
  await assert.rejects(f.run(), /源码已提交/);
  await f.commit();
  await assert.rejects(f.run('--tag', 'v1.0.0'), /发布标签/);
  await f.write(`release/${installer}`, 'not an installer');
  await assert.rejects(f.run(), /Windows PE/);
  await f.write(`release/${installer}`, f.incomplete);
  if (process.platform !== 'win32') {
    await assert.rejects(f.run(), /Windows.*Authenticode/);
    return;
  }
  await assert.rejects(f.run(), /无法验证安装包的 Authenticode 状态/);
  await assert.rejects(readdir(f.output), { code: 'ENOENT' });
  await f.write(`release/${installer}`, f.pe);
  await f.run();
  assert.deepEqual(await readFile(path.join(f.output, installer)), f.pe);
});

test('incomplete source and mismatched lockfile fail before producing release assets', async t => {
  const f = await fixture(t);
  await f.git('rm', 'LICENSE');
  await f.commit();
  await assert.rejects(f.run(), /缺少 LICENSE/);
  await f.write('LICENSE', 'restored license');
  await f.write('package-lock.json', JSON.stringify({ packages: { '': { version: '0.5.0' } } }));
  await f.commit();
  await assert.rejects(f.run(), /package-lock.json 与发布版本不同/);
  await assert.rejects(readdir(f.output), { code: 'ENOENT' });
});
