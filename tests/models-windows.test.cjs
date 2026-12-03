const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

async function runInElectron() {
  const { app, safeStorage } = require('electron');
  const { createModelService } = require('../desktop/models.cjs');
  const { SOFTREG_TEST_DIRECTORY: userData, SOFTREG_TEST_ORIGIN: origin, SOFTREG_TEST_PHASE: phase } = process.env;
  app.setPath('userData', userData);
  app.disableHardwareAcceleration();
  await app.whenReady();
  assert.equal(safeStorage.isEncryptionAvailable(), true, 'Windows 凭据保护不可用');
  const invoke = createModelService({ userData, safeStorage, getEvidence: async () => [] });
  let changed;
  if (phase === 'save') {
    changed = await invoke('model.save', {
      name: 'Windows 本机测试',
      model: 'local-fixture',
      baseUrl: origin + '/v1',
      apiKey: process.env.SOFTREG_TEST_KEY,
    });
  } else {
    assert.equal(phase, 'restart');
    assert.equal(process.env.SOFTREG_TEST_KEY, undefined);
    const [saved] = await invoke('model.list');
    changed = await invoke('model.test', { id: saved.id });
  }
  const list = await invoke('model.list');
  const response = await fetch(origin + '/report', {
    method: 'POST',
    body: JSON.stringify({ phase, pid: process.pid, version: process.versions.electron, changed, list }),
  });
  assert.equal(response.status, 204);
  app.quit();
}

async function checkFiles(directory, key) {
  const representations = [Buffer.from(key), Buffer.from(key, 'utf16le'), Buffer.from(Buffer.from(key).toString('base64'))];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await checkFiles(file, key);
    if (entry.isFile()) {
      const content = await fs.readFile(file);
      assert.ok(!representations.some(representation => content.includes(representation)),
        '临时用户数据文件包含可直接还原的密钥');
    }
  }
}

if (process.versions.electron && process.type === 'browser') {
  runInElectron().catch(error => {
    // Use a message that can be shown by the harness even for a failing run.
    process.stderr.write('Electron 凭据测试失败 (' + error.name + ')\n');
    require('electron').app.exit(1);
  });
} else {
  const test = require('node:test');
  test('Windows Electron safeStorage protects a key across two application launches', {
    skip: process.platform !== 'win32' && '需要 Windows 用户的 DPAPI 凭据保护',
    timeout: 80000,
  }, async t => {
    let executable;
    try {
      executable = require('electron');
      await fs.access(executable);
    } catch {
      return t.skip('需要已安装的 Electron 可执行文件');
    }
    const tempRoot = await fs.realpath(tmpdir());
    const userData = await fs.mkdtemp(path.join(tempRoot, 'softreg-electron-key-test-'));
    t.after(async () => {
      const target = await fs.realpath(userData);
      assert.equal(path.dirname(target), tempRoot);
      assert.match(path.basename(target), /^softreg-electron-key-test-/);
      await fs.rm(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    });
    const key = randomBytes(32).toString('hex');
    const reports = [];
    let authorizedCalls = 0;
    let unauthorizedCalls = 0;
    const server = http.createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      if (request.method === 'POST' && request.url === '/report') {
        reports.push(JSON.parse(body));
        response.writeHead(204).end();
      } else if (request.method === 'POST' && request.url === '/v1/chat/completions') {
        if (request.headers.authorization !== 'Bearer ' + key || body.includes(key)) {
          unauthorizedCalls++;
          response.writeHead(401).end();
          return;
        }
        authorizedCalls++;
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }));
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }));

    for (const phase of ['save', 'restart']) {
      const env = {
        ...process.env,
        SOFTREG_TEST_DIRECTORY: userData,
        SOFTREG_TEST_ORIGIN: 'http://127.0.0.1:' + server.address().port,
        SOFTREG_TEST_PHASE: phase,
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.SOFTREG_TEST_KEY;
      if (phase === 'save') env.SOFTREG_TEST_KEY = key;
      // The fixture opens no windows and isolates Chromium's own files too.
      await promisify(execFile)(executable,
        ['--user-data-dir=' + userData, '--disable-background-networking', __filename],
        { windowsHide: true, env, timeout: 30000 });
      await checkFiles(userData, key);
    }
    assert.deepEqual(reports.map(report => report.phase), ['save', 'restart']);
    const [first, reopened] = reports;
    assert.notEqual(first.pid, reopened.pid);
    assert.equal(first.changed.id, reopened.changed.id);
    assert.equal(first.changed.status, 'untested');
    assert.equal(reopened.changed.status, 'connected');
    for (const report of reports) {
      assert.deepEqual(report.list, [report.changed]);
      assert.equal(report.changed.hasApiKey, true);
      assert.ok(!Object.hasOwn(report.changed, 'apiKey'));
      assert.ok(!Object.hasOwn(report.changed, 'encryptedKey'));
      assert.ok(!JSON.stringify(report).includes(key));
    }
    assert.equal(authorizedCalls, 1);
    assert.equal(unauthorizedCalls, 0);
    t.diagnostic('Electron ' + reopened.version + ' · Windows safeStorage');
  });
}
