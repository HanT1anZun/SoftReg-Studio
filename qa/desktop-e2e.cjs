'use strict';

// node qa/desktop-e2e.cjs [--exe "C:\\path\\to\\SoftReg Studio.exe" [--candidate]]
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
if (args.length && (args[0] !== '--exe' || !args[1] ||
    !(args.length === 2 || (args.length === 3 && args[2] === '--candidate')))) {
  throw new Error('请使用 --exe 指定已打包应用，可附加 --candidate 单独保存候选包验收。');
}
const executablePath = args.length ? path.resolve(args[1]) : require('electron');
const mode = args.length ? 'packaged' : 'dev';
const screenshots = path.join(__dirname, '.local', 'ui', args[2] === '--candidate' ? 'candidate' : mode);
const productName = '工序排程登记工作台';
const providerName = '联调服务';
const widths = [375, 1024, 1440];
const views = ['基础信息', '操作手册', '源代码材料', '登记申请表', '材料预检'];

async function click(page, name) { await page.getByRole('button', { name, exact: true }).click(); }
async function heading(page, name) { await page.getByRole('heading', { level: 1, name, exact: true }).waitFor(); }
async function snapshot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(screenshots, name + '.png'), animations: 'disabled' });
}

async function resize(app, page, width) {
  const height = width === 375 ? 812 : 900;
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
  }, { width, height });
  // CDP keeps CSS pixels deterministic on Windows hosts with different DPI/monitor sizes.
  await page.setViewportSize({ width, height });
  await page.waitForFunction(w => innerWidth === w, width);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, '页面在 ' + width + ' px 产生 ' + overflow + ' px 横向溢出');
}

async function gotoView(page, name) {
  const drawer = page.getByRole('button', { name: '打开材料导航' });
  if (await drawer.isVisible()) await drawer.click();
  await page.getByRole('navigation', { name: '申报材料' }).getByRole('button', { name, exact: true }).click();
  await heading(page, name);
}

async function auditTree(folder, key) {
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const name = path.join(folder, entry.name);
    if (entry.isDirectory()) await auditTree(name, key);
    else if (entry.isFile()) {
      const data = await fs.readFile(name);
      assert.ok(!data.includes(Buffer.from(key)) && !data.includes(Buffer.from(key, 'utf16le')),
        '测试密钥曾以明文落盘：' + path.relative(folder, name));
    }
  }
}

async function run() {
  const session = await fs.mkdtemp(path.join(os.tmpdir(), 'softreg-ui-'));
  const profile = path.join(session, '独立配置');
  const project = path.join(session, '排程工具');
  const key = 'sr-test-' + randomUUID();
  const calls = [];
  const errors = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    calls.push({ address: request.url, model: body.model, authorized: request.headers.authorization === 'Bearer ' + key });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }));
  });
  let app;
  let page;
  async function launch() {
    const env = { ...process.env, SOFTREG_QA_PROFILE: profile, SOFTREG_QA_PROJECT: project };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath, cwd: root, env,
      args: mode === 'dev' ? [root, '--softreg-qa'] : ['--softreg-qa'], timeout: 60000 });
    page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    await heading(page, '软件著作权工作台');
  }
  async function providerList() {
    const data = await page.evaluate(() => window.studio.invoke('model.list'));
    assert.ok(!JSON.stringify(data).includes(key));
    for (const item of data) assert.ok(!('apiKey' in item) && !('encryptedKey' in item));
    return data;
  }
  try {
    await Promise.all([fs.mkdir(project), fs.mkdir(screenshots, { recursive: true })]);
    await fs.writeFile(path.join(project, 'README.md'), '# 排程工具\n用户可按工单号查询生产排程，核对工序和预计交付日期。');
    await fs.writeFile(path.join(project, 'planner.py'), 'def active_orders(orders):\n    return [order for order in orders if order.get("active")]\n');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
    await launch();
    if (await page.getByRole('button', { name: '切换到浅色模式' }).isVisible()) await click(page, '切换到浅色模式');
    for (const width of widths) {
      await resize(app, page, width);
      await snapshot(page, 'welcome-' + width);
    }
    await click(page, '打开项目');
    await heading(page, '基础信息');
    await page.getByLabel('软件全称', { exact: true }).fill(productName);
    await click(page, '保存基础信息');
    await page.getByText('当前修改已保存。', { exact: true }).waitFor();
    await click(page, '重新读取材料');
    await page.getByText('已从项目目录重新读取材料。', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('软件全称', { exact: true }).inputValue(), productName);
    if (await page.getByRole('button', { name: '关闭提示' }).isVisible()) await click(page, '关闭提示');
    for (const width of widths) {
      await resize(app, page, width);
      await snapshot(page, 'basics-' + width);
      const preview = page.getByRole('button', { name: '纸张预览', exact: true });
      if (await preview.isVisible()) {
        await preview.click();
        await snapshot(page, 'preview-' + width);
        await click(page, '编辑区');
      }
      await gotoView(page, '操作手册');
      await gotoView(page, '基础信息');
    }
    await click(page, '切换到暗色模式');
    await snapshot(page, 'workspace-dark');
    await click(page, '切换到浅色模式');
    for (const [index, name] of views.entries()) {
      await gotoView(page, name);
      if (name === '操作手册') {
        await page.getByLabel('操作手册正文').fill('# 工序查询操作手册\n\n一、查询工序\n\n输入工单号后查看工序清单。');
        await click(page, '保存手册');
        await page.getByText('当前修改已保存。', { exact: true }).waitFor();
      } else if (name === '源代码材料') {
        const density = page.getByRole('combobox', { name: '每页选材行数' });
        assert.equal(await density.inputValue(), '56');
        await density.selectOption('60');
        await page.keyboard.press('Control+s');
        await page.getByText('当前修改已保存。', { exact: true }).waitFor();
        await click(page, '重新读取材料');
        await page.getByText('已从项目目录重新读取材料。', { exact: true }).waitFor();
        assert.equal(await density.inputValue(), '60');
        await page.getByRole('searchbox', { name: '筛选源文件' }).fill('planner');
        await page.getByText('planner.py', { exact: true }).first().waitFor();
      } else if (name === '登记申请表') {
        await click(page, '核对'); await click(page, '填写');
        assert.equal(await page.getByLabel('软件全称', { exact: true }).inputValue(), productName);
      } else if (name === '材料预检') {
        await click(page, '运行预检');
        await page.getByText('预检已完成。', { exact: true }).waitFor();
        assert.ok((await page.locator('.sr-checks li').count()) > 0);
      }
      await snapshot(page, 'view-' + (index + 1));
    }
    await click(page, '导出材料包');
    const exportBox = page.getByRole('dialog', { name: '确认导出材料包' });
    await exportBox.locator('.sr-issues li').first().waitFor();
    assert.equal(await exportBox.getByRole('button', { name: '确认导出' }).isDisabled(), true);
    await snapshot(page, 'export-blocked');
    await click(page, '关闭对话框');
    await click(page, '模型设置');
    await heading(page, '模型提供方');
    await click(page, '添加预置提供方');
    await heading(page, '选择预置提供方');
    await click(page, '提供方列表');
    await click(page, '添加自定义提供方');
    await page.getByLabel('提供方名称').fill(providerName);
    await page.getByLabel('服务地址').fill(baseUrl);
    await page.getByLabel('模型标识').fill('planner-v1');
    await page.getByLabel('API 密钥').fill(key);
    await click(page, '确认地址并保存');
    await page.getByText('待测试', { exact: true }).waitFor();
    await click(page, '测试连接');
    await page.getByText('连接正常', { exact: true }).waitFor();
    assert.deepEqual(calls, [{ address: '/v1/chat/completions', model: 'planner-v1', authorized: true }]);
    await snapshot(page, 'providers-connected');
    const initial = (await providerList())[0];
    await click(page, '编辑 ' + providerName);
    await page.getByLabel('模型标识').fill('planner-v2');
    assert.equal(await page.getByLabel('API 密钥').inputValue(), '');
    await click(page, '确认地址并保存');
    await page.getByText('待测试', { exact: true }).waitFor();
    assert.notEqual((await providerList())[0].revision, initial.revision);
    await app.close(); app = null;
    await launch();
    await page.getByRole('button', { name: /排程工具/ }).click();
    await heading(page, '基础信息');
    assert.equal(await page.getByLabel('软件全称', { exact: true }).inputValue(), productName);
    await gotoView(page, '源代码材料');
    assert.equal(await page.getByRole('combobox', { name: '每页选材行数' }).inputValue(), '60');
    await gotoView(page, '操作手册');
    assert.ok((await page.getByLabel('操作手册正文').inputValue()).includes('工单号'));
    await click(page, '模型设置');
    await page.getByText('待测试', { exact: true }).waitFor();
    assert.equal((await providerList())[0].model, 'planner-v2');
    await click(page, '测试连接');
    await page.getByText('连接正常', { exact: true }).waitFor();
    assert.deepEqual(calls.at(-1), { address: '/v1/chat/completions', model: 'planner-v2', authorized: true });
    await resize(app, page, 375);
    await snapshot(page, 'providers-375');
    await click(page, '返回工作台');
    await heading(page, '操作手册');
    assert.deepEqual(errors, []);
    await app.close(); app = null;
    await auditTree(profile, key);
    await auditTree(project, key);
    console.log('桌面验收通过 (' + mode + ')。截图目录 ' + screenshots);
  } catch (error) {
    if (page && !page.isClosed()) {
      await snapshot(page, 'last-failure').catch(() => {});
      const alert = await page.getByRole('alert').allTextContents().catch(() => []);
      if (alert.length) console.error('窗口提示：' + alert.join(' ').replaceAll(key, '[已隐藏]'));
    }
    throw error;
  } finally {
    if (app) await app.close().catch(() => {});
    if (server.listening) {
      const stopped = once(server, 'close');
      server.close(); server.closeAllConnections();
      await stopped;
    }
    if (path.dirname(session) === os.tmpdir() && path.basename(session).startsWith('softreg-ui-')) {
      await fs.rm(session, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
