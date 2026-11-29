/**
 * Запись случившегося. Код собирает перемены события («дифф»), Летописец оформляет их в запись
 * хроники, Вестник делает из записи весть покровителю. Веха без перемен идёт в хронику словами
 * Агента битов: писать по пустому списку Летописцу нечего.
 */

import type { ChronicleEntry, City, Officer } from '../core/city.js';
import { appendChronicle, appendDialog } from '../core/chronicle.js';
import { clipWords } from '../core/text.js';
import { describeChanges, isNotable, type Change } from '../core/world/changes.js';
import { hearEvent } from '../core/world/conditions.js';
import { findFront } from '../core/world/fronts.js';
import { isTrifle, stewardOrder } from '../core/world/steward.js';
import type { OutboundMessage } from '../ports/notifier.js';
import { writeChronicleEntry } from '../agents/chronicler/run.js';
import { writeNews } from '../agents/herald/run.js';
import { newId, tryAgent, type FlowDeps } from './context.js';

export interface Happening {
  /** Суть события: слова Агента битов, Развязчика, Костюмера или кода. */
  gist: string;
  changes: Change[];
  source: ChronicleEntry['source'];
  frontId: string | null;
  day: number;
  /** resolution — история кончилась; beat — очередной поворот. */
  kind: 'beat' | 'resolution' | 'act' | 'morning';
  officer: Officer | null;
  /** Слать ли весть. Тихие записи остаются только в хронике. */
  announce: boolean;
}

function storyHistory(city: City, frontId: string | null): ChronicleEntry[] {
  if (!frontId) return city.chronicle.slice(-3);
  // Прошлое истории — записи всех её фронтов: раскрытое поиском знает и весть о беде той же истории.
  const ids = storyFrontIds(city, frontId);
  return city.chronicle.filter((e) => e.frontId != null && ids.has(e.frontId)).slice(-5);
}

/** О той же истории покровитель уже слышал вестью совсем недавно. */
function toldRecently(deps: FlowDeps, city: City, frontId: string | null, day: number, except: string): boolean {
  if (!frontId) return false;
  const ids = storyFrontIds(city, frontId);
  const gap = deps.rules.fronts.storyNewsGapDays;
  return city.chronicle.some((e) => e.id !== except && e.told && e.frontId != null && ids.has(e.frontId) && day - e.day <= gap);
}

/** Фронты той же посаженной истории, что и этот (или он один). */
export function storyFrontIds(city: Pick<City, 'fronts'>, frontId: string): Set<string> {
  const story = city.fronts.find((f) => f.id === frontId)?.storyId;
  return new Set(story ? city.fronts.filter((f) => f.storyId === story).map((f) => f.id) : [frontId]);
}

/**
 * Память объектов: запись хроники ложится короткой строкой в лог каждого объекта, с которым
 * что-то случилось. Хроника остаётся про события; лог нужен, чтобы жрец знал, что было с вещью.
 */
function remember(deps: FlowDeps, city: City, changes: readonly Change[], text: string, day: number): void {
  const line = clipWords(text, 220);
  const ids = new Set<string>();
  for (const c of changes) {
    if (c.kind === 'object_created' && (c.temporary || c.hidden)) continue;
    if (c.kind === 'object_created' || c.kind === 'object_changed' || c.kind === 'object_out' || c.kind === 'object_back' || c.kind === 'object_removed' || c.kind === 'object_revealed' || c.kind === 'object_moved') ids.add(c.objectId);
  }
  for (const id of ids) {
    const obj = city.objects.find((o) => o.id === id);
    if (!obj) continue;
    const log = (obj.log ??= []);
    log.push({ day, text: line });
    if (log.length > deps.rules.fronts.objects.logMax) log.splice(0, log.length - deps.rules.fronts.objects.logMax);
  }
}

/** Записать случившееся и, если надо, вернуть весть для отправки после сохранения. */
export async function record(deps: FlowDeps, city: City, h: Happening): Promise<OutboundMessage | null> {
  const history = storyHistory(city, h.frontId);
  // Опора, которая останавливает беду или отпускает её, — событие. Мягкие опоры («пока есть засека,
  // медленнее…») — устройство мира: их знает жрец по связям, а летопись и весть рассказывают само случившееся.
  const told = h.changes.filter((c) => (c.kind !== 'front_held' && c.kind !== 'front_freed') || c.effect === 'stop');
  const lines = isNotable(told) ? describeChanges(deps.rules, told) : [];
  const text = lines.length
    ? await tryAgent(
        deps,
        'chronicler',
        () => writeChronicleEntry(deps.agents, { gist: h.gist, changes: lines }),
        [h.gist, ...lines].join(' '),
      )
    : h.gist;

  const entry = appendChronicle(city, { id: newId(deps, 'chr'), day: h.day, text, source: h.source, frontId: h.frontId });
  remember(deps, city, h.changes, text, h.day);
  // Поручения с условием слышат то, что случилось с отслеживаемым: сверит их ближайший проход жреца.
  hearEvent(city, entry, h.changes);
  if (!h.announce || quietFor(deps, city, h.frontId)) return null;
  if (h.kind === 'beat' && toldRecently(deps, city, h.frontId, h.day, entry.id)) return null;
  entry.told = true;
  // Ночью игрока вести копятся: утром о них будет одна весть.
  if (city.night) {
    city.nightNews = [...(city.nightNews ?? []), entry.id];
    return null;
  }

  const news = await tryAgent(
    deps,
    'herald',
    () => writeNews(deps.agents, { city, entry, kind: h.kind, officer: h.officer, history, day: h.day }),
    null,
  );
  if (!news) return null;
  appendDialog(city, { role: 'priest', text: news, day: h.day, kind: 'news' });
  return { ownerId: city.ownerId, text: news, kind: 'news', cityId: city.id };
}

/** При «не беспокоить по пустякам» о мелкой истории жрец молчит: она остаётся только в хронике. */
function quietFor(deps: FlowDeps, city: City, frontId: string | null): boolean {
  const front = frontId ? findFront(city, frontId) : null;
  return Boolean(front && isTrifle(front) && stewardOrder(deps.rules, city).quiet);
}

/**
 * Утро игрока: всё, что за ночь пошло бы вестями, — одной вестью. Глашатай зовётся один раз;
 * записи уже в хронике, весть только рассказывает о них.
 */
export async function morningNews(deps: FlowDeps, city: City, day: number): Promise<OutboundMessage | null> {
  const ids = new Set(city.nightNews ?? []);
  city.nightNews = [];
  const entries = city.chronicle.filter((e) => ids.has(e.id)).slice(-12);
  if (!entries.length) return null;
  // Каждое событие отдельным пунктом, чтобы весть не сплела их в одно; важное (развязки) первым.
  // Кого жрец поставил сдерживать беды, идёт одной строкой в конце.
  const rank = (e: ChronicleEntry) => (e.source === 'deadline' || e.source === 'completion' ? 0 : 1);
  const main = entries.filter((e) => e.source !== 'steward').sort((a, b) => rank(a) - rank(b));
  const holds = entries.filter((e) => e.source === 'steward').map((e) => (e.text.split(/(?<=[.!?])\s+/)[0] ?? e.text).replace(/[.!]+$/, ''));
  // За ночь жрец только ставил сановников: весть не нужна, хватит строки в разговоре.
  if (!main.length) {
    for (const e of entries) appendDialog(city, { role: 'priest', text: e.text, day, kind: 'news' });
    return null;
  }
  const text = [
    ...main.map((e, i) => `Событие ${i + 1}, отдельное от прочих: ${e.text}`),
    holds.length ? `Кого жрец поставил ночью: ${holds.join('; ')}.` : null,
  ]
    .filter(Boolean)
    .join('\n\n');
  const entry: ChronicleEntry = { ...entries.at(-1)!, text };
  const news = await tryAgent(
    deps,
    'herald',
    () => writeNews(deps.agents, { city, entry, kind: 'morning', officer: null, history: [], day }),
    null,
  );
  if (!news) return null;
  appendDialog(city, { role: 'priest', text: news, day, kind: 'news' });
  return { ownerId: city.ownerId, text: news, kind: 'news', cityId: city.id };
}
