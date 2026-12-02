/**
 * Что мини-аппка показывает о городе: только то, что знает игрок. Скрытое, ставки, ёмкости и риск
 * сюда не попадают. Числа — только мана и статы (статы Ник велел показывать цифрами, 2026-12-02);
 * сроки и ход работы — словами.
 */

import type { City, Front, WorldObject } from '../../core/city.js';
import { manaShown } from '../../core/mana.js';
import { officeDef } from '../../core/officers.js';
import type { ObjectType, Rules } from '../../core/rules.js';
import { gameDate, realWaitLabel, spanBand } from '../../core/time.js';
import { activeAssignments, leadOf, officerOf } from '../../core/world/assignments.js';
import { FORM_WORDS } from '../../core/world/changes.js';
import { faithOf } from '../../core/world/faith.js';
import { activeFronts, daysLeft, deadlineOf, frontGist, progressAt } from '../../core/world/fronts.js';
import { localMinute, workDaysLeft } from '../../core/world/night.js';
import { visibleObjects } from '../../core/world/objects.js';
import { statEpithet } from '../../core/world/stats.js';
import { mapLayout } from '../../core/world/map.js';

export interface Span {
  /** «недели», «сезон»: игровая полоса. */
  game: string;
  /** «~6 ч»: сколько ждать на самом деле. */
  real: string;
}

export interface StoryView {
  id: string;
  title: string;
  /** Что это за история: «угроза со сроком», «поиск», «удобный случай». */
  kind: string;
  description: string;
  /** Кто ведёт: «Маршал Вендри». Нет — за историю никто не взялся. */
  /**
   * Кто занят делом. holding — жрец поставил человека присмотреть за бедой, пока покровитель молчит:
   * своего способа у него нет, поэтому и order пуст.
   */
  lead: { officer: string; order: string | null; holding: boolean } | null;
  /** Дело идёт по слову покровителя: его замысел или беда, которую он поручил своим способом. */
  mine: boolean;
  /** Где идёт дело: стадия словами. Нет — работа не меряется (никто не ведёт или нечего делать). */
  stage: string | null;
  work: Span | null;
  deadline: Span | null;
  /** Работы больше, чем времени до срока. */
  late: boolean;
  /** Видимые места и люди, которых история касается. */
  touches: Array<{ id: string; name: string }>;
  /** Последнее, что о ней записано в хронике. */
  latest: { date: string; text: string } | null;
  /** Вся её летопись по порядку: завязка, слово покровителя, этапы. */
  history: Array<{ date: string; text: string }>;
}

export interface PastStoryView {
  id: string;
  title: string;
  date: string;
  /** Чем кончилось: последняя запись хроники об этой истории. */
  outcome: string | null;
}

export interface PlanView {
  id: string;
  title: string;
  goal: string;
  state: 'идёт' | 'ждёт слова';
  steps: Array<{ title: string; state: 'done' | 'now' | 'next' }>;
}

export interface PersonView {
  id: string | null;
  role: string;
  name: string;
  about: string;
  /** Чем ведает должность. */
  charge?: string;
  /** Чем занят сейчас, одной строкой. */
  busy: string | null;
  /** Дело, которым занят: ссылка на него в «Делах». */
  work?: { storyId: string; title: string; watching: boolean; stage: string | null; left: Span | null } | null;
  /** Поручения на потом, которые ждут именно его. */
  later?: string[];
}

export interface PlaceView {
  id: string;
  name: string;
  description: string;
  /** Выбыл: сгорел, заброшен, недоступен. Причина словами. */
  out: string | null;
  /** Внутри чего находится. */
  inside: string | null;
  memory: Array<{ date: string; text: string }>;
  /** Истории, которые сейчас его касаются. */
  stories: string[];
}

export interface MiniappView {
  city: {
    name: string;
    patron: string;
    date: string;
    /** Местное время игрока, если известно, и ночь ли у него. */
    localTime: string | null;
    night: boolean;
    description: string;
  };
  mana: { name: string; value: number; max: number; about: string };
  faith: { name: string; word: string; about: string };
  stats: Array<{ id: string; name: string; value: number; max: number; word: string; hint: string; about: string }>;
  stories: StoryView[];
  plans: PlanView[];
  /** Поручения на потом: кто возьмётся и при каком условии. */
  later: Array<{ who: string; task: string; when: string | null }>;
  /** Наказ жрецу: как поступать с бедой, на которую покровитель не ответил. */
  steward: string | null;
  priest: PersonView;
  officers: PersonView[];
  island: Array<{ group: string; items: PlaceView[] }>;
  /** Карта острова: точки в долях радиуса (центр 0,0, север вверху). Пусто — город ещё не размещён. */
  map: Array<{ id: string; name: string; type: string; x: number; y: number; zone: string; busy: boolean; out: boolean }>;
  chronicle: Array<{ date: string; text: string }>;
  past: PastStoryView[];
}

/** Группы острова для игрока: по смыслу, а не по типам кода. */
const GROUPS: Array<{ group: string; types: ObjectType[] }> = [
  { group: 'Места', types: ['district', 'settlement', 'site', 'landmark'] },
  { group: 'Постройки', types: ['building', 'structure'] },
  { group: 'Люди', types: ['person'] },
  { group: 'Общины и гильдии', types: ['community', 'organization'] },
  { group: 'Уклад и умения', types: ['practice', 'capability', 'policy'] },
  { group: 'Вещи и запасы', types: ['object', 'resource'] },
  { group: 'Угрозы и загадки', types: ['threat', 'mystery'] },
];

const POSTS = new Set(['priest']);

const titleOf = (f: Pick<Front, 'title' | 'description'>): string => f.title || frontGist(f);

function stageWords(front: Front, day: number): string | null {
  if (front.capacity <= 0) return null;
  const share = progressAt(front, day) / front.capacity;
  if (share < 0.05) return 'только начато';
  if (share < 0.4) return 'идёт';
  if (share < 0.75) return 'перевалило за середину';
  return 'близко к концу';
}

function leftOf(rules: Rules, city: City, front: Front, day: number, idle: boolean): Span | null {
  if (idle || front.capacity <= 0) return null;
  const left = workDaysLeft(rules, city, front, progressAt(front, day), day);
  return left == null ? null : span(rules, left);
}

function span(rules: Rules, days: number): Span {
  return { game: spanBand(days), real: realWaitLabel(days, rules) };
}

function kindOf(city: City, front: Front): string {
  if (front.plus) return deadlineOf(city, front) != null ? 'удобный случай со сроком' : 'удобный случай';
  return FORM_WORDS[front.form];
}

/**
 * Летопись для игрока: события города. Записи наказа (кого жрец поставил, какое поручение взяли,
 * какое условие погасло) — служебные строки для жреца и утренней сводки, а не летопись: кто что
 * сдерживает, видно на карточках.
 */
function letopis(city: City) {
  return city.chronicle.filter((c) => c.source !== 'steward');
}

function latestAbout(city: City, frontId: string): { date: string; text: string } | null {
  const entry = [...letopis(city)].reverse().find((c) => c.frontId === frontId);
  return entry ? { date: gameDate(entry.day).label, text: entry.text } : null;
}

function storyView(rules: Rules, city: City, front: Front, day: number): StoryView {
  const lead = leadOf(city, front.id);
  const officer = lead ? officerOf(city, lead) : null;
  const working = Boolean(lead && !lead.paused && !lead.hold);
  const left = working && front.capacity > 0 ? workDaysLeft(rules, city, front, progressAt(front, day), day) : null;
  const deadline = deadlineOf(city, front);
  const toDeadline = deadline != null ? Math.max(0, deadline - day) : front.deadlineDay != null ? daysLeft(front, day) : null;
  const visible = new Map(visibleObjects(city).map((o) => [o.id, o]));
  const touchIds = [...new Set([...front.footprint.map((f) => f.objectId), ...front.refs, ...(front.livesOn ? [front.livesOn] : [])])];
  return {
    id: front.id,
    title: front.title || frontGist(front),
    kind: kindOf(city, front),
    description: front.description,
    lead: officer ? { officer: `${officer.title} ${officer.name}`, order: lead?.hold ? null : lead?.text || null, holding: Boolean(lead?.hold) } : null,
    mine: Boolean(lead && !lead.hold) || front.origin === 'player' || front.origin === 'deed',
    stage: working ? stageWords(front, day) : null,
    work: left != null ? span(rules, left) : null,
    deadline: toDeadline != null ? span(rules, toDeadline) : null,
    late: left != null && toDeadline != null && left > toDeadline,
    touches: touchIds.flatMap((id) => {
      const o = visible.get(id);
      return o ? [{ id: o.id, name: o.name }] : [];
    }),
    latest: latestAbout(city, front.id),
    history: letopis(city)
      .filter((c) => c.frontId === front.id)
      .map((c) => ({ date: gameDate(c.day).label, text: c.text })),
  };
}

function placeView(city: City, o: WorldObject, names: Map<string, string>): PlaceView {
  const stories = activeFronts(city)
    .filter((f) => f.footprint.some((e) => e.objectId === o.id) || f.refs.includes(o.id) || f.livesOn === o.id)
    .map(titleOf);
  return {
    id: o.id,
    name: o.name,
    description: o.description,
    out: o.out ? o.out.cause : null,
    inside: o.parentId ? (names.get(o.parentId) ?? null) : null,
    memory: (o.log ?? []).map((l) => ({ date: gameDate(l.day).label, text: l.text })),
    stories,
  };
}

function stewardWords(city: City): string | null {
  return city.steward?.text?.trim() || null;
}

export function miniappView(rules: Rules, city: City, day: number): MiniappView {
  const assignments = activeAssignments(city);
  const visible = visibleObjects(city);
  const names = new Map(visible.map((o) => [o.id, o.name]));
  const postIds = new Set([city.priest.objectId, ...city.officers.map((o) => o.objectId)].filter((x): x is string => Boolean(x)));
  const minute = city.dayClock?.told ? localMinute(rules, city.dayClock, day) : null;
  const faith = faithOf(city);

  const officers: PersonView[] = city.officers.map((o) => {
    const a = assignments.find((x) => x.id === o.assignmentId);
    const front = a ? city.fronts.find((f) => f.id === a.frontId) : null;
    return {
      id: o.objectId ?? null,
      role: o.title,
      name: o.name,
      about: o.nature,
      charge: officeDef(rules, o.office).focus,
      busy: front ? (a?.hold ? `присматривает за бедой, пока ты не скажешь, как быть: ${titleOf(front)}` : titleOf(front)) : null,
      work: front
        ? {
            storyId: front.id,
            title: titleOf(front),
            watching: Boolean(a?.hold),
            stage: a?.hold ? null : stageWords(front, day),
            left: leftOf(rules, city, front, day, Boolean(a?.hold || a?.paused)),
          }
        : null,
      later: (city.queue ?? []).filter((q) => q.office === o.office).map((q) => q.task),
    };
  });

  return {
    city: {
      name: city.name,
      patron: city.patronName,
      date: gameDate(day).label,
      localTime: minute == null ? null : `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(Math.floor(minute % 60)).padStart(2, '0')}`,
      night: Boolean(city.night),
      description: city.description,
    },
    mana: { name: rules.mana.name, value: manaShown(city), max: rules.mana.max, about: rules.mana.about },
    faith: { name: rules.faith.name, word: statEpithet(rules, faith), about: rules.faith.about },
    stats: rules.stats.map((def) => {
      const v = city.stats[def.id];
      const keys = Object.keys(def.scale).map(Number).sort((a, b) => a - b);
      const key = keys.filter((k) => k <= v).pop();
      return { id: def.id, name: def.name, value: Math.round(v), max: 100, word: statEpithet(rules, v), hint: key != null ? (def.scale[String(key)] ?? '') : '', about: def.about };
    }),
    stories: activeFronts(city).map((f) => storyView(rules, city, f, day)),
    plans: city.projects
      // Замысел из одного шага — это просто история: его видно в историях. Завершённое уходит в прошлое.
      .filter((p) => p.status === 'waiting' || (p.status === 'running' && p.stages.length > 1))
      .map((p) => ({
        id: p.id,
        title: p.title,
        goal: p.goal,
        state: p.status === 'running' ? 'идёт' : 'ждёт слова',
        steps: p.stages.map((s, i) => ({ title: s.title, state: p.status === 'done' || i < p.stageIndex ? 'done' : i === p.stageIndex ? 'now' : 'next' })),
      })),
    later: (city.queue ?? []).map((q) => {
      const officer = q.office ? city.officers.find((o) => o.office === q.office) : null;
      return { who: officer ? `${officer.title} ${officer.name}` : 'кто первым освободится', task: q.task, when: q.condition?.text ?? null };
    }),
    steward: stewardWords(city),
    priest: { id: city.priest.objectId ?? null, role: city.priest.gender === 'female' ? 'Верховная жрица' : 'Верховный жрец', name: city.priest.name, about: city.priest.nature, busy: null },
    officers,
    island: GROUPS.map(({ group, types }) => ({
      group,
      items: visible
        .filter((o) => types.includes(o.type) && !o.temporary && !postIds.has(o.id) && !POSTS.has(o.id))
        .map((o) => placeView(city, o, names)),
    })).filter((g) => g.items.length),
    // Сам город — это круг улиц на карте, а не точка на нём.
    map: mapLayout(city, visible.filter((o) => o.name !== city.name)).map((p) => {
      const o = visible.find((x) => x.id === p.id)!;
      const busy = activeFronts(city).some((f) => f.footprint.some((e) => e.objectId === o.id) || f.refs.includes(o.id) || f.livesOn === o.id);
      return { ...p, name: o.name, type: o.type, busy, out: Boolean(o.out) };
    }),
    chronicle: [...letopis(city)].reverse().map((c) => ({ date: gameDate(c.day).label, text: c.text })),
    past: city.fronts
      .filter((f) => f.status !== 'active')
      .sort((a, b) => (b.resolvedDay ?? 0) - (a.resolvedDay ?? 0))
      .map((f) => ({ id: f.id, title: titleOf(f), date: gameDate(f.resolvedDay ?? f.createdDay).label, outcome: latestAbout(city, f.id)?.text ?? null })),
  };
}
