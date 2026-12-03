import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const script = fileURLToPath(import.meta.url);
export const runtimeRoot = path.resolve(path.dirname(script), '..', '.runtime');
export const version = '3.12.10';
export const filename = `python-${version}-embed-amd64.zip`;
export const downloadUrl = `https://www.python.org/ftp/python/${version}/${filename}`;
// SHA2_256 messageDigest in the PSF release's python-3.12.10-embed-amd64.zip.sigstore.
export const sha256 = '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3';

function verify(bytes, source) {
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== sha256) {
    throw new Error(`SHA-256 mismatch for ${source}: expected ${sha256}, received ${actual}`);
  }
  return bytes;
}

async function getArchive(archive, cache, stage) {
  if (archive) return verify(await readFile(archive), archive);

  let cached;
  try {
    cached = await readFile(cache);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (cached) {
    try {
      return verify(cached, cache);
    } catch (error) {
      console.warn(`${error.message}. Downloading a fresh copy.`);
    }
  }

  const response = await fetch(downloadUrl, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}): ${downloadUrl}`);
  const bytes = verify(Buffer.from(await response.arrayBuffer()), downloadUrl);
  const tempCache = path.join(stage, 'download.zip');
  await writeFile(tempCache, bytes);
  await mkdir(path.dirname(cache), { recursive: true });
  await rename(tempCache, cache);
  return bytes;
}

async function unpack(verifiedZip, directory) {
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '[IO.Compression.ZipFile]::ExtractToDirectory($env:SOFTREG_ARCHIVE_INPUT, $env:SOFTREG_STAGE_OUTPUT)',
  ].join('; ');
  await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true,
    env: { ...process.env, SOFTREG_ARCHIVE_INPUT: verifiedZip, SOFTREG_STAGE_OUTPUT: directory },
  });

  // The isolated interpreter ignores PYTHONPATH and the invoked script's directory.
  // Only the two installed application module directories are needed for sibling imports.
  await appendFile(path.join(directory, 'python312._pth'),
    '\r\n../engine\r\n../.agents/skills/software-copyright-materials/scripts\r\n');
}

export async function prepareRuntime({ archive, root = runtimeRoot } = {}) {
  if (process.platform !== 'win32') throw new Error('Windows is required to prepare the embedded runtime.');
  await mkdir(root, { recursive: true });
  const stage = await mkdtemp(path.join(root, 'prepare-'));
  const target = path.join(root, 'python');
  const prepared = path.join(stage, 'python');
  const backup = path.join(stage, 'previous');
  let preserveBackup = false;
  try {
    const bytes = await getArchive(archive, path.join(root, 'cache', filename), stage);
    const verifiedZip = path.join(stage, filename);
    await writeFile(verifiedZip, bytes);
    await unpack(verifiedZip, prepared);

    try {
      await rename(target, backup);
      preserveBackup = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      await rename(prepared, target);
      preserveBackup = false;
    } catch (error) {
      if (preserveBackup) {
        try {
          await rename(backup, target);
          preserveBackup = false;
        } catch (restoreError) {
          throw new AggregateError([error, restoreError], `Could not replace runtime. Previous copy: ${backup}`);
        }
      }
      throw error;
    }
  } finally {
    if (!preserveBackup) await rm(stage, { recursive: true, force: true });
  }
  return target;
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  try {
    const { values } = parseArgs({ options: { archive: { type: 'string' }, help: { type: 'boolean' } } });
    if (values.help) {
      console.log('node scripts/prepare-runtime.mjs [--archive <official ZIP>]\nOffline builds may also set SOFTREG_PYTHON_ARCHIVE.');
    } else {
      const target = await prepareRuntime({ archive: values.archive ?? process.env.SOFTREG_PYTHON_ARCHIVE });
      console.log(`Prepared CPython ${version} Windows x64 at ${target} (archive SHA-256 ${sha256}).`);
    }
  } catch (error) {
    console.error(error.message, error.cause?.message || '');
    process.exitCode = 1;
  }
}
