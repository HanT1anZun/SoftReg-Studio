const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const http = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createModelService } = require('../desktop/models.cjs');

const selected = { path: 'docs/还书.md', text: '扫描借阅编号，点击确认归还，页面显示已归还。' };
const unselected = { path: 'src/private-draft.ts', text: 'EXCLUDED_DRAFT_5847' };
const feature = '还书登记';

function businessDraft() {
  return {
    software_name: '图书流通登记系统',
    product_positioning: '供图书馆服务台办理还书登记的工具。',
    industry: '图书馆管理',
    target_users: ['服务台管理员'],
    core_value: '协助管理员记录归还结果。',
    business_features: [feature],
    business_feature_details: { [feature]: '根据借阅编号登记还书并查看当前状态。' },
    operation_flow: ['扫描借阅编号', '确认归还', '查看登记状态'],
    application_purpose: '帮助图书馆服务台完成还书登记。',
    // The fixture deliberately exercises the upstream minimum narrative length.
    main_functions: '管理员在还书登记页扫描借阅编号，对照借阅记录，点击确认归还，查看页面显示的归还结果。'.repeat(15),
    technical_characteristics: '通过借阅编号关联记录和归还状态。',
    software_category: '应用软件',
    software_technical_option: '应用软件',
    manual_sections: [{
      title: '使用说明',
      intent: '介绍服务台办理还书的使用场景。',
      paragraphs: ['服务台管理员收到图书后，可以办理还书登记。'],
    }],
    manual_modules: [{
      title: feature,
      evidence: [selected.path],
      purpose: '登记读者交回的图书。',
      usage: '读者到服务台归还已借图书时办理登记。',
      entry: '从服务台首页打开还书登记。',
      visible_elements: ['借阅编号输入框', '确认归还按钮', '借阅状态'],
      operation_steps: ['扫描借阅编号。', '核对借阅记录后点击确认归还。'],
      validation_rules: [],
      feedback: ['登记完成后，借阅状态显示为已归还。'],
      screenshot: '插入归还登记完成后的状态截图。',
    }],
    system_requirements: [{ item: '客户端', minimum: '服务台登记终端', recommended: '带扫码器的登记终端' }],
    faq: [{ question: '如何确认登记成功？', answer: '查看借阅状态是否显示已归还。' }],
    glossary: [{ term: '借阅编号', definition: '定位一次借阅记录所用的编号。' }],
  };
}

async function localProvider(t, apiKey) {
  const requests = [];
  let reply = () => 'OK';
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, body: Buffer.concat(chunks).toString('utf8') });
    const payload = req.method === 'GET' ? { data: [{ id: 'local-reader' }] } :
      { choices: [{ message: { role: 'assistant', content: reply(req.headers.authorization) }, finish_reason: 'stop' }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const userData = await mkdtemp(path.join(tmpdir(), 'softreg-models-business-'));
  t.after(() => rm(userData, { recursive: true, force: true }));
  const evidence = [{ ...selected }, { ...unselected }];
  const invoke = createModelService({
    userData,
    safeStorage: {
      isEncryptionAvailable: () => Boolean(apiKey),
      encryptString: () => Buffer.from('test-encrypted-value'),
      decryptString: () => apiKey,
    },
    getEvidence: async () => evidence,
  });
  await invoke('model.save', {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    name: '本机测试服务',
    model: 'local-reader',
    apiKey,
  });
  const [{ id }] = await invoke('model.list');
  await invoke('model.test', { id });
  await invoke('model.default', { id });
  async function review(paths = [selected.path]) {
    const current = (await invoke('model.list')).find(item => item.isDefault);
    return {
      paths,
      providerId: current.id,
      providerRevision: current.revision,
      evidenceHashes: Object.fromEntries(paths.map(file => {
        const text = evidence.find(item => item.path === file)?.text ?? '';
        return [file, createHash('sha256').update(text, 'utf8').digest('hex')];
      })),
    };
  }
  return {
    requests,
    evidence,
    invoke,
    review,
    async analyze(draft, consent) {
      reply = authorization => JSON.stringify(typeof draft === 'function' ? draft(authorization) : draft);
      return invoke('model.analyze', consent ?? await review());
    },
  };
}

test('business analysis sends checked evidence and returns a reviewable upstream draft', async t => {
  const provider = await localProvider(t);
  const draft = businessDraft();
  draft.confirmation_required = false;
  draft.user_confirmed = true;
  draft.source_documents = [{ path: unselected.path, size: 123 }];
  const result = await provider.analyze(draft);
  const requestBody = provider.requests.at(-1).body;
  assert.ok(requestBody.includes(selected.path));
  assert.ok(requestBody.includes(selected.text));
  assert.ok(!requestBody.includes(unselected.path));
  assert.ok(!requestBody.includes(unselected.text));
  assert.equal(result.main_functions, draft.main_functions);
  assert.equal(result.business_feature_details[feature], draft.business_feature_details[feature]);
  assert.deepEqual(result.manual_modules[0].evidence, [selected.path]);
  assert.deepEqual(result.source_documents.map(doc => doc.path), [selected.path]);
  assert.equal(result.model_authored, true);
  assert.equal(result.confirmation_required, true);
  assert.equal(result.user_confirmed, false);
  assert.equal(result.confirmation_stage, 'business');
});

test('invalid evidence selections fail before a request is sent', async t => {
  const provider = await localProvider(t);
  for (const paths of [[], ['missing.md'], [selected.path, 'missing.md']]) {
    const count = provider.requests.length;
    await assert.rejects(provider.analyze(businessDraft(), await provider.review(paths)));
    assert.equal(provider.requests.length, count);
  }
});

test('code recommendations preserve approved source paths and their stated reasons', async t => {
  const provider = await localProvider(t);
  const source = {
    path: 'src/returnLoan.ts',
    text: "export function returnLoan(id: string) { return { id, status: '已归还' }; }",
  };
  provider.evidence.push(source);
  const consent = await provider.review([selected.path, source.path]);
  const draft = businessDraft();
  const reason = '实现按借阅编号更新归还状态的操作。';
  draft.code_recommendations = [{ path: source.path, reason, selected: true, user_confirmed: true }];
  const result = await provider.analyze(draft, consent);
  assert.deepEqual(result.code_recommendations, [{ path: source.path, reason }]);
  const { body } = provider.requests.at(-1);
  assert.ok(body.includes(source.text));
  const system = JSON.parse(body).messages.find(message => message.role === 'system');
  assert.match(system.content, /code_recommendations/);
  assert.match(system.content, /path/);
  assert.match(system.content, /reason/);
});

test('old drafts and explicit empty recommendations yield an empty list with only document evidence', async t => {
  const provider = await localProvider(t);
  const draft = businessDraft();
  const old = await provider.analyze(draft);
  assert.deepEqual(old.code_recommendations, []);
  draft.code_recommendations = [];
  const empty = await provider.analyze(draft);
  assert.deepEqual(empty.code_recommendations, []);
});

test('code recommendations reject unapproved paths and malformed suggestions', async t => {
  const provider = await localProvider(t);
  const source = { path: 'src/returns.ts', text: "export const returnedStatus = '已归还';" };
  provider.evidence.push(source);
  const entry = { path: source.path, reason: '包含还书登记所用的状态。' };
  const withSource = [selected.path, source.path];
  const cases = [
    ['existing source outside a document-only selection', [selected.path], [entry]],
    ['invented source outside a document-only selection', [selected.path], [{ ...entry, path: 'src/invented.ts' }]],
    ['differently spelled approved path', withSource, [{ ...entry, path: 'src/./returns.ts' }]],
    ['empty reason', withSource, [{ ...entry, reason: '' }]],
    ['whitespace-only reason', withSource, [{ ...entry, reason: ' \t ' }]],
    ['missing reason', withSource, [{ path: source.path }]],
    ['non-string reason', withSource, [{ ...entry, reason: 7 }]],
    ['explicit null list', withSource, null],
    ['object instead of a list', withSource, entry],
    ['string instead of an entry', withSource, [source.path]],
    ['missing path', withSource, [{ reason: entry.reason }]],
  ];
  for (const [label, paths, recommendations] of cases) {
    await t.test(label, async () => {
      const draft = businessDraft();
      draft.code_recommendations = recommendations;
      const consent = await provider.review(paths);
      await assert.rejects(provider.analyze(draft, consent));
    });
  }
});

test('analysis requires the complete endpoint identity and hashes from evidence review', async t => {
  const provider = await localProvider(t);
  const incomplete = [
    ['missing provider id', consent => { delete consent.providerId; }],
    ['missing provider revision', consent => { delete consent.providerRevision; }],
    ['missing evidence hashes', consent => { delete consent.evidenceHashes; }],
    ['missing selected path hash', consent => { delete consent.evidenceHashes[selected.path]; }],
  ];
  for (const [label, remove] of incomplete) {
    await t.test(label, async () => {
      const consent = await provider.review();
      remove(consent);
      const count = provider.requests.length;
      await assert.rejects(provider.analyze(businessDraft(), consent));
      assert.equal(provider.requests.length, count);
    });
  }
});

test('a change to the exact UTF-8 evidence text requires a new review', async t => {
  const provider = await localProvider(t);
  const consent = await provider.review();
  provider.evidence[0].text += ' \r\n';
  const count = provider.requests.length;
  await assert.rejects(provider.analyze(businessDraft(), consent));
  assert.equal(provider.requests.length, count);
  const result = await provider.analyze(businessDraft(), await provider.review());
  assert.deepEqual(result.manual_modules[0].evidence, [selected.path]);
});

test('changing the default provider invalidates consent even when both endpoints were tested', async t => {
  const provider = await localProvider(t);
  const consent = await provider.review();
  const [original] = await provider.invoke('model.list');
  await provider.invoke('model.save', { name: '第二个本机提供方', model: original.model, baseUrl: original.baseUrl });
  const replacement = (await provider.invoke('model.list')).find(item => item.id !== original.id);
  await provider.invoke('model.test', { id: replacement.id });
  await provider.invoke('model.default', { id: replacement.id });
  const count = provider.requests.length;
  await assert.rejects(provider.analyze(businessDraft(), consent));
  assert.equal(provider.requests.length, count);
});

test('a previously reviewed provider revision remains stale after editing and retesting', async t => {
  const provider = await localProvider(t);
  const consent = await provider.review();
  const [original] = await provider.invoke('model.list');
  await provider.invoke('model.save', {
    id: original.id, name: original.name, baseUrl: original.baseUrl, model: 'updated-reader',
  });
  await provider.invoke('model.test', { id: original.id });
  const current = await provider.review();
  assert.equal(current.providerId, consent.providerId);
  assert.notEqual(current.providerRevision, consent.providerRevision);
  const count = provider.requests.length;
  await assert.rejects(provider.analyze(businessDraft(), consent));
  assert.equal(provider.requests.length, count);
  await provider.analyze(businessDraft(), current);
});

test('a credential reflected inside valid business JSON never returns through IPC', async t => {
  const apiKey = 'fake-key-588c5edb';
  const provider = await localProvider(t, apiKey);
  let receivedExpectedHeader = false;
  await assert.rejects(provider.analyze(authorization => {
    receivedExpectedHeader = authorization === 'Bearer ' + apiKey;
    const draft = businessDraft();
    draft.core_value += ' ' + authorization;
    return draft;
  }), error => {
    assert.match(error.message, /[\u4e00-\u9fff]/);
    assert.ok(!error.message.includes(apiKey));
    return true;
  });
  assert.ok(receivedExpectedHeader);
});

test('analysis rejects responses that cannot support the upstream application or manual', async t => {
  const provider = await localProvider(t);
  const invalid = [
    ['industry length', draft => { draft.industry = '业'.repeat(51); }],
    ['purpose length', draft => { draft.application_purpose = '目'.repeat(51); }],
    ['technical description length', draft => { draft.technical_characteristics = '技'.repeat(101); }],
    ['main functions minimum excluding space', draft => { draft.main_functions = '功 '.repeat(499); }],
    ['main functions maximum', draft => { draft.main_functions = '功'.repeat(1301); }],
    ['missing feature detail', draft => { draft.business_feature_details = {}; }],
    ['missing target users', draft => { draft.target_users = []; }],
    ['missing workflow', draft => { draft.operation_flow = []; }],
    ['missing modules', draft => { draft.manual_modules = []; }],
    ['missing module usage', draft => { delete draft.manual_modules[0].usage; }],
    ['missing steps', draft => { draft.manual_modules[0].operation_steps = []; }],
    ['missing feedback', draft => { draft.manual_modules[0].feedback = []; }],
    ['missing citations', draft => { draft.manual_modules[0].evidence = []; }],
    ['unchecked citation', draft => { draft.manual_modules[0].evidence.push(unselected.path); }],
    ['missing system requirements', draft => { draft.system_requirements = []; }],
    ['missing FAQ answer', draft => { delete draft.faq[0].answer; }],
    ['missing glossary definition', draft => { delete draft.glossary[0].definition; }],
  ];
  for (const [label, corrupt] of invalid) {
    await t.test(label, async () => {
      const draft = businessDraft();
      corrupt(draft);
      await assert.rejects(provider.analyze(draft), error => {
        assert.match(error.message, /[\u4e00-\u9fff]/);
        assert.ok(!error.message.includes(draft.main_functions));
        return true;
      });
    });
  }
});

test('business draft passes the pinned generator and manual module parser', async t => {
  const python = [process.env.PYTHON, 'python', 'python3'].filter(Boolean).find(command =>
    spawnSync(command, ['-B', '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'], { timeout: 5000 }).status === 0);
  if (!python) return t.skip('Python 3.10+ is required to run the pinned upstream check');
  const provider = await localProvider(t);
  const draft = businessDraft();
  // Python counts Unicode code points, including non-BMP CJK characters, once each.
  draft.main_functions = '𠮷'.repeat(650) + ' \n' + '功'.repeat(650);
  const result = await provider.analyze(draft);
  const validation = spawnSync(python, ['-B', '-X', 'utf8', '-c', [
    'import json, sys',
    'from generate_business_context import normalize_model_context',
    'from generate_manual_draft import normalize_manual_modules, normalize_system_requirements, normalize_faq, normalize_glossary',
    'draft = json.load(sys.stdin)',
    "evidence = {'software_name': '图书流通登记系统', 'documents': draft['source_documents']}",
    "context = normalize_model_context(draft, evidence, '')",
    'modules = normalize_manual_modules(context, [])',
    'assert modules and normalize_system_requirements(context)',
    "assert normalize_faq(context, '图书流通登记系统')",
    "assert normalize_glossary(context, modules, '图书流通登记系统')",
  ].join('\n')], {
    cwd: path.join(__dirname, '../.agents/skills/software-copyright-materials/scripts'),
    input: JSON.stringify(result),
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(validation.status, 0, validation.error?.message || validation.stderr);
});
