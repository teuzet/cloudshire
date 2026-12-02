/**
 * Отчёты журнала эксплуатации в markdown: их читают админка, команды бота,
 * `npm run ops` и Claude через /ops. Числа считаются здесь, из записей журнала.
 */

import type { CallRecord, EventRecord, MessageRecord, OpsQuery, OpsReader } from '../../ports/ops.js';
import type { Storage } from '../../ports/storage.js';

const usd = (n: number): string => `$${n.toFixed(n < 1 ? 3 : 2)}`;
const pct = (a: number, b: number): string => (b ? `${Math.round((100 * a) / b)}%` : '—');
const clip = (text: string, n: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
};
const cell = (text: string): string => text.replace(/\|/g, '/');
const stamp = (at: string): string => at.slice(0, 19).replace('T', ' ');

export function sinceHours(hours: number, now = Date.now()): string {
  return new Date(now - hours * 3600_000).toISOString();
}

export interface PlayerRow {
  ownerId: string;
  name: string | null;
  city: string | null;
  cityId: string | null;
  messages: number;
  calls: number;
  usd: number;
  errors: number;
  lastAt: string | null;
  lastWord: string | null;
}

/** Игроки за окно: у кого были сообщения, вызовы или ошибки, плюс все города. */
export async function playerRows(ops: OpsReader, storage: Storage, q: OpsQuery): Promise<PlayerRow[]> {
  const [calls, messages, events, cities] = await Promise.all([
    ops.calls({ ...q, limit: 0 }),
    ops.messages({ ...q, limit: 0 }),
    ops.events({ ...q, limit: 0 }),
    storage.listCities(),
  ]);
  const cityOwner = new Map(cities.map((c) => [c.id, c.ownerId]));
  const keyOf = (r: { ownerId?: string; cityId?: string }): string => r.ownerId ?? (r.cityId ? cityOwner.get(r.cityId) : undefined) ?? '(мир)';
  const byOwner = new Map<string, PlayerRow>();
  const row = (ownerId: string): PlayerRow => {
    let r = byOwner.get(ownerId);
    if (!r) {
      const city = cities.find((c) => c.ownerId === ownerId);
      r = { ownerId, name: null, city: city?.name ?? null, cityId: city?.id ?? null, messages: 0, calls: 0, usd: 0, errors: 0, lastAt: null, lastWord: null };
      byOwner.set(ownerId, r);
    }
    return r;
  };
  for (const c of cities) row(c.ownerId);
  for (const m of messages) {
    const r = row(m.ownerId);
    if (m.from) r.name = m.from;
    if (m.direction === 'in') {
      r.messages += 1;
      r.lastAt = m.at;
      r.lastWord = m.text;
    }
  }
  // Имя могло прозвучать раньше окна: ищем его в последних сообщениях игрока.
  for (const r of byOwner.values()) {
    if (r.name || r.ownerId === '(мир)') continue;
    const named = (await ops.messages({ ownerId: r.ownerId, limit: 50 })).reverse().find((m) => m.from);
    if (named?.from) r.name = named.from;
  }
  for (const c of calls) {
    const r = row(keyOf(c));
    r.calls += 1;
    r.usd += c.usd;
    if (!c.ok) r.errors += 1;
  }
  for (const e of events) if (e.level === 'error') row(keyOf(e)).errors += 1;
  return [...byOwner.values()].sort((a, b) => b.usd - a.usd);
}

export interface AgentRow {
  agent: string;
  calls: number;
  failed: number;
  input: number;
  cached: number;
  output: number;
  ms: number;
  usd: number;
}

export function agentRows(calls: CallRecord[]): AgentRow[] {
  const by = new Map<string, AgentRow>();
  for (const c of calls) {
    const r = by.get(c.agent) ?? { agent: c.agent, calls: 0, failed: 0, input: 0, cached: 0, output: 0, ms: 0, usd: 0 };
    r.calls += 1;
    r.failed += c.ok ? 0 : 1;
    r.input += c.inputTokens;
    r.cached += c.cachedInputTokens;
    r.output += c.outputTokens;
    r.ms += c.ms;
    r.usd += c.usd;
    by.set(c.agent, r);
  }
  return [...by.values()].sort((a, b) => b.usd - a.usd);
}

function windowTitle(q: OpsQuery): string {
  const from = q.since ? q.since.slice(0, 16).replace('T', ' ') : 'начала';
  const to = q.until ? q.until.slice(0, 16).replace('T', ' ') : 'сейчас';
  return `с ${from} по ${to} UTC`;
}

export async function summaryReport(ops: OpsReader, storage: Storage, q: OpsQuery): Promise<string> {
  const [calls, messages, events, players, settings] = await Promise.all([
    ops.calls({ ...q, limit: 0 }),
    ops.messages({ ...q, limit: 0 }),
    ops.events({ ...q, limit: 0 }),
    playerRows(ops, storage, q),
    ops.getSettings(),
  ]);
  const total = calls.reduce((s, c) => s + c.usd, 0);
  const failed = calls.filter((c) => !c.ok);
  const errors = events.filter((e) => e.level === 'error');
  const words = messages.filter((m) => m.direction === 'in').length;
  const out: string[] = [
    `# Сводка ${windowTitle(q)}`,
    '',
    `Потрачено ${usd(total)}: вызовов ${calls.length}, неудачных ${failed.length}. Слов игроков ${words}, ушло игрокам ${messages.length - words}. Ошибок игры ${errors.length}, предупреждений ${events.length - errors.length}.`,
    `Мир ${settings.paused ? 'на паузе' : 'идёт'}. Допущены сверх окружения: ${settings.allow.length ? settings.allow.join(', ') : 'никто'}.`,
    '',
    '## Игроки',
    '',
    '| игрок | id | город | слов | вызовов | $ | ошибок | последнее слово |',
    '|---|---|---|---|---|---|---|---|',
    ...players.map(
      (p) =>
        `| ${cell(p.name ?? '—')} | ${p.ownerId} | ${cell(p.city ?? '—')} | ${p.messages} | ${p.calls} | ${usd(p.usd)} | ${p.errors} | ${p.lastWord ? `${p.lastAt?.slice(11, 16)} ${cell(clip(p.lastWord, 60))}` : '—'} |`,
    ),
    '',
    '## Агенты',
    '',
    '| агент | вызовов | неудач | вход | кэш | выход | средн. мс | $ |',
    '|---|---|---|---|---|---|---|---|',
    ...agentRows(calls).map((a) => `| ${a.agent} | ${a.calls} | ${a.failed} | ${a.input} | ${pct(a.cached, a.input)} | ${a.output} | ${Math.round(a.ms / a.calls)} | ${usd(a.usd)} |`),
  ];
  const recent = [
    ...errors.slice(-10).map((e) => `- ${stamp(e.at)} · ${e.event}${e.ownerId ? ` · ${e.ownerId}` : ''} · ${clip(JSON.stringify(e.data ?? {}), 300)}`),
    ...failed.slice(-5).map((c) => `- ${stamp(c.at)} · вызов ${c.agent} (${c.id})${c.ownerId ? ` · ${c.ownerId}` : ''} · ${clip(c.error ?? '', 300)}`),
  ].sort();
  if (recent.length) out.push('', '## Последние ошибки', '', ...recent);
  return out.join('\n') + '\n';
}

const SPEAKER: Record<MessageRecord['kind'], string> = { player: 'Игрок', reply: 'Жрец', news: 'Весть', system: 'Система' };

export function transcript(messages: MessageRecord[]): string {
  if (!messages.length) return 'Сообщений нет.\n';
  return messages.map((m) => `**${stamp(m.at)} ${SPEAKER[m.kind]}${m.from ? ` (${m.from})` : ''}:**\n${m.text}`).join('\n\n') + '\n';
}

export function callsTable(calls: CallRecord[]): string {
  if (!calls.length) return 'Вызовов нет.\n';
  return (
    [
      '| id | время | агент | игрок | мс | вход | кэш | выход | $ | ок |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...calls.map(
        (c) =>
          `| ${c.id} | ${stamp(c.at)} | ${c.agent} | ${c.ownerId ?? c.cityId ?? '—'} | ${c.ms} | ${c.inputTokens} | ${c.cachedInputTokens} | ${c.outputTokens} | ${usd(c.usd)} | ${c.ok ? 'да' : `нет: ${cell(clip(c.error ?? '', 80))}`} |`,
      ),
    ].join('\n') + '\n'
  );
}

export function eventsList(events: EventRecord[]): string {
  if (!events.length) return 'Событий нет.\n';
  return (
    events
      .map((e) => `- ${stamp(e.at)} · ${e.level} · ${e.event}${e.ownerId ? ` · ${e.ownerId}` : ''}${e.cityId ? ` · ${e.cityId}` : ''} · ${clip(JSON.stringify(e.data ?? {}), 500)}`)
      .join('\n') + '\n'
  );
}

/** Короткая сводка для Telegram: без таблиц. */
export async function shortSummary(ops: OpsReader, storage: Storage, q: OpsQuery): Promise<string> {
  const [calls, errors, players, settings] = await Promise.all([
    ops.calls({ ...q, limit: 0 }),
    ops.events({ ...q, level: 'error', limit: 0 }),
    playerRows(ops, storage, q),
    ops.getSettings(),
  ]);
  const total = calls.reduce((s, c) => s + c.usd, 0);
  const failed = calls.filter((c) => !c.ok).length;
  const lines = [`${windowTitle(q)}: ${usd(total)}, вызовов ${calls.length}, ошибок ${errors.length + failed}. Мир ${settings.paused ? 'на паузе' : 'идёт'}.`];
  for (const p of players) lines.push(`• ${p.name ?? p.ownerId}${p.city ? ` (${p.city})` : ''}: слов ${p.messages}, ${usd(p.usd)}${p.errors ? `, ошибок ${p.errors}` : ''}`);
  return lines.join('\n');
}
