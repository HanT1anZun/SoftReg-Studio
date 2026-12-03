const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createModelService } = require('../desktop/models.cjs');

// Keep the OS keyring boundary visible to tests, including calls after a restart.
function keyring() {
  const entries = new Map();
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const opaque = randomBytes(32);
      entries.set(opaque.toString('hex'), value);
      return opaque;
    },
    decryptString(opaque) {
      const value = entries.get(opaque.toString('hex'));
      if (value === undefined) throw new Error('Unrecognized keyring entry');
      return value;
    },
  };
}

async function fixture(t, overrides = {}) {
  const tempRoot = await fs.realpath(tmpdir());
  const userData = await fs.mkdtemp(path.join(tempRoot, 'softreg-model-test-'));
  t.after(async () => {
    const target = await fs.realpath(userData);
    assert.equal(path.dirname(target), tempRoot);
    assert.match(path.basename(target), /^softreg-model-test-/);
    await fs.rm(target, { recursive: true, force: true });
  });
  const options = { userData, safeStorage: keyring(), getEvidence: async () => [], ...overrides };
  return { userData, invoke: createModelService(options), restart: () => createModelService(options) };
}

const completion = { choices: [{ message: { role: 'assistant', content: 'OK' } }] };

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

async function endpoint(t, respond = (_request, response) => json(response, 200, completion)) {
  const calls = [];
  const server = http.createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const call = {
        path: request.url,
        method: request.method,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      calls.push(call);
      await respond(call, response);
    } catch {
      response.destroy();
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
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, calls };
}

function provider(baseUrl, extra = {}) {
  return { name: '本机模型', model: 'studio-fixture', baseUrl, ...extra };
}

async function confirmedSelection(invoke, evidence) {
  const current = (await invoke('model.list')).find(item => item.isDefault);
  assert.ok(current && current.revision, '公开设置应包含当前提供方的配置版本');
  return {
    providerId: current.id,
    providerRevision: current.revision,
    paths: evidence.map(item => item.path),
    evidenceHashes: Object.fromEntries(evidence.map(item =>
      [item.path, createHash('sha256').update(item.text, 'utf8').digest('hex')])),
  };
}

function publicOnly(value, key) {
  const serialized = JSON.stringify(value);
  assert.ok(!serialized.includes(key), '公共返回值包含凭据');
  assert.ok(!serialized.includes('"apiKey":'), '公共返回值包含凭据字段');
}

async function readStoredFiles(directory) {
  const content = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) content.push(...await readStoredFiles(entryPath));
    else if (entry.isFile()) content.push(await fs.readFile(entryPath));
  }
  return content;
}

test('save, restart, test and clear a credential through the public interface', async t => {
  const projectText = 'PRIVATE_PROJECT_DATA_FOR_LOCAL_TEST';
  let evidenceReads = 0;
  const { userData, invoke, restart } = await fixture(t, {
    getEvidence: async () => { evidenceReads++; return [{ path: 'notes.md', text: projectText }]; },
  });
  const local = await endpoint(t);
  const key = 'local-fixture-credential-01';
  assert.deepEqual(await invoke('model.list'), []);
  const input = provider(local.baseUrl);
  const saved = await invoke('model.save', { ...input, apiKey: key });
  assert.equal(saved.hasApiKey, true);
  assert.equal(saved.isDefault, true);
  assert.equal(saved.status, 'untested');
  publicOnly(saved, key);
  const stored = await readStoredFiles(userData);
  assert.ok(stored.length > 0);
  assert.ok(stored.every(file => !file.includes(key)), '磁盘配置包含明文凭据');

  const reopened = restart();
  publicOnly(await reopened('model.list'), key);
  const edited = await reopened('model.save', { ...input, id: saved.id, apiKey: '' });
  assert.equal(edited.hasApiKey, true);
  assert.equal(local.calls.length, 0);
  const tested = await reopened('model.test', { id: saved.id });
  assert.equal(tested.status, 'connected');
  publicOnly(tested, key);
  assert.equal(evidenceReads, 0);
  assert.equal(local.calls.length, 1);
  const [call] = local.calls;
  assert.equal(call.method, 'POST');
  assert.equal(call.path, '/v1/chat/completions');
  assert.equal(call.headers.authorization, `Bearer ${key}`);
  assert.equal(JSON.parse(call.body).model, input.model);
  assert.ok(!call.body.includes(projectText));
  assert.ok(!call.body.includes(key));

  const cleared = await reopened('model.save', { ...input, id: saved.id, clearApiKey: true });
  assert.equal(cleared.hasApiKey, false);
  assert.equal(cleared.status, 'untested');
  const afterClear = restart();
  await afterClear('model.test', { id: saved.id });
  assert.equal(local.calls[1].headers.authorization, undefined);
});

test('an unavailable OS keyring permits a keyless local model and rejects credential writes', async t => {
  const unsafe = {
    isEncryptionAvailable: () => false,
    encryptString: () => assert.fail('unavailable keyring was used'),
    decryptString: () => assert.fail('unavailable keyring was used'),
  };
  const { invoke, userData } = await fixture(t, { safeStorage: unsafe });
  const local = await endpoint(t);
  const key = 'local-fixture-credential-02';
  const input = provider(local.baseUrl);
  await assert.rejects(invoke('model.save', { ...input, apiKey: key }), error => {
    assert.ok(!error.message.includes(key));
    assert.match(error.message, /[\u3400-\u9fff]/u);
    return true;
  });
  assert.deepEqual(await invoke('model.list'), []);
  assert.ok((await readStoredFiles(userData)).every(file => !file.includes(key)));
  const saved = await invoke('model.save', input);
  await invoke('model.test', { id: saved.id });
  assert.equal(local.calls[0].headers.authorization, undefined);
});

test('a change to the endpoint requires explicit credential replacement or removal and a new test', async t => {
  const doc = { path: 'README.md', text: 'Local project overview' };
  const { invoke } = await fixture(t, {
    getEvidence: async () => [doc],
  });
  const oldEndpoint = await endpoint(t);
  const newEndpoint = await endpoint(t);
  const oldKey = 'local-fixture-old-key';
  const newKey = 'local-fixture-new-key';
  const saved = await invoke('model.save', provider(oldEndpoint.baseUrl, { apiKey: oldKey }));
  await invoke('model.test', { id: saved.id });
  const moved = provider(newEndpoint.baseUrl, { id: saved.id });
  await assert.rejects(invoke('model.save', moved));
  assert.equal((await invoke('model.list'))[0].baseUrl, saved.baseUrl);

  const changed = await invoke('model.save', { ...moved, apiKey: newKey });
  assert.equal(changed.status, 'untested');
  await assert.rejects(invoke('model.analyze', await confirmedSelection(invoke, [doc])));
  assert.equal(newEndpoint.calls.length, 0);
  await invoke('model.test', { id: saved.id });
  assert.equal(newEndpoint.calls[0].headers.authorization, `Bearer ${newKey}`);
  const back = await invoke('model.save', provider(oldEndpoint.baseUrl, { id: saved.id, clearApiKey: true }));
  assert.equal(back.hasApiKey, false);
  assert.equal(back.status, 'untested');
});

test('the default is unique and deletion persists across a restart', async t => {
  const { invoke, restart } = await fixture(t);
  const local = await endpoint(t);
  const first = await invoke('model.save', provider(local.baseUrl));
  const second = await invoke('model.save', provider(local.baseUrl, { name: '第二个提供方', model: 'second-model' }));
  assert.equal(first.isDefault, true);
  assert.equal(second.isDefault, false);
  await invoke('model.test', { id: first.id });
  await invoke('model.test', { id: second.id });
  assert.equal((await invoke('model.default', { id: second.id })).isDefault, true);
  const reopened = restart();
  const list = await reopened('model.list');
  assert.deepEqual(list.filter(p => p.isDefault).map(p => p.id), [second.id]);
  assert.equal(await reopened('model.delete', { id: second.id }), null);
  const [remaining] = await reopened('model.list');
  assert.equal(remaining.id, first.id);
  assert.equal(remaining.isDefault, true);
  await reopened('model.delete', { id: first.id });
  assert.deepEqual(await restart()('model.list'), []);
});

test('a provider failure exposes a Chinese error without response text or credentials', async t => {
  const key = 'local-fixture-reflected-credential';
  const debugDetail = 'PRIVATE_LOCAL_PROVIDER_DEBUG_DETAILS';
  const local = await endpoint(t, (_request, response) =>
    json(response, 401, { error: { message: `${debugDetail} Bearer ${key}` } }));
  const { invoke, restart } = await fixture(t);
  const saved = await invoke('model.save', provider(local.baseUrl, { apiKey: key }));
  await assert.rejects(invoke('model.test', { id: saved.id }), error => {
    assert.match(error.message, /[\u3400-\u9fff]/u);
    assert.ok(!error.message.includes(key));
    assert.ok(!error.message.includes(debugDetail));
    return true;
  });
  const [failed] = await restart()('model.list');
  assert.equal(failed.status, 'failed');
  publicOnly(failed, key);
  assert.ok(!JSON.stringify(failed).includes(debugDetail));
});

test('an endpoint redirect never contacts the second server', async t => {
  const { invoke } = await fixture(t);
  const destination = await endpoint(t);
  const source = await endpoint(t, (_request, response) => {
    response.writeHead(307, { Location: destination.baseUrl + '/chat/completions' });
    response.end();
  });
  const saved = await invoke('model.save', provider(source.baseUrl, { apiKey: 'redirect-fixture-key' }));
  await assert.rejects(invoke('model.test', { id: saved.id }));
  assert.equal(source.calls.length, 1);
  assert.equal(destination.calls.length, 0);
  assert.equal((await invoke('model.list'))[0].status, 'failed');
});

test('an HTTP success without a chat completion fails the connectivity test', async t => {
  const { invoke } = await fixture(t);
  const local = await endpoint(t, (_request, response) => json(response, 200, { healthy: true }));
  const saved = await invoke('model.save', provider(local.baseUrl));
  await assert.rejects(invoke('model.test', { id: saved.id }));
  assert.equal((await invoke('model.list'))[0].status, 'failed');
});

test('invalid endpoints cannot publish credentials through public settings or errors', async t => {
  const { invoke } = await fixture(t);
  const sensitive = 'local-endpoint-secret';
  const addresses = [
    'https://fixture:' + sensitive + '@api.example.invalid/v1',
    'https://api.example.invalid/v1?token=' + sensitive,
    'https://api.example.invalid/v1#' + sensitive,
    'http://api.example.invalid/v1',
    'file:///fixture',
  ];
  for (const baseUrl of addresses) {
    await assert.rejects(invoke('model.save', provider(baseUrl)), error => {
      assert.ok(!error.message.includes(sensitive));
      assert.match(error.message, /[\u3400-\u9fff]/u);
      return true;
    });
  }
  assert.deepEqual(await invoke('model.list'), []);
});

test('save preserves a custom HTTPS API path without a connectivity test', async t => {
  const { invoke, restart } = await fixture(t);
  const baseUrl = 'https://gateway.example.invalid/team/office/models/v1';
  const saved = await invoke('model.save', provider(baseUrl));
  assert.equal(saved.baseUrl, baseUrl);
  assert.equal(saved.status, 'untested');
  assert.equal((await restart()('model.list'))[0].baseUrl, baseUrl);
});

test('analysis rejects empty or unknown evidence selections before contacting the endpoint', async t => {
  const known = { path: 'README.md', text: 'KNOWN_EVIDENCE' };
  const missing = { path: 'missing.md', text: 'PREVIOUSLY_VISIBLE' };
  const { invoke } = await fixture(t, {
    getEvidence: async () => [known],
  });
  const local = await endpoint(t);
  const saved = await invoke('model.save', provider(local.baseUrl));
  await invoke('model.test', { id: saved.id });
  for (const docs of [[], [missing], [known, missing]]) {
    await assert.rejects(invoke('model.analyze', await confirmedSelection(invoke, docs)));
  }
  assert.equal(local.calls.length, 1);
});

test('an endpoint change while reading evidence blocks the request even after the new endpoint passes a test',
  { timeout: 8000 }, async t => {
    const doc = { path: 'src/页面.ts', text: '聊天中勾选的项目证据。' };
    let notifyRead;
    let finishRead;
    const reading = new Promise(resolve => { notifyRead = resolve; });
    const result = new Promise(resolve => { finishRead = resolve; });
    const { invoke } = await fixture(t, {
      getEvidence: async () => { notifyRead(); return result; },
    });
    const oldEndpoint = await endpoint(t);
    const newEndpoint = await endpoint(t);
    const saved = await invoke('model.save', provider(oldEndpoint.baseUrl));
    await invoke('model.test', { id: saved.id });
    const snapshot = await confirmedSelection(invoke, [doc]);
    const analysis = invoke('model.analyze', snapshot);
    await Promise.race([reading, analysis.then(() => assert.fail('analysis never requested fresh evidence'))]);
    try {
      await invoke('model.save', provider(newEndpoint.baseUrl, { id: saved.id }));
      await invoke('model.test', { id: saved.id });
      const current = await confirmedSelection(invoke, [doc]);
      assert.notEqual(current.providerRevision, snapshot.providerRevision);
    } finally {
      finishRead([doc]);
    }
    await assert.rejects(analysis);
    assert.equal(oldEndpoint.calls.length, 1);
    assert.equal(newEndpoint.calls.length, 1);
    assert.ok(!oldEndpoint.calls[0].body.includes(doc.text));
    assert.ok(!newEndpoint.calls[0].body.includes(doc.text));
  });

test('an in-flight test cannot mark a changed model connected', { timeout: 8000 }, async t => {
  const { invoke, restart } = await fixture(t);
  let received;
  let release;
  const started = new Promise(resolve => { received = resolve; });
  const reply = new Promise(resolve => { release = resolve; });
  const local = await endpoint(t, async (_request, response) => {
    received();
    await reply;
    json(response, 200, completion);
  });
  const saved = await invoke('model.save', provider(local.baseUrl));
  const testing = invoke('model.test', { id: saved.id });
  await Promise.race([started, testing.then(() => assert.fail('test completed without a request'))]);
  const saving = invoke('model.save', provider(local.baseUrl, { id: saved.id, model: 'changed-model' }));
  release();
  const [, saveResult] = await Promise.allSettled([testing, saving]);
  assert.equal(saveResult.status, 'fulfilled');
  const [changed] = await restart()('model.list');
  assert.equal(changed.model, 'changed-model');
  assert.equal(changed.status, 'untested');
});

test('concurrent creates preserve all entries and exactly one default', async t => {
  const { invoke, restart } = await fixture(t);
  const local = await endpoint(t);
  const names = ['本机甲', '本机乙', '本机丙', '本机丁'];
  await Promise.all(names.map(name => invoke('model.save', provider(local.baseUrl, { name }))));
  const list = await restart()('model.list');
  assert.deepEqual(list.map(p => p.name).sort(), names.sort());
  assert.equal(new Set(list.map(p => p.id)).size, names.length);
  assert.equal(list.filter(p => p.isDefault).length, 1);
});
