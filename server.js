'use strict';
// ShieldLab 單機 HTTP 伺服器。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const store = require('./lib/store');
const engine = require('./lib/engine');
const llm = require('./lib/llm');
const coach = require('./lib/coach');
const learning = require('./lib/learning');
const { listCases, getCase, DATA_DIR } = require('./lib/cases');

const HOST = '127.0.0.1';
// 預設僅限本機。需要給同學透過隧道網址試用時，才以 ALLOW_TUNNEL_HOST=trycloudflare.com 額外放行該網域。
const TUNNEL_SUFFIX = (process.env.ALLOW_TUNNEL_HOST || '').trim().toLowerCase().replace(/^\./, '');
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon',
};

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'content-type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(isObj ? JSON.stringify(body) : body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 20 * 1024) {
        if (chunks.length) chunks.length = 0;
        reject(new engine.HttpError(413, '內容太長。'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error();
        resolve(parsed);
      } catch { reject(new engine.HttpError(400, '格式錯誤。')); }
    });
    req.on('error', reject);
  });
}

function mustSession(id) {
  const s = store.get(id);
  if (!s) throw new engine.HttpError(404, '找不到這個演練（可能已重新開始）。');
  return s;
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // 去掉 "api"
  const method = req.method;

  if (method === 'GET' && parts[0] === 'status' && parts.length === 1) return send(res, 200, { ...llm.status(), shieldlabAI: coach.aiEnabled() });
  if (method === 'GET' && parts[0] === 'cases' && parts.length === 1) {
    // 選案畫面只給代號，不含任何案情
    return send(res, 200, listCases());
  }

  if (parts[0] === 'research' && method === 'GET' && parts.length === 1) return send(res, 200, learning.research());
  if (parts[0] === 'analytics' && method === 'GET' && parts.length === 1) return send(res, 200, learning.analytics());
  if (parts[0] === 'drafts') {
    if (method === 'POST' && parts.length === 1) return send(res, 201, await learning.generateDraft(await readBody(req)));
    if (method === 'PATCH' && parts.length === 2) return send(res, 200, learning.updateDraft(parts[1], await readBody(req)));
  }
  if (parts[0] === 'tasks' && method === 'POST' && parts.length === 1) return send(res, 201, learning.createTask(await readBody(req)));
  if (parts[0] === 'reset-demo' && method === 'POST' && parts.length === 1) {
    if ((await readBody(req)).confirm !== 'RESET') throw new engine.HttpError(400, '請確認清除本機資料。');
    if (learning.isGenerating()) throw new engine.HttpError(409, '教材生成中，請稍候再清除。');
    store.reset();
    return send(res, 200, { ok: true });
  }

  if (parts[0] === 'sessions') {
    if (method === 'POST' && parts.length === 1) {
      const { caseId, persona, taskId } = await readBody(req);
      if (taskId) {
        const task = learning.taskFor(taskId);
        if (!task || task.caseId !== caseId) throw new engine.HttpError(409, '案例已變更，請從再練習任務開啟。');
        if (task.hasPendingDraft) throw new engine.HttpError(409, '請先覆核發布教材，再開始此任務。');
        if (task.retrainSessionId) return send(res, 200, engine.publicSession(mustSession(task.retrainSessionId)));
      }
      if (!getCase(caseId)) throw new engine.HttpError(404, '找不到這個案例。');
      return send(res, 200, engine.publicSession(engine.create(caseId, persona, taskId || null)));
    }
    const s = mustSession(parts[1]);
    if (method === 'GET' && parts.length === 2) return send(res, 200, engine.publicSession(s));
    if (method === 'DELETE' && parts.length === 2) {
      // 重新開始：連同由它衍生的重練分支一起清除
      let root = s;
      while (root.branchOf && store.get(root.branchOf)) root = store.get(root.branchOf);
      store.removeTree(root.id);
      return send(res, 200, { ok: true });
    }
    if (method === 'POST' && parts[2] === 'ask' && parts.length === 3) {
      const { text, clientMessageId } = await readBody(req);
      const turn = await engine.ask(s, text, clientMessageId);
      return send(res, 200, { turnId: turn.id, session: engine.publicSession(s) });
    }
    if (method === 'POST' && parts[2] === 'decision' && parts.length === 3) {
      const { choice, rationale } = await readBody(req);
      engine.submitDecision(s, choice, rationale);
      if (!coach.aiEnabled() && !s.coach) await coach.generate(s, true);
      return send(res, 200, { session: engine.publicSession(s), feedback: engine.buildFeedback(s) });
    }
    if (parts[2] === 'coach' && parts.length <= 4) {
      if (method === 'GET' && parts.length === 3) {
        if (s.status !== 'finished') throw new engine.HttpError(409, '結案後才能查看評量。');
        return send(res, 200, { report: s.coach || null });
      }
      if (method === 'POST' && parts.length === 3) {
        const { offline } = await readBody(req);
        const report = await coach.generate(s, offline === true);
        return send(res, 200, { report });
      }
      if (method === 'POST' && parts[3] === 'review') return send(res, 200, { report: coach.review(s, await readBody(req)) });
    }
    if (method === 'GET' && parts[2] === 'feedback' && parts.length === 3) return send(res, 200, engine.buildFeedback(s));
    if (method === 'POST' && parts[2] === 'branch' && parts.length === 3) {
      const { turnId } = await readBody(req);
      return send(res, 200, engine.publicSession(engine.createBranch(s, turnId)));
    }
    if (method === 'GET' && parts[2] === 'compare' && parts[3]) {
      const branch = mustSession(parts[3]);
      return send(res, 200, engine.compare(branch, s));
    }
    if (method === 'GET' && parts[2] === 'attachments' && parts[3]) {
      // 附件只在對應線索已於「這個演練」揭露後才放行
      const caseDef = getCase(s.caseId);
      const obtained = engine.obtainedMap(s);
      const clue = caseDef.clues.find((c) => (c.attachments || []).some((a) => a.id === parts[3]));
      const att = clue && clue.attachments.find((a) => a.id === parts[3]);
      if (!att || !obtained.has(clue.id)) throw new engine.HttpError(403, '這份資料尚未取得。');
      const html = fs.readFileSync(path.join(DATA_DIR, 'attachments', att.file));
      return send(res, 200, html, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
    }
  }
  throw new engine.HttpError(404, '找不到。');
}

function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, '網址格式錯誤。'); }
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const hostHeader = String(req.headers.host || '').toLowerCase();
    const isLocalHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(hostHeader);
    const hostname = hostHeader.replace(/:\d+$/, '');
    const isTunnelHost = Boolean(TUNNEL_SUFFIX) && /^[a-z0-9.-]+$/.test(hostname) && hostname.endsWith(`.${TUNNEL_SUFFIX}`);
    if (!isLocalHost && !isTunnelHost) return send(res, 403, { error: '此原型限本機使用。' });
    const okOrigin = !req.headers.origin || req.headers.origin === `http://${hostHeader}` || (isTunnelHost && req.headers.origin === `https://${hostHeader}`);
    if (!okOrigin) {
      return send(res, 403, { error: '請在本機 ShieldLab 頁面操作。' });
    }
    if (['POST', 'PATCH'].includes(req.method) && (req.headers['content-length'] !== '0' || req.headers['transfer-encoding']) &&
        !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
      return send(res, 415, { error: '請使用 JSON 格式。' });
    }
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error('[server]', e.name);
    return send(res, status, { error: status === 500 ? '伺服器發生錯誤，請再試一次。' : e.message });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const st = llm.status();
    console.log(`銀行臨櫃防詐演練已啟動：http://localhost:${PORT}`);
    console.log(`目前模式：${st.label}`);
  });
}

module.exports = server;
