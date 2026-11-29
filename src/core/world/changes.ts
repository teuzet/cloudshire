/**
 * Перемены состояния города — «дифф», который код собирает за одно событие.
 * Летописец оформляет его в запись хроники, эхо и обновление ищут по нему задетое.
 */

import { STAT_IDS, type FrontForm, type HoldEffect, type ObjectType, type Rules, type StatMap } from '../rules.js';
import { magnitude } from './numbers.js';

export type Change =
  | {
      kind: 'object_created';
      objectId: string;
      name: string;
      type: ObjectType;
      points: StatMap;
      temporary: boolean;
      hidden: boolean;
      /** Объект истории: мог стоять в городе давно, а мог появиться сейчас — это скажет его описание. */
      story?: boolean;
    }
  | { kind: 'object_changed'; objectId: string; name: string; delta: StatMap; description: string | null }
  | { kind: 'object_removed'; objectId: string; name: string; points: StatMap; hidden: boolean }
  /** Объект выбыл: остался в городе, но ничего не даёт. */
  | { kind: 'object_out'; objectId: string; name: string; delta: StatMap }
  /** Выбывший объект вернулся к жизни. */
  | { kind: 'object_back'; objectId: string; name: string; delta: StatMap; description: string | null; /** Ушедшая сторона пришла назад, а не починена. */ returned?: boolean; /** До известного, но недоступного добрались впервые. */ reached?: boolean }
  | { kind: 'object_revealed'; objectId: string; name: string; description?: string; /** Узнали, но город до него не добрался: что не пускает. */ unreached?: string }
  /** Объект перенесли: теперь он находится в другом месте и уходит только вместе с ним. */
  | { kind: 'object_moved'; objectId: string; name: string; from: string | null; to: string | null }
  | { kind: 'fact'; text: string }
  | { kind: 'linked'; a: string; b: string; names: [string, string] }
  | { kind: 'stats'; points: Partial<StatMap> }
  | { kind: 'front_opened'; frontId: string; title: string; form: FrontForm; plus: boolean }
  /**
   * Не стало того, на чём это держалось (cause): gone — беда отпала сама, cut — дело или поиск оборвались.
   * solved — причину устранило то, что сделал город (cause).
   */
  | { kind: 'front_closed'; frontId: string; title: string; outcome: 'done' | 'averted' | 'failed' | 'cancelled' | 'expired' | 'gone' | 'cut' | 'solved'; cause?: string }
  /** Объект стал якорем: пока он цел, фронт идёт иначе. motion — что у фронта держат: срок или работу. */
  | { kind: 'front_held'; frontId: string; title: string; objectId: string; name: string; effect: HoldEffect; motion: 'clock' | 'work' }
  /** Якорь пал: фронт идёт как прежде. */
  | { kind: 'front_freed'; frontId: string; title: string; objectId: string; name: string; effect: HoldEffect; motion: 'clock' | 'work' }
  | { kind: 'front_moved'; frontId: string; title: string; how: 'rollback' | 'pushed' | 'eased' | 'frozen' | 'slowed' | 'helped' | 'cleared' | 'setback' | 'burst' };

const TYPE_WORDS: Record<ObjectType, string> = {
  building: 'здание',
  structure: 'большое сооружение',
  landmark: 'достопримечательность',
  district: 'квартал',
  settlement: 'поселение',
  site: 'место',
  object: 'вещь',
  resource: 'запас',
  organization: 'учреждение',
  community: 'группа людей',
  person: 'человек',
  practice: 'обычай',
  capability: 'умение',
  policy: 'закон',
  threat: 'опасность',
  mystery: 'тайна',
};

function strength(abs: number): string {
  if (abs < 1.5) return 'чуть';
  if (abs < 4) return 'заметно';
  if (abs < 9) return 'сильно';
  return 'резко';
}

/** Где сдвиг стата виден в жизни города. Названия показателей в тексты не идут; что именно задето, видно из события. */
const LIFE_WORDS: Record<(typeof STAT_IDS)[number], string> = {
  prosperity: 'хлеб, ремесло, торговля, запасы',
  security: 'стража, стены, порядок на улицах',
  knowledge: 'учёность, лечение, дозор, разведка',
  influence: 'люди, дома, слухи, умение договориться',
};

/** Сдвиг статов словами о жизни: агенты и игрок не видят ни чисел, ни названий показателей. */
export function statShiftWords(_rules: Pick<Rules, 'stats'>, delta: Partial<StatMap>): string {
  const parts: string[] = [];
  for (const id of STAT_IDS) {
    const v = Number(delta[id]) || 0;
    if (Math.abs(v) < 0.5) continue;
    parts.push(`${strength(Math.abs(v))} ${v > 0 ? 'лучше' : 'хуже'} то одно, чего коснулось событие, среди: ${LIFE_WORDS[id]}`);
  }
  return parts.join('; ');
}

export const FORM_WORDS: Record<FrontForm, string> = {
  deed: 'дело',
  tension: 'растущее напряжение',
  threat: 'угроза со сроком',
  clock: 'отложенная перемена',
  find: 'поиск',
};

/** Как началось, словами мира: летописец и глашатай видят события, а не устройство игры. */
const OPENED_WORDS: Record<FrontForm, string> = {
  deed: 'это предстоит сделать',
  tension: 'растёт недовольство',
  threat: 'надвигается беда',
  clock: 'скоро это случится',
  find: 'предстоит разузнать',
};

const CLOSED_WORDS = {
  done: 'Сделано',
  averted: 'Обошлось',
  failed: 'Случилось',
  cancelled: 'Брошено',
  expired: 'Упущено',
  gone: 'Отпало само',
  cut: 'Оборвалось',
  solved: 'Больше не грозит',
} as const;

type HeldWords = Record<HoldEffect, (title: string, name: string) => string>;

/** Якорь встал, словами мира: что теперь иначе и благодаря чему. */
export const HELD_WORDS: Record<'clock' | 'work', HeldWords> = {
  clock: {
    stop: (t, n) => `Пока есть ${n}, остановлено: «${t}»`,
    slow: (t, n) => `Пока есть ${n}, медленнее надвигается: «${t}»`,
    hurry: (t, n) => `Пока есть ${n}, быстрее надвигается: «${t}»`,
    riskier: (t, n) => `Пока есть ${n}, опаснее стало: «${t}»`,
    safer: (t, n) => `Пока есть ${n}, спокойнее стало: «${t}»`,
    outcome: (t, n) => `Пока есть ${n}, слабее ударит: «${t}»`,
  },
  work: {
    stop: (t, n) => `Пока есть ${n}, стоит работа: «${t}»`,
    slow: (t, n) => `Пока есть ${n}, медленнее идёт работа: «${t}»`,
    hurry: (t, n) => `Пока есть ${n}, быстрее идёт работа: «${t}»`,
    riskier: (t, n) => `Пока есть ${n}, опаснее работа: «${t}»`,
    safer: (t, n) => `Пока есть ${n}, безопаснее работа: «${t}»`,
    outcome: (t, n) => `Пока есть ${n}, иначе кончится: «${t}»`,
  },
};

/** Якорь пал, словами мира. */
function freedWords(c: Extract<Change, { kind: 'front_freed' }>): string {
  if (c.effect === 'stop') return c.motion === 'clock' ? `Опоры больше нет: ${c.name}. Снова надвигается: «${c.title}»` : `Опоры больше нет: ${c.name}. Снова идёт: «${c.title}»`;
  return `Опоры больше нет: ${c.name}. Идёт как прежде: «${c.title}»`;
}

const MOVED_WORDS: Record<Extract<Change, { kind: 'front_moved' }>['how'], (t: string) => string> = {
  rollback: (t) => `Отброшено назад: «${t}»`,
  pushed: (t) => `Сильно продвинулось: «${t}»`,
  eased: (t) => `«${t}» ещё не позади`,
  frozen: (t) => `Встало, пока опасность рядом: «${t}»`,
  slowed: (t) => `Медленнее идёт из-за помехи: «${t}»`,
  helped: (t) => `Быстрее пошло: «${t}»`,
  cleared: (t) => `Помеху убрали, дальше идёт: «${t}»`,
  setback: (t) => `Часть сделанного потеряна: «${t}»`,
  burst: (t) => `«${t}» дошло до прямой угрозы городу`,
};

/** Перемены словами для Летописца. Скрытое в список не попадает. */
export function describeChanges(rules: Pick<Rules, 'stats'>, changes: readonly Change[]): string[] {
  const out: string[] = [];
  for (const c of changes) {
    switch (c.kind) {
      case 'object_created': {
        if (c.hidden) break;
        // Чем новое полезно или вредно, говорит его описание; строка о жизни города тут только
        // повторяла бы сферу словами показателя («укрепило учёность и дозор»).
        const shift = c.points && Object.values(c.points).some((v) => Number(v) < -0.5) ? statShiftWords(rules, c.points) : '';
        const head = c.temporary ? null : c.story ? 'В событии' : 'Появилось';
        // Объект истории описан в самом событии; слово типа («группа людей» о стае ворон) только сбивает.
        const kind = c.story ? '' : ` (${TYPE_WORDS[c.type]})`;
        out.push(head ? `${head}: ${c.name}${kind}${shift ? `. В жизни города: ${shift}` : ''}` : `Там, где идёт работа: ${c.name}`);
        break;
      }
      case 'object_changed': {
        const shift = statShiftWords(rules, c.delta);
        out.push(`Изменилось: ${c.name}${c.description ? `. Теперь: ${c.description}` : ''}${shift ? `. В жизни города: ${shift}` : ''}`);
        break;
      }
      case 'object_out': {
        const shift = statShiftWords(rules, c.delta);
        out.push(`Больше не служит городу, но ещё может быть возвращено: ${c.name}${shift ? `. В жизни города: ${shift}` : ''}`);
        break;
      }
      case 'object_back': {
        const shift = statShiftWords(rules, c.delta);
        out.push(`${c.reached ? 'Город добрался до того, о чём знал, и теперь оно служит ему' : c.returned ? 'Снова в городе, после того как ушло' : 'Снова служит городу'}: ${c.name}${c.description ? `. Теперь: ${c.description}` : ''}${shift ? `. В жизни города: ${shift}` : ''}`);
        break;
      }
      case 'object_removed': {
        if (c.hidden) break;
        const shift = statShiftWords(rules, negate(c.points));
        out.push(`Исчезло: ${c.name}${shift ? `. В жизни города: ${shift}` : ''}`);
        break;
      }
      case 'object_revealed':
        out.push(
          c.unreached
            ? `Стало известно, что есть: ${c.name}${c.description ? ` — ${c.description}` : ''}. Город до него ещё не добрался: оно ${c.unreached}`
            : `Открылось: ${c.name}${c.description ? ` — ${c.description}` : ''}`,
        );
        break;
      case 'object_moved':
        out.push(`Перенесено: ${c.name}.${c.from ? ` Больше не находится здесь: ${c.from}.` : ''}${c.to ? ` Теперь находится здесь: ${c.to}.` : ''}`.replace(/\.$/, ''));
        break;
      case 'fact':
        out.push(`Стало известно: ${c.text}`);
        break;
      case 'linked':
        out.push(`Теперь связаны: ${c.names[0]} и ${c.names[1]}`);
        break;
      case 'stats': {
        const shift = statShiftWords(rules, c.points);
        if (shift) out.push(`В жизни города: ${shift}`);
        break;
      }
      case 'front_opened':
        out.push(
          c.plus
            ? `Выпал случай: «${c.title}». Если никто не возьмётся вовремя, он уйдёт`
            : `Началось: «${c.title}» — ${OPENED_WORDS[c.form]}`,
        );
        break;
      case 'front_closed':
        out.push(`${CLOSED_WORDS[c.outcome]}: «${c.title}»${c.cause ? `. ${c.outcome === 'solved' ? 'Причину устранило' : 'Не стало того, на чём это держалось'}: ${c.cause}` : ''}`);
        break;
      case 'front_held':
        out.push(HELD_WORDS[c.motion][c.effect](c.title, c.name));
        break;
      case 'front_freed':
        out.push(freedWords(c));
        break;
      case 'front_moved':
        out.push(MOVED_WORDS[c.how](c.title));
        break;
    }
  }
  return out;
}

function negate(points: StatMap): StatMap {
  return { prosperity: -points.prosperity, security: -points.security, knowledge: -points.knowledge, influence: -points.influence };
}

/** Объекты, чей вклад или существование изменились: от них идут эхо и обновление. */
export function changedObjectIds(changes: readonly Change[]): string[] {
  const ids = new Set<string>();
  for (const c of changes) {
    if (c.kind === 'object_created' && !c.temporary) ids.add(c.objectId);
    if (c.kind === 'object_changed' && (magnitude(c.delta) > 0 || c.description)) ids.add(c.objectId);
    if (c.kind === 'object_removed' || c.kind === 'object_out' || c.kind === 'object_back') ids.add(c.objectId);
    if (c.kind === 'object_revealed' || c.kind === 'object_moved') ids.add(c.objectId);
  }
  return [...ids];
}

/** Фронты, у которых изменились условия: якорь встал или пал. От них обновляются они сами и их соседи. */
export function changedFrontIds(changes: readonly Change[]): string[] {
  const ids = new Set<string>();
  for (const c of changes) if (c.kind === 'front_held' || c.kind === 'front_freed') ids.add(c.frontId);
  return [...ids];
}

/** Есть ли в переменах то, что обязано попасть в хронику. */
export function isNotable(changes: readonly Change[]): boolean {
  return changes.some((c) => !(c.kind === 'object_created' && c.hidden) && !(c.kind === 'object_removed' && c.hidden));
}
