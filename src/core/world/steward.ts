/**
 * Наказ жрецу: что делать с бедой, на которую покровитель не ответил. Покровитель задаёт наказ
 * словами, жрец переводит их в режим и срок ожидания. Решает код: какая беда, кто из свободных
 * сановников и каким из здравых способов. Модель здесь не нужна.
 *
 * Сановник, которого жрец ставит сам, беду не решает, а сдерживает (hold): её срок идёт медленнее,
 * решать — слово покровителя. Так город не теряется, пока игрок спит, и не тратится ни одного вызова модели.
 * Ночью жрец ставит сразу (night). С «не беспокоить по пустякам» (quiet) мелкие истории
 * (масштаб situation) жрец решает целиком сам и молча.
 */

import type { City, Front, Officer, StewardOrder } from '../city.js';
import { STEWARD_WAITS, type Rules, type StewardWait } from '../rules.js';
import { leadOf } from './assignments.js';
import { officerFit } from './numbers.js';

export type FullStewardOrder = StewardOrder & { night: boolean; quiet: boolean };

export function stewardOrder(rules: Rules, city: Pick<City, 'steward'>): FullStewardOrder {
  const base = city.steward ?? { mode: rules.fronts.steward.mode, wait: rules.fronts.steward.wait, spare: [], text: '' };
  return { ...base, night: base.night ?? rules.fronts.steward.night, quiet: base.quiet ?? rules.fronts.steward.quiet };
}

/** Мелочь, которую при «не беспокоить по пустякам» жрец решает сам: история масштаба situation. */
export function isTrifle(front: Pick<Front, 'origin' | 'scale'>): boolean {
  return front.origin === 'story' && front.scale === 'situation';
}

export function isStewardWait(value: string): value is StewardWait {
  return (STEWARD_WAITS as readonly string[]).includes(value);
}

/** Беды без ведущего, самая срочная первой. */
export function unattendedTroubles(city: Pick<City, 'fronts' | 'assignments'>): Front[] {
  return city.fronts
    .filter((f) => f.status === 'active' && !f.plus && (f.form === 'threat' || f.form === 'tension') && f.origin !== 'player' && f.capacity > 0 && !leadOf(city, f.id))
    .sort((a, b) => (a.deadlineDay ?? Infinity) - (b.deadlineDay ?? Infinity) || a.createdDay - b.createdDay);
}

export interface StewardPick {
  front: Front;
  officer: Officer;
  /** Способ, которым сановник берётся за беду. */
  move: string;
  /** Только сдерживать (обычно) или решить целиком (мелочь при quiet). */
  hold: boolean;
}

/** Мелочи без ведущего, которые жрец при quiet решает сам: беды и удобные случаи. */
function trifles(city: Pick<City, 'fronts' | 'assignments'>): Front[] {
  return city.fronts
    .filter((f) => f.status === 'active' && f.form !== 'clock' && f.capacity > 0 && isTrifle(f) && !leadOf(city, f.id))
    .sort((a, b) => (a.deadlineDay ?? Infinity) - (b.deadlineDay ?? Infinity) || a.createdDay - b.createdDay);
}

/**
 * Кого и на какую беду жрец поставит сам в этот день; null — ждать или некого.
 * `night` — у игрока ночь: по наказу night жрец не ждёт его слова.
 */
export function stewardPick(
  rules: Rules,
  city: Pick<City, 'fronts' | 'assignments' | 'officers' | 'stats' | 'steward'>,
  day: number,
  night = false,
): StewardPick | null {
  const order = stewardOrder(rules, city);
  const free = city.officers.filter((o) => !o.assignmentId && !order.spare.includes(o.office));
  if (!free.length) return null;
  const best = (front: Front) => [...free].sort((a, b) => officerFit(rules, city, b, front.profile) - officerFit(rules, city, a, front.profile))[0]!;
  const moveOf = (front: Front) => front.key?.moves?.[0] ?? front.description;
  if (order.quiet) {
    const trifle = trifles(city)[0];
    if (trifle) return { front: trifle, officer: best(trifle), move: moveOf(trifle), hold: false };
  }
  const wait = night && order.night ? 0 : order.mode === 'report' ? Infinity : order.mode === 'act' ? 0 : rules.fronts.steward.waitDays[order.wait];
  // Беда ждёт слова покровителя с начала или с последнего этапа, который сановник довёл и вернулся.
  const front = unattendedTroubles(city).find((f) => (f.waitingSince ?? f.createdDay) + wait <= day);
  if (!front) return null;
  return { front, officer: best(front), move: moveOf(front), hold: true };
}
