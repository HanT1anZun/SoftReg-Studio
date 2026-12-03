// Invoked by windows-install.ps1 against an application installed in a disposable account.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [executable, mode, fixtureId, selectedPath] = process.argv.slice(2);
assert(executable && ['seed', 'upgrade', 'restore'].includes(mode) && fixtureId && selectedPath);
// Windows runners may expose the temporary user's directory under its 8.3 alias.
const project = await realpath(selectedPath);
const resources = path.join(path.dirname(executable), 'resources');
const providerName = `Packaging acceptance ${fixtureId}`;
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(path|node_options|node_path|pythonpath|pythonhome|electron_run_as_node)$/i.test(key)) delete env[key];
}
// The test harness uses Node. The installed application and its material engine get OS tools only.
const systemRoot = process.env.SystemRoot;
env.PATH = [path.join(systemRoot, 'System32'), systemRoot,
  path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0')].join(path.delimiter);

function stopTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const killed = spawnSync(path.join(systemRoot, 'System32', 'taskkill.exe'),
    ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000, stdio: 'ignore' });
  if (killed.status !== 0) child.kill();
}

async function checkShellProject() {
  const profile = await mkdtemp(path.join(path.dirname(project), 'softreg-qa-profile-'));
  const child = spawn(executable, ['--softreg-smoke-test', '--softreg-qa'], {
    env: { ...env, SOFTREG_QA_PROFILE: profile, SOFTREG_QA_PROJECT: project },
    cwd: project, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-3000); });
  let timeout;
  try {
    const [status] = await Promise.race([once(child, 'exit'), new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Desktop project smoke test timed out')), 90000);
    })]);
    assert.equal(status, 0, `Desktop project smoke test failed. ${diagnostics}`);
  } finally {
    clearTimeout(timeout);
    stopTree(child);
  }
  // project.open records the selected project only after the bundled material engine returns a view.
  const recent = JSON.parse(await readFile(path.join(profile, 'recent-projects.json'), 'utf8'));
  const canonicalProject = (await realpath(project)).toLowerCase();
  assert(recent.some((entry) => path.normalize(entry).toLowerCase() === canonicalProject),
    'Desktop smoke test did not open the fixture through the packaged engine');
  console.log('Packaged workbench opened the fixture through preload, IPC and embedded Python.');
}

function checkEngine() {
  const run = spawnSync(path.join(resources, 'python', 'python.exe'),
    ['-B', '-X', 'utf8', path.join(resources, 'engine', 'studio.py')], {
      env, cwd: project, windowsHide: true, timeout: 90000, encoding: 'utf8',
      input: JSON.stringify({ action: 'material.load', project, payload: {} }),
    });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stderr);
  const reply = JSON.parse(run.stdout);
  assert.equal(reply.ok, true, reply.error);
  assert.equal(path.resolve(reply.data.path).toLowerCase(), path.resolve(project).toLowerCase());
  assert(reply.data.files.some((file) => path.basename(file.path) === 'main.py'), 'Engine did not discover fixture source');
}

async function availablePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function findRenderer(child, port) {
  const expectedFile = path.join(resources, 'app.asar', 'dist', 'index.html').toLowerCase();
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    assert.equal(child.exitCode, null, 'Installed app exited before loading its window');
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
      const targets = await response.json();
      const renderer = targets.find(({ type, url }) => type === 'page' && url.startsWith('file:')
        && path.normalize(fileURLToPath(url)).toLowerCase() === expectedFile);
      // Chromium can announce the final URL before replacing the initial document.
      // Probe the mounted app before issuing any IPC call that changes settings.
      if (renderer && await evaluate(renderer.webSocketDebuggerUrl,
        "document.readyState === 'complete' && typeof window.studio?.invoke === 'function' && !!document.querySelector('#root > *')")) {
        return renderer.webSocketDebuggerUrl;
      }
    } catch {
      // The inspection endpoint and its final renderer context initialize separately.
    }
    await delay(200);
  }
  throw new Error(`Installed app did not load ${expectedFile}`);
}

async function evaluate(endpoint, expression) {
  const socket = new WebSocket(endpoint);
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Renderer timed out')), 30000);
      socket.addEventListener('error', () => reject(new Error('Renderer connection failed')));
      socket.addEventListener('close', () => reject(new Error('Renderer disconnected')));
      socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true } })));
      socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.id !== 1) return;
        const details = message.result?.exceptionDetails;
        if (message.error || details) {
          reject(new Error(message.error?.message || details.exception?.description || details.text));
        } else {
          resolve(message.result.result.value);
        }
      });
    });
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

// Serialized and evaluated inside the installed renderer, where only its public preload API is available.
async function verifyWindow(mode, providerName) {
  if (!document.body?.innerText.trim()) throw new Error('Packaged workbench is blank');
  const recent = await window.studio.invoke('project.recent');
  if (!Array.isArray(recent)) throw new Error('Project history did not return an array');
  if (mode === 'seed') {
    await window.studio.invoke('model.save', { name: providerName, baseUrl: 'https://example.invalid/v1',
      model: 'acceptance-fixture', apiKey: 'disposable-test-value' });
  }
  const providers = await window.studio.invoke('model.list');
  if (!providers.some((provider) => provider.name === providerName)) {
    throw new Error(`Model settings were not available during ${mode}`);
  }
  return true;
}

async function checkApp() {
  const port = await availablePort();
  const child = spawn(executable, ['--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${port}`],
    { cwd: project, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-3000); });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    await once(child, 'spawn');
    const endpoint = await findRenderer(child, port);
    const expression = `(${verifyWindow.toString()})(${JSON.stringify(mode)}, ${JSON.stringify(providerName)})`;
    assert.equal(await evaluate(endpoint, expression), true);
    await evaluate(endpoint, 'setTimeout(() => window.close(), 100); true');
    await Promise.race([exited, delay(10000, undefined, { ref: false })]);
  } catch (error) {
    if (diagnostics) console.error(diagnostics);
    throw error;
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      stopTree(child);
      await Promise.race([exited, delay(5000, undefined, { ref: false }).then(() => {
        throw new Error('Installed app did not terminate');
      })]);
    }
  }
}

if (mode === 'upgrade') {
  await checkShellProject();
  checkEngine();
}
await checkApp();
