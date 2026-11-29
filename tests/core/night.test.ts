import { describe, expect, test } from 'vitest';
import { bareTime, dayClockAt, dayClockFromLocal, isNight, localMinute, nextBoundary, parseLocalTime } from '../../src/core/world/night.js';
import { realRules } from '../helpers/fixtures.js';

const r = realRules();

describe('ночь игрока', () => {
  test('игровой день — четыре реальные минуты: местный час идёт от названного', () => {
    const clock = dayClockFromLocal(100, 22, 0);
    expect(localMinute(r, clock, 100)).toBe(22 * 60);
    // Через 15 игровых дней — час спустя.
    expect(localMinute(r, clock, 115)).toBe(23 * 60);
    expect(isNight(r, clock, 114)).toBe(false);
    expect(isNight(r, clock, 115)).toBe(true);
    // Ночь до восьми утра: девять часов — 135 игровых дней.
    expect(nextBoundary(r, clock, 115)).toBe(115 + 135);
    expect(isNight(r, clock, 115 + 135)).toBe(false);
    // Сутки спустя снова 22:00.
    expect(localMinute(r, clock, 100 + 360)).toBe(22 * 60);
  });

  test('пояс по умолчанию: реальный момент плюс смещение', () => {
    const clock = dayClockAt(5, Date.UTC(2026, 10, 1, 20, 30), 3, false);
    expect(clock).toEqual({ day: 5, minute: 23 * 60 + 30, told: false });
  });

  test('время из слов игрока', () => {
    expect(parseLocalTime('у меня 14:30')).toEqual({ hour: 14, minute: 30 });
    expect(parseLocalTime('9.05 утра')).toEqual({ hour: 9, minute: 5 });
    expect(parseLocalTime('сейчас 23 часа')).toEqual({ hour: 23, minute: 0 });
    expect(parseLocalTime('пусть будет город у моря')).toBeNull();
    expect(bareTime(' 7:45 ')).toEqual({ hour: 7, minute: 45 });
    expect(bareTime('в 7:45 пусть маршал выйдет')).toBeNull();
  });
});

describe('час игрока на генезисе', () => {
  test('пока город поднимается, игрок называет свой час: черновик его помнит', async () => {
    const { stand } = await import('../helpers/game.js');
    const { onboardingMessage } = await import('../../src/flows/onboarding.js');
    const s = await stand();
    await s.deps.storage.saveDraft({ ownerId: 'u1', messages: [], seed: null, status: 'generating', revision: 0 });
    const reply = await onboardingMessage(s.deps, { ownerId: 'u1', text: 'у меня сейчас 21:15' });
    expect(reply).toMatchObject({ kind: 'busy' });
    expect(reply.kind === 'busy' && reply.text).toContain('21:15');
    expect((await s.deps.storage.getDraft('u1'))?.dayClock).toEqual({ day: 0, minute: 21 * 60 + 15, told: true });
    expect(await onboardingMessage(s.deps, { ownerId: 'u1', text: 'ну что там?' })).toMatchObject({ kind: 'busy', text: 'Город ещё поднимается. Жрец напишет, когда всё будет готово.' });
  });
});

test('час внутри реплики: ровно одно время ЧЧ:ММ', async () => {
  const { timeIn } = await import('../../src/core/world/night.js');
  expect(timeIn('Слышу. Сейчас у меня 19:40.')).toEqual({ hour: 19, minute: 40 });
  expect(timeIn('Встреча в 9:05, потом решим')).toEqual({ hour: 9, minute: 5 });
  expect(timeIn('с 10:00 до 12:00')).toBeNull();
  expect(timeIn('построй три башни')).toBeNull();
});
