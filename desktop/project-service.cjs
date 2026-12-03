'use strict';

const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const projectActions = new Set(['project.open', 'project.resume', 'project.recent']);
const materialActions = new Set([
  'material.load', 'material.update', 'material.confirm', 'material.evidence',
  'material.screenshots', 'material.preflight', 'material.export'
]);
const modelActions = new Set([
  'model.list', 'model.save', 'model.test', 'model.default', 'model.delete', 'model.analyze'
]);
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const confirmationStages = new Set(['business', 'application-fields', 'code-selection', 'screenshot-method', 'markdown']);

function pathKey(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function checkObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('操作参数应为对象。');
  }
}

function checkKeys(payload, allowed) {
  checkObject(payload);
  if (Object.keys(payload).some(key => !allowed.includes(key))) throw new Error('操作包含不支持的参数。');
}

function checkProjectFile(file) {
  if (typeof file !== 'string' || !file || /[\x00-\x1f:]/.test(file) ||
      path.win32.isAbsolute(file) || file.split(/[\\/]/).some(part => part === '..')) {
    throw new Error('请选择项目内的有效文件。');
  }
}

function checkMaterialPayload(action, payload) {
  if (action === 'material.update') {
    checkKeys(payload, ['fields', 'manual', 'selectedFiles', 'business', 'screenshotMethod', 'codeLinesPerPage']);
    if ('codeLinesPerPage' in payload && (!Number.isInteger(payload.codeLinesPerPage) ||
        payload.codeLinesPerPage < 50 || payload.codeLinesPerPage > 65)) {
      throw new Error('代码材料每页行数须为 50 至 65 之间的整数。');
    }
    if ('fields' in payload) {
      checkObject(payload.fields);
      if (Object.values(payload.fields).some(value => typeof value !== 'string')) throw new Error('申请字段须为文本。');
    }
    if ('manual' in payload && typeof payload.manual !== 'string') throw new Error('操作手册须为文本。');
    if ('selectedFiles' in payload) {
      if (!Array.isArray(payload.selectedFiles)) throw new Error('请选择项目源码文件。');
      payload.selectedFiles.forEach(checkProjectFile);
    }
    if ('business' in payload && payload.business !== null) checkObject(payload.business);
    if ('screenshotMethod' in payload && !['skip', 'user-supplied', 'playwright-cli'].includes(payload.screenshotMethod)) {
      throw new Error('截图方式无效。');
    }
  } else if (action === 'material.confirm') {
    checkKeys(payload, ['stage']);
    if (!confirmationStages.has(payload.stage)) throw new Error('确认阶段无效。');
  } else if (action === 'material.screenshots') {
    checkKeys(payload, ['method', 'url', 'order', 'selected', 'remove']);
    if (!['skip', 'user-supplied', 'playwright-cli'].includes(payload.method)) throw new Error('截图方式无效。');
    for (const key of ['order', 'selected', 'remove']) {
      if (key in payload && (!Array.isArray(payload[key]) || payload[key].length > 100 ||
          payload[key].some(id => typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)))) {
        throw new Error('请选择当前项目截图库中的有效图片。');
      }
    }
    if ('url' in payload && payload.method === 'playwright-cli') {
      let url;
      try { url = new URL(payload.url); } catch { throw new Error('请填写有效的 http 或 https 网页地址。'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('截图地址须为不含登录凭据的 http 或 https 网页。');
      }
    } else if ('url' in payload) throw new Error('仅自动截图需要填写网页地址。');
  } else checkKeys(payload, []);
}

function createEngineRunner({ packaged, resourcesPath, appPath, pythonPath }) {
  const python = packaged ? path.join(resourcesPath, 'python', 'python.exe') : (pythonPath || 'python');
  const script = path.join(packaged ? resourcesPath : appPath, 'engine', 'studio.py');
  // Isolated mode excludes the current directory. Only add the bundled engine for its sibling imports.
  const launcher = 'import os,runpy,sys; p=sys.argv[1]; sys.path.insert(0,os.path.dirname(p)); sys.argv=[p]; runpy.run_path(p,run_name="__main__")';
  return (action, project, payload = {}) => new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', '-B', '-X', 'utf8', '-c', launcher, script], {
      cwd: path.dirname(script), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe']
    });
    const chunks = [];
    let outputBytes = 0;
    let failure;
    const stop = message => {
      failure = new Error(message);
      child.kill();
    };
    const timer = setTimeout(() => stop('材料操作超时，请检查项目规模和外部工具后重试。'), 20 * 60 * 1000);
    child.stdout.on('data', chunk => {
      outputBytes += chunk.length;
      if (outputBytes > 128 * 1024 * 1024) {
        if (!failure) stop('材料引擎返回的数据过大，请缩小项目范围。');
      } else if (!failure) chunks.push(chunk);
    });
    // Python diagnostics may include private file contents. Only surface structured engine errors.
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.once('error', () => {
      clearTimeout(timer);
      reject(new Error('材料引擎启动失败，请检查 Python 运行环境和引擎文件。'));
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      let result;
      try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
        return reject(new Error('材料引擎未返回有效结果，请检查安装文件和运行环境。'));
      }
      if (code !== 0 || result?.ok !== true || !Object.hasOwn(result, 'data')) {
        return reject(new Error(typeof result?.error === 'string' ? result.error : '材料操作失败。'));
      }
      resolve(result.data);
    });
    child.stdin.end(JSON.stringify({ action, project, payload }), 'utf8');
  });
}

function createProjectService({ userData, runEngine, chooseProject, chooseImages }) {
  const recentFile = path.join(userData, 'recent-projects.json');
  const queues = new Map();
  let current = null;
  let openSequence = 0;
  let recentWrites = Promise.resolve();

  async function readRecent() {
    let text;
    try { text = await fs.readFile(recentFile, 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new Error('无法读取最近项目记录。');
    }
    try {
      const list = JSON.parse(text);
      if (!Array.isArray(list) || !list.every(item => typeof item === 'string' && path.isAbsolute(item))) throw new Error();
      return list;
    } catch { throw new Error('最近项目记录格式无效。'); }
  }

  function remember(project) {
    const write = recentWrites.then(async () => {
      const list = await readRecent();
      const next = [project, ...list.filter(item => pathKey(item) !== pathKey(project))].slice(0, 20);
      await fs.mkdir(userData, { recursive: true });
      const temp = path.join(userData, 'recent-' + randomUUID() + '.tmp');
      try {
        await fs.writeFile(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
        await fs.rename(temp, recentFile);
      } finally { await fs.rm(temp, { force: true }); }
    });
    recentWrites = write.catch(() => {});
    return write;
  }

  function inProject(project, operation) {
    const key = pathKey(project);
    const result = (queues.get(key) || Promise.resolve()).then(async () => {
      const actual = await fs.realpath(project).catch(() => null);
      if (!actual || pathKey(actual) !== key) throw new Error('项目目录的位置已改变，请重新选择。');
      return operation();
    });
    const tail = result.catch(() => {});
    queues.set(key, tail);
    void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return result;
  }

  async function open(action, payload) {
    const sequence = ++openSequence;
    let candidate;
    if (action === 'project.resume') {
      checkKeys(payload, ['path']);
      if (typeof payload.path !== 'string' || !path.isAbsolute(payload.path)) throw new Error('请选择已登记的最近项目。');
      const list = await readRecent();
      candidate = list.find(item => pathKey(item) === pathKey(payload.path));
      if (!candidate) throw new Error('该目录尚未登记，请使用“打开项目”选择。');
    } else {
      checkKeys(payload, []);
      candidate = await chooseProject(current?.path);
      if (!candidate) return null;
    }
    let directory;
    try {
      directory = await fs.realpath(candidate);
      if (!(await fs.stat(directory)).isDirectory()) throw new Error();
    } catch { throw new Error('项目目录不存在或无法读取，请重新选择。'); }
    if (action === 'project.resume' && pathKey(candidate) !== pathKey(directory)) {
      throw new Error('项目目录的位置已改变，请重新选择。');
    }
    const view = await inProject(directory, () => runEngine('material.load', directory, {}));
    if (sequence !== openSequence) throw new Error('已开始打开另一个项目。');
    await remember(directory);
    if (sequence !== openSequence) throw new Error('已开始打开另一个项目。');
    current = Object.freeze({ path: directory });
    return view;
  }

  function snapshot() {
    if (!current) throw new Error('请先打开项目。');
    return current;
  }

  function requireCurrent(expected) {
    if (!expected || expected !== current) throw new Error('当前项目已经切换，请在新项目中重新操作。');
  }

  async function evidence(expected) {
    requireCurrent(expected);
    const data = await inProject(expected.path, () => {
      requireCurrent(expected);
      return runEngine('material.evidence', expected.path, {});
    });
    requireCurrent(expected);
    return data;
  }

  async function invoke(action, payload = {}) {
    if (action === 'project.recent') {
      checkKeys(payload, []);
      await recentWrites;
      return readRecent();
    }
    if (action === 'project.open' || action === 'project.resume') return open(action, payload);
    if (!materialActions.has(action)) throw new Error('未知材料操作。');
    const expected = snapshot();
    checkMaterialPayload(action, payload);
    return inProject(expected.path, async () => {
      let input = payload;
      if (action === 'material.screenshots' && payload.method === 'user-supplied' && Object.keys(payload).length === 1) {
        requireCurrent(expected);
        const selected = await chooseImages();
        requireCurrent(expected);
        if (!selected?.length) return runEngine('material.load', expected.path, {});
        const paths = [];
        for (const file of selected) {
          const real = await fs.realpath(file);
          if (!imageExtensions.has(path.extname(real).toLowerCase()) || !(await fs.stat(real)).isFile()) {
            throw new Error('请选择 PNG、JPG、JPEG 或 WebP 图片。');
          }
          paths.push(real);
        }
        input = { method: payload.method, paths };
      }
      return runEngine(action, expected.path, input);
    });
  }
  return { invoke, snapshot, evidence, requireCurrent };
}

module.exports = { createEngineRunner, createProjectService, projectActions, materialActions, modelActions };
