/**
 * Ночь игрока. Игровой год — реальные сутки, поэтому местное время игрока — чистая функция
 * игрового дня: от дня, когда он назвал свой час, оно идёт по minutesPerGameDay за день.
 * Ночью сроки бед идут медленнее (time.night.clockFactor), новых историй не сажают,
 * вести копятся до утра.
 */

import type { City, DayClock } from '../city.js';
import type { Rules } from '../rules.js';
import { DAYS_PER_YEAR } from '../time.js';

const DAY_MINUTES = 24 * 60;

/** Сколько реальных минут длится игровой день. */
export function minutesPerGameDay(rules: Pick<Rules, 'time'>): number {
  return (rules.time.realHoursPerYear * 60) / DAYS_PER_YEAR;
}

/** Местное время игрока (минуты от полуночи) в игровой день `day`. */
export function localMinute(rules: Pick<Rules, 'time'>, clock: DayClock, day: number): number {
  const m = clock.minute + (day - clock.day) * minutesPerGameDay(rules);
  return ((m % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
}

function inNight(rules: Pick<Rules, 'time'>, minute: number): boolean {
  const from = rules.time.night.fromHour * 60;
  const to = rules.time.night.toHour * 60;
  return from <= to ? minute >= from && minute < to : minute >= from || minute < to;
}

export function isNight(rules: Pick<Rules, 'time'>, clock: DayClock | null | undefined, day: number): boolean {
  return Boolean(clock) && inNight(rules, localMinute(rules, clock!, day));
}

/** Первый игровой день после `day`, когда ночь начинается или кончается. */
export function nextBoundary(rules: Pick<Rules, 'time'>, clock: DayClock, day: number): number {
  const now = isNight(rules, clock, day);
  const step = minutesPerGameDay(rules);
  // Граница не дальше суток: игровых дней в реальных сутках столько, сколько в году.
  const limit = Math.ceil(DAY_MINUTES / step) + 1;
  for (let d = Math.floor(day) + 1; d <= day + limit; d++) if (isNight(rules, clock, d) !== now) return d;
  return Math.floor(day) + limit;
}

/** Часы игрока по реальному моменту и смещению пояса в часах. */
export function dayClockAt(day: number, nowMs: number, offsetHours: number, told: boolean): DayClock {
  const utc = Math.floor(nowMs / 60000) % DAY_MINUTES;
  const minute = (((utc + Math.round(offsetHours * 60)) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return { day, minute, told };
}

/** Часы игрока по названному им местному времени. */
export function dayClockFromLocal(day: number, hour: number, minute: number): DayClock {
  return { day, minute: (hour * 60 + minute) % DAY_MINUTES, told: true };
}

/** Местное время словами «ЧЧ:ММ» из текста игрока; нет времени — null. */
export function parseLocalTime(text: string): { hour: number; minute: number } | null {
  const m = /(?:^|[^\d])([01]?\d|2[0-3])\s*[:.ч]\s*([0-5]\d)(?!\d)/.exec(text) ?? /(?:^|[^\d])([01]?\d|2[0-3])\s*(?:час|ч\b)/i.exec(text);
  if (!m) return null;
  return { hour: Number(m[1]), minute: m[2] && /^\d+$/.test(m[2]) ? Number(m[2]) : 0 };
}

export function nightOf(rules: Pick<Rules, 'time'>, city: Pick<City, 'dayClock'>, day: number): boolean {
  return isNight(rules, city.dayClock, day);
}

/** Сообщение — только время «ЧЧ:ММ», ответ на вопрос о местном часе. */
export function bareTime(text: string): { hour: number; minute: number } | null {
  const m = /^\s*([01]?\d|2[0-3])\s*[:.]\s*([0-5]\d)\s*$/.exec(text);
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null;
}

/** Час внутри реплики («сейчас у меня 19:40»): ровно одно время вида ЧЧ:ММ. */
export function timeIn(text: string): { hour: number; minute: number } | null {
  const all = [...text.matchAll(/(?<![\d:.])([01]?\d|2[0-3])\s*:\s*([0-5]\d)(?![\d:])/g)];
  return all.length === 1 ? { hour: Number(all[0]![1]), minute: Number(all[0]![2]) } : null;
}

/** Ответ на названный час. `priest` — когда отвечает сам жрец: он говорит о себе в первом лице. */
export function localTimeWords(t: { hour: number; minute: number }, priest?: { gender: 'male' | 'female' } | null): string {
  const hh = String(t.hour).padStart(2, '0');
  const mm = String(t.minute).padStart(2, '0');
  if (priest) return `Запомнил${priest.gender === 'female' ? 'а' : ''}: у тебя сейчас ${hh}:${mm}. Ночью по твоему времени город живёт тише, а утром я расскажу, что было.`;
  return `Запомнил: у тебя сейчас ${hh}:${mm}. Ночью по твоему времени город живёт тише, а утром жрец расскажет, что было.`;
}

/**
 * Сколько дней ещё идти работе, если ночи впереди замедляют её в clockFactor раз.
 * `ratePerDay` — нынешний ход (ночью он уже замедлен). Пусто, когда работа стоит.
 */
export function workDaysLeft(
  rules: Pick<Rules, 'time'>,
  city: Pick<City, 'dayClock' | 'night'>,
  front: { capacity: number; ratePerDay: number },
  progress: number,
  day: number,
): number | null {
  if (!(front.ratePerDay > 0)) return null;
  const f = rules.time.night.clockFactor;
  const base = front.ratePerDay / (city.night ? f : 1);
  let left = front.capacity - progress;
  if (left <= 0) return 0;
  if (!city.dayClock) return Math.ceil(left / base);
  const limit = DAYS_PER_YEAR * 20;
  for (let d = 0; d < limit; d++) {
    left -= base * (isNight(rules, city.dayClock, day + d) ? f : 1);
    if (left <= 1e-9) return d + 1;
  }
  return limit;
}
