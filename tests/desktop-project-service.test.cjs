'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createEngineRunner, createProjectService } = require('../desktop/project-service.cjs');

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'softreg-desktop-test-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const a = path.join(base, '甲项目');
  const b = path.join(base, '乙项目');
  const userData = path.join(base, 'profile');
  await Promise.all([fs.mkdir(a), fs.mkdir(b)]);
  return { a, b, userData, base };
}

function latch() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('only native choices and recorded canonical projects can be opened', async t => {
  const { a, b, userData } = await fixture(t);
  let choice = null;
  const runEngine = async (action, directory) => ({ path: directory, action });
  const options = { userData, chooseProject: () => choice, runEngine };
  const service = createProjectService(options);
  assert.deepEqual(await service.invoke('project.recent'), []);
  assert.equal(await service.invoke('project.open'), null);
  await assert.rejects(service.invoke('material.load'), /先打开项目/);
  await assert.rejects(service.invoke('project.open', { path: b }), /参数/);
  await assert.rejects(service.invoke('project.resume', { path: b }), /尚未登记/);
  choice = a;
  const view = await service.invoke('project.open');
  assert.equal(view.path, await fs.realpath(a));
  choice = b;
  await service.invoke('project.open');
  const reopened = createProjectService(options);
  await reopened.invoke('project.resume', { path: view.path });
  assert.deepEqual(await reopened.invoke('project.recent'), [view.path, await fs.realpath(b)]);
  assert.deepEqual(await fs.readdir(userData), ['recent-projects.json']);
});

test('queues serialize changes for their original project and invalidate stale evidence', async t => {
  const { a, b, userData } = await fixture(t);
  let choice = a;
  const entered = latch();
  const release = latch();
  const calls = [];
  const service = createProjectService({
    userData, chooseProject: () => choice,
    runEngine: async (action, project, payload) => {
      if (action !== 'material.load') calls.push([action, project]);
      if (action === 'material.update' && payload.manual === 'write') {
        entered.resolve();
        await release.promise;
      }
      return { path: project };
    }
  });
  const current = await service.invoke('project.open');
  const expected = service.snapshot();
  const one = service.invoke('material.update', { manual: 'write' });
  await entered.promise;
  const two = service.invoke('material.confirm', { stage: 'markdown' });
  const stale = service.evidence(expected);
  const staleFailure = assert.rejects(stale, /已经切换/);
  choice = b;
  await service.invoke('project.open');
  release.resolve();
  await Promise.all([one, two, staleFailure]);
  assert.deepEqual(calls, [['material.update', current.path], ['material.confirm', current.path]]);
  assert.equal(service.snapshot().path, await fs.realpath(b));
});

test('a moved project cannot silently redirect subsequent evidence requests', async t => {
  const { a, b, userData } = await fixture(t);
  const service = createProjectService({
    userData, chooseProject: () => a, runEngine: async (_action, dir) => ({ path: dir })
  });
  const opened = await service.invoke('project.open');
  await fs.rename(a, a + '-old');
  await fs.symlink(b, a, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(service.evidence(service.snapshot()), /位置已改变/);
  await assert.rejects(service.invoke('project.resume', { path: opened.path }), /位置已改变/);
});

test('passes page density through update, refresh and resume and rejects invalid values before writing', async t => {
  const { a, userData } = await fixture(t);
  let codeLinesPerPage = 55;
  const service = createProjectService({
    userData, chooseProject: () => a,
    runEngine: async (action, dir, payload) => {
      if (action === 'material.update') codeLinesPerPage = payload.codeLinesPerPage;
      return { path: dir, codeLinesPerPage };
    }
  });
  const opened = await service.invoke('project.open');
  assert.equal(opened.codeLinesPerPage, 55);
  for (const density of [50, 56, 65]) {
    const updated = await service.invoke('material.update', { codeLinesPerPage: density });
    assert.equal(updated.codeLinesPerPage, density);
    assert.equal((await service.invoke('material.load')).codeLinesPerPage, density);
  }
  for (const value of [49, 66, 55.5, '56', null]) {
    await assert.rejects(service.invoke('material.update', { codeLinesPerPage: value }), /50 至 65/);
  }
  assert.equal((await service.invoke('project.resume', { path: opened.path })).codeLinesPerPage, 65);
});

test('screenshot imports only use native image selections and cancellation preserves the model', async t => {
  const { a, base, userData } = await fixture(t);
  const image = path.join(base, '1-页面.png');
  await fs.writeFile(image, 'stand-in for native selection');
  let images = [];
  const calls = [];
  const service = createProjectService({
    userData, chooseProject: () => a, chooseImages: () => images,
    runEngine: async (action, project, payload) => { calls.push({ action, project, payload }); return { path: project }; }
  });
  await service.invoke('project.open');
  await assert.rejects(service.invoke('material.screenshots', { method: 'user-supplied', paths: [image] }), /参数/);
  await assert.rejects(service.invoke('material.update', { selectedFiles: ['../secret'] }), /项目内/);
  await assert.rejects(service.invoke('material.screenshots', { method: 'playwright-cli', url: 'file:///tmp' }), /http/);
  await service.invoke('material.screenshots', { method: 'user-supplied' });
  assert.equal(calls.at(-1).action, 'material.load');
  images = [image];
  await service.invoke('material.screenshots', { method: 'user-supplied' });
  assert.deepEqual(calls.at(-1).payload, { method: 'user-supplied', paths: [await fs.realpath(image)] });
  await assert.rejects(service.invoke('material.unknown'), /未知/);
});

test('engine runner exchanges isolated UTF-8 JSON and supports trusted sibling modules', async t => {
  const { a, base } = await fixture(t);
  const engine = path.join(base, 'engine');
  await fs.mkdir(engine);
  await fs.writeFile(path.join(engine, 'sibling.py'), 'LABEL = "登记资料"');
  await fs.writeFile(path.join(engine, 'studio.py'), [
    'import json, sys',
    'from sibling import LABEL',
    'request = json.load(sys.stdin)',
    'assert sys.flags.isolated == 1 and sys.flags.utf8_mode == 1',
    'if request["action"] == "fail":',
    '    print(json.dumps({"ok":False, "error":"材料不完整"}, ensure_ascii=False))',
    '    sys.exit(1)',
    'print(json.dumps({"ok":True, "data":[LABEL, request["project"], request["payload"]]}, ensure_ascii=False))'
  ].join('\n'));
  const run = createEngineRunner({ packaged: false, appPath: base, pythonPath: process.env.SOFTREG_PYTHON });
  const payload = { value: "界面' $() & \n内容" };
  assert.deepEqual(await run('material.load', a, payload), ['登记资料', a, payload]);
  await assert.rejects(run('fail', a, {}), /材料不完整/);
});
