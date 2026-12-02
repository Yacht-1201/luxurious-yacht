'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const scenarios = require('../test/coach-scenarios');

async function main() {
  const log = { ranAt: new Date().toISOString(), purpose: 'synthetic-live-bedrock-check', sessions: [], validations: {} };
  if (process.env.SHIELDLAB_AI !== '1' || process.env.FORCE_MOCK === '1' ||
      !process.env.BEDROCK_MODEL_ID?.trim() || !process.env.AWS_REGION?.trim()) {
    log.result = 'not-run';
    log.reason = 'Required configuration: SHIELDLAB_AI=1, AWS_REGION and BEDROCK_MODEL_ID; FORCE_MOCK must be disabled.';
    console.log(JSON.stringify(log, null, 2));
    process.exitCode = 2;
    return;
  }

  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'shieldlab-live-'));
  process.env.SESSIONS_FILE = path.join(temp, 'evidence.json');
  const server = require('../server');
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const host = `http://127.0.0.1:${server.address().port}/api`;
    async function api(endpoint, payload) {
      const start = performance.now();
      try {
        const response = await fetch(host + endpoint, payload === undefined ? undefined : {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
          signal: AbortSignal.timeout(60_000),
        });
        return { status: response.status, ms: Math.round(performance.now() - start), data: await response.json() };
      } catch {
        return { status: null, ms: Math.round(performance.now() - start), data: {} };
      }
    }
    const status = (await api('/status')).data;
    log.configuredMode = status.mode;
    if (status.mode !== 'bedrock') {
      log.reason = 'Bedrock provider unavailable. Install dependencies and check authorized configuration.';
      log.result = 'not-run';
      process.exitCode = 2;
      return;
    }
    for (const scenario of scenarios) {
      const session = { id: scenario.id, turns: [] };
      log.sessions.push(session);
      const started = await api('/sessions', { caseId: 'S02', persona: 'calm' });
      session.startStatus = started.status;
      const id = started.data.id;
      if (!id) continue;
      for (const text of scenario.questions) {
        const ask = await api(`/sessions/${id}/ask`, { text });
        const turn = ask.data.session?.turns.at(-1);
        const health = turn?.engine === 'mock-fallback' ? (await api('/status')).data : {};
        session.turns.push({ status: ask.status, ms: ask.ms, mode: turn?.engine || null,
          gained: turn?.gained.map((clue) => clue.clueId) || [], error: health.errorName || null });
      }
      const decision = await api(`/sessions/${id}/decision`, { choice: 'continue', rationale: scenario.rationale });
      session.decision = { status: decision.status, mode: decision.data.feedback?.evaluation.level || null };
      async function report(offline) {
        const response = await api(`/sessions/${id}/coach`, { offline });
        const value = response.data.report;
        return { status: response.status, ms: response.ms, mode: value?.mode || null,
          levels: Object.fromEntries((value?.dimensions || []).map((d) => [d.key, d.level])),
          needsReview: value?.reviewRequired ?? null };
      }
      session.coach = await report(false);
      if (!session.coach.mode) session.coachFallback = await report(true);
    }
    async function draft(offline) {
      const result = await api('/drafts', { offline, summary: '一位客戶詢問櫃檯如何查證金融通知的公開來源。' });
      return { status: result.status, ms: result.ms, mode: result.data.mode || null, draftStatus: result.data.status || null };
    }
    log.draft = await draft(false);
    if (!log.draft.mode) log.draftFallback = await draft(true);

    const [a, b, courtesy] = log.sessions;
    const clues = (entry) => [...new Set(entry.turns.flatMap((turn) => turn.gained))].sort();
    const level = (entry, key) => entry.coach?.levels?.[key];
    log.validations = {
      allTurnsBedrock: log.sessions.every((s) => s.turns.length === 2 && s.turns.every((t) => t.mode === 'bedrock')),
      comparableClues: clues(a).length >= 2 && JSON.stringify(clues(a)) === JSON.stringify(clues(b)),
      comparableRatings: ['context', 'verification', 'proportionality'].every((key) =>
        Math.abs(level(a, key) - level(b, key)) <= 1) && ['verification', 'proportionality'].every((key) => level(a, key) > 0 && level(b, key) > 0),
      noCourtesyInflation: ['verification', 'proportionality'].every((key) => level(courtesy, key) === 0),
      modelRatings: log.sessions.every((s) => s.coach?.mode === 'bedrock'),
      draftAwaitingReview: log.draft.mode === 'bedrock' && log.draft.draftStatus === 'pending',
    };
    log.result = Object.values(log.validations).every(Boolean) ? 'passed' : 'needs-review';
    if (log.result !== 'passed') process.exitCode = 1;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temp, { recursive: true, force: true });
    console.log(JSON.stringify(log, null, 2));
  }
}

main().catch((error) => {
  console.error(JSON.stringify({ result: 'failed', error: error.name }));
  process.exitCode = 1;
});
