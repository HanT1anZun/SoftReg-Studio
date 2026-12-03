'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, dialog, ipcMain, safeStorage } = require('electron');
const { createModelService } = require('./models.cjs');
const { createEngineRunner, createProjectService, projectActions, materialActions, modelActions } = require('./project-service.cjs');

const qa = process.argv.includes('--softreg-qa');
const smoke = process.argv.includes('--softreg-smoke-test');
if (qa) {
  const profile = process.env.SOFTREG_QA_PROFILE;
  const project = process.env.SOFTREG_QA_PROJECT;
  if (!path.isAbsolute(profile || '') || !path.isAbsolute(project || '')) {
    throw new Error('桌面测试需要指定绝对路径 SOFTREG_QA_PROFILE 和 SOFTREG_QA_PROJECT。');
  }
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
} else if (smoke) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'softreg-smoke-')));
}

let window;
let rendererUrl;
const callContext = new AsyncLocalStorage();

function trustedPage(url) {
  // Only a fragment may change while navigating within the local renderer.
  return typeof url === 'string' && url.split('#')[0] === rendererUrl;
}

function trustedSender(event) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  const frame = event.senderFrame;
  const main = window.webContents.mainFrame;
  return frame && frame.processId === main.processId && frame.routingId === main.routingId && trustedPage(frame.url);
}

async function chooseProject(defaultPath) {
  if (qa) return process.env.SOFTREG_QA_PROJECT;
  const result = await dialog.showOpenDialog(window, {
    title: '选择软件项目目录', properties: ['openDirectory'], defaultPath
  });
  return result.canceled ? null : result.filePaths[0];
}

async function chooseImages() {
  const result = await dialog.showOpenDialog(window, {
    title: '选择操作手册截图', properties: ['openFile', 'multiSelections'],
    filters: [{ name: '截图文件', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
  });
  return result.canceled ? [] : result.filePaths;
}

function registerBridge() {
  const userData = app.getPath('userData');
  const runEngine = createEngineRunner({
    packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath(),
    pythonPath: process.env.SOFTREG_PYTHON
  });
  const projects = createProjectService({ userData, runEngine, chooseProject, chooseImages });
  const models = createModelService({
    userData, safeStorage, getEvidence: () => projects.evidence(callContext.getStore())
  });
  ipcMain.handle('studio:invoke', async (event, action, payload) => {
    if (!trustedSender(event)) throw new Error('操作来源无效。');
    if (payload === undefined || payload === null) payload = {};
    if (typeof payload !== 'object' || Array.isArray(payload)) throw new Error('操作参数无效。');
    if (projectActions.has(action) || materialActions.has(action)) return projects.invoke(action, payload);
    if (!modelActions.has(action)) throw new Error('不支持此操作。');
    if (action !== 'model.analyze') return models(action, payload);
    const expected = projects.snapshot();
    return callContext.run(expected, async () => {
      const result = await models(action, payload);
      projects.requireCurrent(expected);
      return result;
    });
  });
}

async function openWindow() {
  const renderer = path.join(app.getAppPath(), 'dist', 'index.html');
  rendererUrl = pathToFileURL(renderer).href;
  window = new BrowserWindow({
    width: 1380, height: 920, minWidth: 360, minHeight: 480, show: false,
    title: 'SoftReg Studio', backgroundColor: '#f7f7f4', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true,
      sandbox: true, webSecurity: true, webviewTag: false
    }
  });
  window.removeMenu();
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => { if (!trustedPage(event.url)) event.preventDefault(); });
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  contents.session.setPermissionCheckHandler(() => false);
  window.on('closed', () => { window = null; });
  if (!smoke) window.once('ready-to-show', () => window?.show());
  await window.loadFile(renderer);
  if (smoke) {
    const hasBridge = await contents.executeJavaScript(`(async () => {
      const until = Date.now() + 5000;
      while (!document.querySelector('#root')?.innerText.trim() && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return !!document.querySelector('#root')?.innerText.trim() &&
        typeof window.studio?.invoke === 'function' && typeof require === 'undefined';
    })()`);
    if (!hasBridge) throw new Error('工作台或桌面桥接未成功加载。');
    await contents.executeJavaScript("window.studio.invoke('project.recent')");
    if (qa) await contents.executeJavaScript("window.studio.invoke('project.open')");
    console.log('SoftReg Studio desktop smoke passed.');
    app.exit(0);
  }
}

if (!app.requestSingleInstanceLock()) {
  if (smoke) { console.error('桌面测试配置正在使用。'); app.exit(1); }
  else app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    registerBridge();
    await openWindow();
  }).catch(error => {
    const message = error instanceof Error ? error.message : '无法加载工作台。';
    if (smoke) console.error(message);
    else dialog.showErrorBox('SoftReg Studio 启动失败', message);
    app.exit(1);
  });
}
