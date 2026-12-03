'use strict';

// Prepare the pinned Flaskr fixture with qa/prepare_fixtures.py before running:
// node qa/model-evidence-e2e.cjs --exe "path/to/SoftReg Studio.exe"
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--exe') throw new Error('请用 --exe 指定需要验收的打包程序。');
const executablePath = path.resolve(args[1]);
const fixture = path.join(__dirname, '.local', 'projects', 'short-flaskr');
const modelPath = path.join(__dirname, 'fixtures', 'short-flaskr', 'model.json');
const readJson = async filename => JSON.parse((await fs.readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
const suggestions = [
  { path: 'flaskr/auth.py', reason: '注册与登录路由校验用户名和密码、建立会话，并在访问受限页面前核对作者身份。' },
  { path: 'flaskr/blog.py', reason: '文章创建、编辑和删除在此校验作者权限并更新 SQLite 数据，体现博客核心流程。' }
];
const manualFile = 'flaskr/db.py';
const modelName = 'flaskr-qa';
const providerName = '本机证据验收服务';

async function run() {
  await fs.access(executablePath);
  await fs.access(path.join(fixture, 'flaskr', 'blog.py')).catch(() => {
    throw new Error('缺少 Flaskr 源码。请先运行 python qa/prepare_fixtures.py 准备固定版本的真实项目。');
  });
  const model = await readJson(modelPath);
  model.code_recommendations = suggestions;
  const evidencePaths = [...new Set([...model.manual_modules.flatMap(module => module.evidence), ...suggestions.map(r => r.path)])];
  assert.ok(!evidencePaths.includes(manualFile), '用未发送的源码验证人工选择');
  const session = await fs.mkdtemp(path.join(os.tmpdir(), 'softreg-evidence-'));
  const project = path.join(session, '博客验收项目');
  const profile = path.join(session, 'profile');
  const selectedPreview = new Map();
  const requests = [];
  const errors = [];
  let app;
  let page;
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/v1/chat/completions');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.equal(body.model, modelName);
      let reply = 'OK';
      if (body.messages[0].role === 'system') {
        assert.match(body.messages[0].content, /code_recommendations/);
        const sent = JSON.parse(body.messages.at(-1).content).evidence;
        assert.deepEqual(sent.map(item => item.path).sort(), [...evidencePaths].sort());
        for (const item of sent) {
          assert.equal(item.text, selectedPreview.get(item.path), '发出的证据与用户预览必须逐字一致');
        }
        requests.push('analyze');
        reply = JSON.stringify(model);
      } else {
        assert.equal(body.messages.length, 1);
        assert.equal(body.messages[0].content, 'Reply only with OK.');
        requests.push('test');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply } }] }));
    } catch (error) {
      errors.push(error.message);
      res.writeHead(422).end();
    }
  });

  try {
    await fs.cp(fixture, project, { recursive: true, filter: name =>
      !['软件著作权申请资料', '__pycache__', '.git'].includes(path.basename(name)) });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
    const env = { ...process.env, SOFTREG_QA_PROFILE: profile, SOFTREG_QA_PROJECT: project };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath, cwd: root, args: ['--softreg-qa'], env, timeout: 60000 });
    page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const notify = text => page.getByText(text, { exact: true }).waitFor();
    const view = () => page.evaluate(() => window.studio.invoke('material.load'));
    await button('打开项目').click();
    await page.getByRole('heading', { name: '基础信息', exact: true }).waitFor();
    await button('模型设置').click();
    await button('添加自定义提供方').click();
    await page.getByLabel('提供方名称').fill(providerName);
    await page.getByLabel('服务地址').fill(baseUrl);
    await page.getByLabel('模型标识').fill(modelName);
    await button('确认地址并保存').click();
    await button('测试连接').click();
    await notify('连接正常');
    await button('返回工作台').click();
    await button('选择证据并分析').click();
    const picker = page.getByRole('dialog', { name: '选择模型分析证据' });
    for (const value of [providerName, baseUrl, modelName]) await picker.getByText(value, { exact: true }).waitFor();
    const send = picker.getByRole('button', { name: '发送所选证据并分析' });
    assert.equal(await send.isDisabled(), true);
    for (const name of evidencePaths) {
      const checkbox = picker.getByRole('checkbox', { name: '选择证据 ' + name, exact: true });
      const row = picker.locator('.sr-evidence').filter({ has: page.getByRole('checkbox', { name: '选择证据 ' + name, exact: true }) });
      await row.locator('summary').click();
      const snippet = await row.locator('pre').textContent();
      assert.ok(snippet.trim());
      selectedPreview.set(name, snippet);
      await checkbox.check();
    }
    assert.equal(await picker.getByRole('checkbox', { name: '选择证据 ' + manualFile, exact: true }).isChecked(), false);
    assert.deepEqual(requests, ['test'], '选材预览不应启动业务分析');
    await picker.getByText('已选 ' + evidencePaths.length + ' 个文件', { exact: true }).waitFor();
    await send.click();
    await notify('分析结果已保存，请核对业务理解后确认。');
    assert.deepEqual(requests, ['test', 'analyze']);
    const saved = await view();
    assert.deepEqual(saved.business.code_recommendations, suggestions);
    assert.equal(saved.business.product_positioning, model.product_positioning);
    assert.equal(saved.confirmations.business, false);
    await button('确认业务理解').click();
    await notify('已确认业务理解。');
    assert.equal((await view()).confirmations.business, true);
    await page.getByRole('navigation', { name: '申报材料' }).getByRole('button', { name: '源代码材料', exact: true }).click();
    const recommendations = page.getByRole('region', { name: '模型选材建议' });
    const candidate = name => page.getByRole('checkbox', { name, exact: true });
    for (const suggestion of suggestions) {
      const row = recommendations.getByRole('listitem').filter({ hasText: suggestion.path });
      await row.getByText(suggestion.reason, { exact: true }).waitFor();
      // A short program selects the whole source set by default. Force a new human choice.
      await candidate(suggestion.path).uncheck();
      await row.getByRole('button', { name: '采用建议' }).click();
      assert.equal(await candidate(suggestion.path).isChecked(), true);
    }
    await candidate(manualFile).uncheck();
    await candidate(manualFile).check();
    await button('确认代码选材').click();
    await notify('已确认源代码选材。');
    const confirmed = await view();
    assert.equal(confirmed.confirmations['code-selection'], true);
    const draft = path.join(project, '软件著作权申请资料', '草稿');
    const business = await readJson(path.join(draft, '业务理解.json'));
    assert.deepEqual(business.code_recommendations, suggestions);
    const selection = await readJson(path.join(draft, '代码文件选择.json'));
    const extraction = await readJson(path.join(draft, '代码提取清单.json'));
    assert.equal(selection.user_confirmed, true);
    assert.equal(extraction.mode, 'all_under_60_pages');
    for (const list of [selection.files, extraction.files]) {
      for (const suggestion of suggestions) {
        const entry = list.find(row => row.path === suggestion.path);
        assert.equal(entry.model_reason, suggestion.reason);
        assert.equal(entry.selection_origin, 'model');
      }
      const manual = list.find(row => row.path === manualFile);
      assert.equal(manual.model_reason, '');
      assert.equal(manual.selection_origin, 'user');
    }
    for (const filename of ['代码文件候选清单.md', '代码提取清单.md']) {
      const markdown = await fs.readFile(path.join(draft, filename), 'utf8');
      for (const suggestion of suggestions) assert.ok(markdown.includes(suggestion.reason));
    }
    assert.deepEqual(errors, []);
    console.log('通过：打包程序展示并发送了 ' + evidencePaths.length + ' 个逐字匹配的证据片段；' +
      '用户确认业务和选材后，两条逐文件模型理由与人工选材来源均写入 MD/JSON 清单。');
  } catch (error) {
    if (errors.length) console.error(errors.join('\n'));
    if (page && !page.isClosed()) {
      const alerts = await page.getByRole('alert').allTextContents().catch(() => []);
      if (alerts.length) console.error(alerts.join('\n'));
    }
    throw error;
  } finally {
    if (app) await app.close().catch(() => {});
    if (server.listening) {
      const stopped = once(server, 'close');
      server.close(); server.closeAllConnections(); await stopped;
    }
    if (path.dirname(session) === os.tmpdir() && path.basename(session).startsWith('softreg-evidence-')) {
      await fs.rm(session, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
