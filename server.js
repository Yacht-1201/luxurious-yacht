'use strict';
// ShieldLab 單機 HTTP 伺服器。
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const store = require('./lib/store');
const { growth } = require('./lib/growth');
const engine = require('./lib/engine');
const llm = require('./lib/llm');
const coach = require('./lib/coach');
const learning = require('./lib/learning');
const threat = require('./lib/threat');
const team = require('./lib/team');
const { history } = require('./lib/history');
const translate = require('./lib/translate');
const demo = require('./lib/demo');
const supervisors = require('./lib/supervisors');
const { effect } = require('./lib/effect');
const classReport = require('./lib/report').report;
const exporter = require('./lib/export');
const publicmode = require('./lib/publicmode');
const { listCases, getCase, DATA_DIR } = require('./lib/cases');

// 預設僅限本機。需要給同學透過隧道網址試用時，才以 ALLOW_TUNNEL_HOST=trycloudflare.com 額外放行該網域。
// 部署到 Render 時：Render 會提供 RENDER=true 與 RENDER_EXTERNAL_HOSTNAME，自動放行該網址並對外監聽。
// 其他主機可用 PUBLIC_HOSTS=example.com,www.example.com 放行指定網域。
const ON_RENDER = process.env.RENDER === 'true';
const PUBLIC_HOSTS = [process.env.RENDER_EXTERNAL_HOSTNAME, ...String(process.env.PUBLIC_HOSTS || '').split(',')]
  .map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
const IS_PUBLIC = ON_RENDER || PUBLIC_HOSTS.length > 0;
const HOST = process.env.HOST || (IS_PUBLIC ? '0.0.0.0' : '127.0.0.1');
const TUNNEL_SUFFIX = (process.env.ALLOW_TUNNEL_HOST || '').trim().toLowerCase().replace(/^\./, '');
const PORT = Number(process.env.PORT) || 3000;
// 主管 PIN（選用）：設定後，主管功能（組織能力、教材覆核、學員成果、收錄新手法、清除資料）都需要 PIN。
// 對外開放（隧道網址）給學員試用時務必設定，例如 SUPERVISOR_PINS=大遊艇:<PIN1>,黃以寗:<PIN2>,劉書翔:<PIN3>,賴伯恩:<PIN4> npm start。
const SUPERVISOR_ROUTES = new Set(['analytics', 'history', 'team', 'research', 'drafts', 'tasks', 'reset-demo', 'threat-feed', 'demo-data', 'supervisor', 'effect', 'export', 'report', 'growth']);
// 輸入錯誤 PIN 的限流「依來源分開算」：一個人亂猜只會鎖到他自己，不會讓正確的主管也登不進去（否則任何同學都能癱瘓主管登入）。
// 來源以 Cloudflare 隧道帶來的 cf-connecting-ip 為準（外部無法偽造），沒有就用連線位址。
const pinFails = new Map(); // 來源 → { n, until }
const clientKey = (req) => String(req.headers['cf-connecting-ip']
  || (IS_PUBLIC && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())
  || req.socket.remoteAddress || 'local');
// 主管身分：請求帶 x-supervisor（主管 id）與 x-supervisor-pin。驗證邏輯在 lib/supervisors.js。
function requireSupervisor(req) {
  const key = clientKey(req);
  const rec = pinFails.get(key) || { n: 0, until: 0 };
  if (Date.now() < rec.until) throw new engine.HttpError(429, '輸入錯誤次數過多，請一分鐘後再試。');
  const sup = supervisors.resolve(String(req.headers['x-supervisor'] || ''), req.headers['x-supervisor-pin']);
  if (sup) { pinFails.delete(key); req.supervisor = sup; return sup; }
  rec.n += 1;
  if (rec.n >= 8) { rec.until = Date.now() + 60000; rec.n = 0; }
  if (pinFails.size > 500) for (const [k, v] of pinFails) if (Date.now() >= v.until && v.n === 0) pinFails.delete(k);
  pinFails.set(key, rec);
  throw new engine.HttpError(401, '需要主管 PIN。');
}
if ((TUNNEL_SUFFIX || IS_PUBLIC) && !supervisors.authRequired()) console.warn('[警告] 已開放公開網址，但沒有設定 SUPERVISOR_PINS／SUPERVISOR_PIN：任何拿到網址的人都能進入主管功能。');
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
  if (SUPERVISOR_ROUTES.has(parts[0])) requireSupervisor(req);
  if (parts[0] === 'reset-demo' && !req.supervisor.admin) throw new engine.HttpError(403, '清除全部資料只有管理員能做。');

  // 主管名單（公開，不含 PIN）：登入畫面用；學員登入頁也用它顯示可加入的班級
  if (method === 'GET' && parts[0] === 'supervisors' && parts.length === 1) return send(res, 200, { supervisors: supervisors.list(), pinRequired: supervisors.authRequired() });
  if (method === 'GET' && parts[0] === 'supervisor' && parts[1] === 'me' && parts.length === 2) return send(res, 200, { ...req.supervisor, admin: !!req.supervisor.admin });

  if (method === 'GET' && parts[0] === 'status' && parts.length === 1) return send(res, 200, { ...llm.status(), shieldlabAI: coach.aiEnabled() });
  if (method === 'GET' && parts[0] === 'cases' && parts.length === 1) {
    // 選案畫面只給代號，不含任何案情；langs 是這個情境目前可選的客戶語言
    return send(res, 200, listCases().map((c) => ({ ...c, langs: translate.langsFor(getCase(c.id)) })));
  }
  if (parts[0] === 'demo-data' && parts.length === 1) {
    if (method === 'POST') {
      const body = await readBody(req);
      const { action } = body;
      if (action === 'mark') {
        // 用學員 ID 清單補上合成資料標記（管理員）；也會一併處理姓名以「（示範）」開頭但漏標的學員
        if (!req.supervisor || !req.supervisor.admin) throw new engine.HttpError(403, '只有管理員能補標合成資料。');
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
        const known = new Set(store.learners().map((l) => l.id));
        const marked = team.markSynthetic(ids.filter((id) => known.has(id))) + team.markSyntheticByName();
        team.applyDisplayNames();
        return send(res, 200, { marked, unknown: ids.filter((id) => !known.has(id)), demoLearners: team.demoLearnerCount() });
      }
      if (action === 'seed') return send(res, 200, await demo.seed());
      if (action === 'clear') return send(res, 200, demo.clear());
      throw new engine.HttpError(400, '未知的操作。');
    }
  }

  // 民眾體驗（不需要登入）：劇情腳本與簡化版櫃員演練。演練一律規則模式，且只給白名單內的情境。
  if (parts[0] === 'public') {
    if (method === 'GET' && parts[1] === 'scenarios' && parts.length === 2) return send(res, 200, publicmode.view());
    if (method === 'GET' && parts[1] === 'threat' && parts.length === 3) {
      const it = threat.view().feed.find((x) => x.id === parts[2]);
      if (!it) throw new engine.HttpError(404, '找不到這則新型手法。');
      const { id, date, title, summary, sourceUrl, sourceKind, period, type } = it;
      return send(res, 200, { item: { id, date, title, summary, sourceUrl, sourceKind, period: period || '', type: type || '' }, guide: publicmode.guideFor(it) });
    }
    if (method === 'POST' && parts[1] === 'sessions' && parts.length === 2) {
      const { caseId } = await readBody(req);
      if (typeof caseId !== 'string' || !publicmode.allowedCase(caseId)) throw new engine.HttpError(400, '民眾體驗沒有這個情境。');
      store.prunePublic();
      return send(res, 200, engine.publicSession(engine.createPublic(caseId)));
    }
    throw new engine.HttpError(404, '找不到。');
  }

  // 學員投稿（學員身分只是識別，沒有密碼）：描述新手法 → AI 上網查 → 腳本草稿，送主管覆核
  if (parts[0] === 'student-drafts') {
    if (method === 'POST' && parts.length === 1) return send(res, 201, learning.studentDraftView(await learning.generateStudentDraft(await readBody(req))));
    if (method === 'GET' && parts.length === 1) return send(res, 200, { drafts: learning.studentDrafts(url.searchParams.get('learnerId') || '') });
    throw new engine.HttpError(404, '找不到。');
  }

  if (parts[0] === 'learners') {
    if (method === 'POST' && parts.length === 1) return send(res, 200, team.login(await readBody(req)));
    if (method === 'GET' && parts[2] === 'summary' && parts.length === 3) return send(res, 200, team.summary(parts[1], false));
  }
  // 成效估算與 CSV 匯出：scope（mine／unclaimed／all）與 demo（exclude＝不含示範學員）
  const demoParam = url.searchParams.get('demo') === 'exclude' ? 'exclude' : 'include';
  if (parts[0] === 'growth' && method === 'GET' && parts.length === 1) return send(res, 200, growth(req.supervisor, url.searchParams.get('scope') || 'all', demoParam));
  if (parts[0] === 'effect' && method === 'GET' && parts.length === 1) return send(res, 200, effect(req.supervisor, url.searchParams.get('scope') || 'all', demoParam));
  if (parts[0] === 'report' && method === 'GET' && parts.length === 1) return send(res, 200, classReport(req.supervisor, url.searchParams.get('scope') || 'all', demoParam, Number(url.searchParams.get('days') ?? 7)));
  if (parts[0] === 'export' && method === 'GET' && parts.length === 2) {
    const make = exporter.KINDS[parts[1]];
    if (!make) throw new engine.HttpError(404, '沒有這種匯出。');
    const name = { learners: '學員成績', sessions: '逐次演練紀錄', effect: '前後測' }[parts[1]];
    const csv = make(req.supervisor, url.searchParams.get('scope') || 'all', demoParam);
    return send(res, 200, csv, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`ShieldLab-${name}.csv`)}` });
  }
  if (parts[0] === 'team' && method === 'GET' && parts.length === 1) return send(res, 200, team.overview(req.supervisor, url.searchParams.get('scope') || 'all'));
  if (parts[0] === 'team' && method === 'POST' && parts[2] === 'pin-reset' && parts.length === 3) return send(res, 200, team.resetPin(req.supervisor, parts[1]));
  if (parts[0] === 'team' && method === 'POST' && parts[2] === 'owner' && parts.length === 3) return send(res, 200, team.setOwner(req.supervisor, parts[1], await readBody(req)));
  if (parts[0] === 'team' && method === 'GET' && parts.length === 2) return send(res, 200, team.summary(parts[1], true));
  if (parts[0] === 'threat-intel' && method === 'GET' && parts.length === 1) return send(res, 200, threat.view());
  if (parts[0] === 'threat-feed' && method === 'POST' && parts.length === 1) return send(res, 201, threat.addItem(await readBody(req)));
  if (parts[0] === 'history' && method === 'GET' && parts.length === 1) return send(res, 200, history());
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
      const { caseId, persona, taskId, learnerId, lang, random: wantRandom } = await readBody(req);
      if (wantRandom === true || caseId === 'RANDOM') {
        if (taskId) throw new engine.HttpError(400, '教材任務不能用隨機模式。');
        if (learnerId != null && !store.learners().some((l) => l.id === learnerId)) throw new engine.HttpError(404, '找不到這位學員，請重新輸入姓名。');
        const createdRandom = engine.createRandom({ persona: persona || 'random', learnerId: learnerId || null, lang: lang || 'zh' });
        await engine.translateOpening(createdRandom);
        return send(res, 200, engine.publicSession(createdRandom));
      }
      if (taskId) {
        const task = learning.taskFor(taskId);
        if (!task || task.caseId !== caseId) throw new engine.HttpError(409, '案例已變更，請從再練習任務開啟。');
        if (task.hasPendingDraft) throw new engine.HttpError(409, '請先覆核發布教材，再開始此任務。');
        if (task.retrainSessionId) return send(res, 200, engine.publicSession(mustSession(task.retrainSessionId)));
      }
      if (!getCase(caseId)) throw new engine.HttpError(404, '找不到這個案例。');
      if (learnerId != null && !store.learners().some((l) => l.id === learnerId)) throw new engine.HttpError(404, '找不到這位學員，請重新輸入姓名。');
      const created = engine.create(caseId, persona, taskId || null, learnerId || null, lang || 'zh');
      await engine.translateOpening(created);
      return send(res, 200, engine.publicSession(created));
    }
    const s = mustSession(parts[1]);
    if (method === 'GET' && parts.length === 2) return send(res, 200, engine.publicSession(s));
    if (method === 'DELETE' && parts.length === 2) {
      // 只能丟掉「還沒結案」的對話（再抽一位、換設定、放棄這一場）；已結案的成績與重練紀錄一律保留，不能刪除。
      const drop = new Set([s.id]);
      for (const id of drop) for (const x of store.all()) if (x.branchOf === id) drop.add(x.id);
      if ([...drop].some((id) => store.get(id)?.status === 'finished')) throw new engine.HttpError(409, '已結案的成績不能刪除。');
      store.removeTree(s.id);
      return send(res, 200, { ok: true });
    }
    if (method === 'POST' && parts[2] === 'ask' && parts.length === 3) {
      const { text, clientMessageId } = await readBody(req);
      const turn = await engine.ask(s, text, clientMessageId);
      return send(res, 200, { turnId: turn.id, session: engine.publicSession(s) });
    }
    if (method === 'POST' && parts[2] === 'decision' && parts.length === 3) {
      const { choice, rationale, review } = await readBody(req);
      engine.submitDecision(s, choice, rationale, review);
      await engine.ensureReview(s);
      if (!s.public && !coach.aiEnabled() && !s.coach) await coach.generate(s, true);
      return send(res, 200, { session: engine.publicSession(s), feedback: engine.buildFeedback(s) });
    }
    if (parts[2] === 'coach' && parts.length <= 4) {
      if (method === 'GET' && parts.length === 3) {
        if (s.status !== 'finished') throw new engine.HttpError(409, '結案後才能查看評量。');
        return send(res, 200, { report: s.coach || null });
      }
      if (method === 'POST' && parts.length === 3) {
        const { offline } = await readBody(req);
        const report = await coach.generate(s, offline === true || Boolean(s.public)); // 民眾演練不呼叫模型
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
    const validName = /^[a-z0-9.-]+$/.test(hostname);
    const isTunnelHost = Boolean(TUNNEL_SUFFIX) && validName && hostname.endsWith(`.${TUNNEL_SUFFIX}`);
    const isPublicHost = validName && (PUBLIC_HOSTS.includes(hostname) || (ON_RENDER && !PUBLIC_HOSTS.length && hostname.endsWith('.onrender.com')));
    const remoteHost = isTunnelHost || isPublicHost;
    if (!isLocalHost && !remoteHost) return send(res, 403, { error: '此原型限本機使用。' });
    const okOrigin = !req.headers.origin || req.headers.origin === `http://${hostHeader}` || (remoteHost && req.headers.origin === `https://${hostHeader}`);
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
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; connect-src 'self' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error('[server]', e.name);
    return send(res, status, { error: status === 500 ? '伺服器發生錯誤，請再試一次。' : e.message });
  }
});

if (require.main === module) {
  (async () => {
    // 有設定 Supabase 時，先把雲端存檔讀回來再開放連線
    const loaded = await store.init();
    const fixed = team.markSyntheticByName();
    const renamed = team.applyDisplayNames();
    if (renamed) console.log(`已把 ${renamed} 位合成示範學員改用虛構顯示姓名（登入姓名、ID、PIN、分班與紀錄不變）。`);
    if (fixed) console.log(`已把 ${fixed} 位姓名以「（示範）」開頭、漏標的學員補上合成資料標記（demo）。`);
    server.listen(PORT, HOST, () => {
      const st = llm.status();
      console.log(`銀行臨櫃防詐演練已啟動：${PUBLIC_HOSTS[0] ? `https://${PUBLIC_HOSTS[0]}` : `http://localhost:${PORT}`}`);
      for (const msg of supervisors.startupNotes()) console.warn(msg);
      console.log(`目前模式：${st.label}`);
      if (!loaded.remote) console.log('資料儲存：本機檔案（沒有設定 SUPABASE_URL／SUPABASE_SERVICE_ROLE_KEY；在 Render 重新部署或休眠時會清空）');
      else if (loaded.error) console.warn(`[警告] 資料儲存：讀不到 Supabase（${loaded.error}），這次不會上傳，以免蓋掉雲端存檔。請檢查網址與金鑰後重新部署。`);
      else console.log(`資料儲存：Supabase（${loaded.loaded ? '已讀回' : '雲端尚無存檔，新建'}：${loaded.sessions} 筆演練、${loaded.learners} 位學員）`);
    });
    const shutdown = async (sig) => {
      try { await Promise.race([store.flush(), new Promise((r) => setTimeout(r, 8000))]); } catch { /* 盡力而為 */ }
      process.exit(sig === 'SIGINT' ? 130 : 0);
    };
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
  })();
}

module.exports = server;
