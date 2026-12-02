/**
 * HTTP журнала эксплуатации и админки. Всё под /ops и /admin требует OPS_TOKEN:
 * заголовок `Authorization: Bearer <токен>`, Basic с паролем-токеном (браузер) или ?token=.
 *
 * Чтение (GET, markdown; ?format=json — JSON):
 *   /ops                         — список адресов
 *   /ops/summary?hours=24        — сводка: игроки, агенты, цена, ошибки (hours=all — за всё время)
 *   /ops/players?hours=24        — игроки (JSON)
 *   /ops/messages?owner=&hours=  — переписка (без owner — всех)
 *   /ops/calls?owner=&agent=&failed=1&hours=&limit=  — вызовы моделей
 *   /ops/call/<id>               — вызов целиком: промпт, сообщения, ответ
 *   /ops/events?level=error&hours=  — ошибки и предупреждения
 *   /ops/city/<ownerId>          — город игрока (JSON)
 *   /ops/settings                — пауза и допуск (JSON)
 * Действия (POST, JSON-тело):
 *   /ops/allow {id} · /ops/deny {id} · /ops/pause · /ops/resume
 *   /ops/say {ownerId, text}     — написать игроку от имени игры
 *   /ops/reset {ownerId, confirm: ownerId} — стереть город и черновик игрока
 */

import fs from 'node:fs';
import type http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { OpsQuery, OpsStore } from '../../ports/ops.js';
import type { Storage } from '../../ports/storage.js';
import { callsTable, eventsList, playerRows, sinceHours, summaryReport, transcript } from './report.js';

const ADMIN_PAGE = new URL('./admin.html', import.meta.url);

export interface OpsActions {
  say(ownerId: string, text: string): Promise<void>;
  reset(ownerId: string): Promise<void>;
}

export interface OpsHttpDeps {
  token: string;
  ops: OpsStore;
  storage: Storage;
  actions: OpsActions;
}

export type Handler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<boolean>;

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function authorized(req: http.IncomingMessage, url: URL, token: string): boolean {
  if (!token) return false;
  const header = req.headers.authorization ?? '';
  if (header.startsWith('Bearer ') && safeEqual(header.slice(7).trim(), token)) return true;
  if (header.startsWith('Basic ')) {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const password = decoded.slice(decoded.indexOf(':') + 1);
    if (safeEqual(password, token)) return true;
  }
  const query = url.searchParams.get('token');
  return query != null && safeEqual(query, token);
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function send(res: http.ServerResponse, status: number, body: string, type = 'text/markdown; charset=utf-8'): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

const json = (res: http.ServerResponse, body: unknown, status = 200): void => send(res, status, JSON.stringify(body, null, 2), 'application/json; charset=utf-8');

/** Окно запроса: hours (по умолчанию 24, all — всё время) или since/until, и фильтры. */
export function queryOf(url: URL): OpsQuery {
  const p = url.searchParams;
  const hours = p.get('hours') ?? (p.get('since') ? 'all' : '24');
  const q: OpsQuery = {};
  if (hours !== 'all') q.since = sinceHours(Number(hours) || 24);
  if (p.get('since')) q.since = p.get('since')!;
  if (p.get('until')) q.until = p.get('until')!;
  if (p.get('owner')) q.ownerId = p.get('owner')!;
  if (p.get('city')) q.cityId = p.get('city')!;
  if (p.get('agent')) q.agent = p.get('agent')!;
  if (p.get('failed') === '1') q.failed = true;
  const level = p.get('level');
  if (level === 'info' || level === 'warn' || level === 'error') q.level = level;
  if (p.get('limit')) q.limit = Number(p.get('limit'));
  return q;
}

const INDEX = `# Журнал Cloudshire

Чтение (GET; markdown, ?format=json — JSON; окно hours=24 по умолчанию, hours=all — всё время):
- /ops/summary — сводка: игроки, агенты, цена, ошибки
- /ops/players — игроки (JSON)
- /ops/messages?owner=<id> — переписка
- /ops/calls?owner=&agent=&failed=1&limit= — вызовы моделей
- /ops/call/<id> — вызов целиком
- /ops/events?level=error — ошибки и предупреждения
- /ops/city/<ownerId> — город игрока (JSON)
- /ops/settings — пауза и допуск

Действия (POST, JSON): /ops/allow {id}, /ops/deny {id}, /ops/pause, /ops/resume, /ops/say {ownerId, text}, /ops/reset {ownerId, confirm}
`;

export function opsHandler(deps: OpsHttpDeps): Handler {
  const { ops, storage, actions } = deps;
  return async (req, res, url) => {
    const path = url.pathname;
    if (path === '/health') return send(res, 200, 'ok\n', 'text/plain; charset=utf-8'), true;
    if (path !== '/admin' && path !== '/ops' && !path.startsWith('/ops/')) return false;
    if (!authorized(req, url, deps.token)) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="cloudshire", charset="UTF-8"' });
      res.end('нужен токен\n');
      return true;
    }
    const asJson = url.searchParams.get('format') === 'json';
    try {
      if (req.method === 'GET') {
        if (path === '/admin') return send(res, 200, fs.readFileSync(ADMIN_PAGE, 'utf8'), 'text/html; charset=utf-8'), true;
        if (path === '/ops' || path === '/ops/') return send(res, 200, INDEX), true;
        const q = queryOf(url);
        if (path === '/ops/summary') return send(res, 200, await summaryReport(ops, storage, q)), true;
        if (path === '/ops/players') return json(res, await playerRows(ops, storage, q)), true;
        if (path === '/ops/messages') {
          const rows = await ops.messages({ limit: 500, ...q });
          return asJson ? json(res, rows) : send(res, 200, transcript(rows)), true;
        }
        if (path === '/ops/calls') {
          const rows = await ops.calls(q);
          return asJson ? json(res, rows) : send(res, 200, callsTable(rows)), true;
        }
        if (path.startsWith('/ops/call/')) {
          const call = await ops.getCall(decodeURIComponent(path.slice('/ops/call/'.length)));
          if (!call) return send(res, 404, 'нет такого вызова\n'), true;
          return asJson ? json(res, call) : send(res, 200, call.body ?? 'тело не сохранилось\n'), true;
        }
        if (path === '/ops/events') {
          const rows = await ops.events(q);
          return asJson ? json(res, rows) : send(res, 200, eventsList(rows)), true;
        }
        if (path.startsWith('/ops/city/')) {
          const city = await storage.getCityByOwner(decodeURIComponent(path.slice('/ops/city/'.length)));
          return city ? json(res, city) : send(res, 404, 'города нет\n'), true;
        }
        if (path === '/ops/settings') return json(res, await ops.getSettings()), true;
      }
      if (req.method === 'POST') {
        const body = await readJson(req);
        const settings = await ops.getSettings();
        const id = String(body.id ?? body.ownerId ?? '').trim();
        const at = new Date().toISOString();
        if (path === '/ops/allow' || path === '/ops/deny') {
          if (!/^\d+$/.test(id)) return json(res, { error: 'нужен id игрока (число)' }, 400), true;
          const allow = new Set(settings.allow);
          if (path === '/ops/allow') allow.add(id);
          else allow.delete(id);
          await ops.saveSettings({ ...settings, allow: [...allow] });
          ops.event({ at, level: 'info', event: path === '/ops/allow' ? 'admin_allow' : 'admin_deny', ownerId: id });
          return json(res, await ops.getSettings()), true;
        }
        if (path === '/ops/pause' || path === '/ops/resume') {
          await ops.saveSettings({ ...settings, paused: path === '/ops/pause' });
          ops.event({ at, level: 'info', event: path === '/ops/pause' ? 'admin_pause' : 'admin_resume' });
          return json(res, await ops.getSettings()), true;
        }
        if (path === '/ops/say') {
          const text = String(body.text ?? '').trim();
          if (!id || !text) return json(res, { error: 'нужны ownerId и text' }, 400), true;
          await actions.say(id, text);
          return json(res, { ok: true }), true;
        }
        if (path === '/ops/reset') {
          if (!id || body.confirm !== id) return json(res, { error: 'нужны ownerId и confirm, равный ownerId' }, 400), true;
          await actions.reset(id);
          ops.event({ at, level: 'info', event: 'admin_reset', ownerId: id });
          return json(res, { ok: true }), true;
        }
      }
      send(res, 404, 'нет такого адреса, см. /ops\n');
    } catch (err) {
      send(res, 500, `ошибка: ${String(err)}\n`);
    }
    return true;
  };
}
