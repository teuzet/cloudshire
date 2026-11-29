import { describe, expect, test } from 'vitest';
import { toolReply } from '../../src/adapters/llm/fake.js';
import { priestTurnBlock } from '../../src/agents/priest/run.js';
import type { City, Front } from '../../src/core/city.js';
import { leadOf } from '../../src/core/world/assignments.js';
import { buildSide, type EventDress } from '../../src/core/world/complications.js';
import { createFront } from '../../src/core/world/fronts.js';
import { dayClockFromLocal } from '../../src/core/world/night.js';
import { createObject } from '../../src/core/world/objects.js';
import { recomputeStats } from '../../src/core/world/stats.js';
import { today } from '../../src/flows/context.js';
import { processDue } from '../../src/flows/day.js';
import { morningNews } from '../../src/flows/chronicle.js';
import { addFront, refreshAllFronts } from '../../src/flows/fronts.js';
import { storyCount } from '../../src/flows/seeding.js';
import { playerWill } from '../../src/flows/will.js';
import { blankCity, realRules, rng } from '../helpers/fixtures.js';
import { lastUser, stand } from '../helpers/game.js';

const zero = { prosperity: 0, security: 0, knowledge: 0, influence: 0 };
const dress: EventDress = { title: 'Ропот квартала', description: 'Жители недовольны.', outburst: 'Квартал перекроет подвоз.', newObject: null };

type Stand = Awaited<ReturnType<typeof stand>> & { city: City };

/** Город с ночью игрока: в день 0 у него 22:00, ночь с 23:00 (день 15) до 8:00 (день 150). */
async function town(): Promise<Stand> {
  const s = await stand();
  s.deps.rules = realRules();
  const city = blankCity();
  city.objects.push(createObject(s.r, { id: 'tower', type: 'structure', name: 'Сторожевая башня', description: 'Башня на стене.', statEffect: { security: 5 }, day: 0 }));
  recomputeStats(city, s.r);
  city.dayClock = dayClockFromLocal(0, 22, 0);
  return { ...s, city };
}

async function at(s: Stand, day: number) {
  const world = (await s.deps.storage.getWorld())!;
  s.passDays(Math.max(0, day - today(s.deps, world)));
  return processDue(s.deps, world, s.city);
}

function trouble(s: Stand, day: number): Front {
  const tower = s.city.objects.find((o) => o.id === 'tower')!;
  const built = buildSide(s.deps.rules, s.city, { shape: 'tension', origin: 'complication', target: tower, newPoints: zero, dress, key: { moves: ['Поставить дозор у башни'], twist: null }, dynamicId: null, id: `tns${day}`, day, rng: rng(2) });
  return addFront(s.deps, s.city, built, day);
}

describe('наказ: сдержать беду, ночь и пустяки', () => {
  test('утренняя сводка: события пунктами, развязка первой, кого жрец поставил — строкой в конце', async () => {
    const s = await town();
    s.city.chronicle.push(
      { id: 'c1', day: 20, text: 'У ворот сменили караул.', source: 'milestone', frontId: null },
      { id: 'c2', day: 21, text: 'Маршал по наказу встал сдерживать беду до слова покровителя: ропот квартала. Беда идёт медленнее.', source: 'steward', frontId: null },
      { id: 'c3', day: 22, text: 'Пожар на складе потушен.', source: 'completion', frontId: null },
    );
    s.city.nightNews = ['c1', 'c2', 'c3'];
    const msg = await morningNews(s.deps, s.city, 150);
    expect(msg?.kind).toBe('news');
    const user = lastUser(s.llm.callsTo('herald')[0]!);
    expect(user).toContain('Повод: утро');
    expect(user.indexOf('Событие 1, отдельное от прочих: Пожар на складе потушен.')).toBeGreaterThan(-1);
    expect(user).toContain('Событие 2, отдельное от прочих: У ворот сменили караул.');
    expect(user).toContain('Кого жрец поставил ночью: Маршал по наказу встал сдерживать беду до слова покровителя: ропот квартала.');
    expect(user).not.toContain('Беда идёт медленнее');
  });

  test('ночью жрец ставит сановника сдерживать сразу: беда идёт медленнее, вести копятся до утренней', async () => {
    const s = await town();
    s.city.steward = { mode: 'wait', wait: 'season', spare: [], text: 'жди сезон' };
    const tension = trouble(s, 0);
    const left = tension.deadlineDay!;
    await at(s, 1);
    expect(leadOf(s.city, tension.id)).toBeNull();
    // Днём жрец ждал бы сезон, но с 23:00 (день 15) у покровителя ночь — ставит сразу.
    await at(s, 14);
    expect(leadOf(s.city, tension.id)).toBeNull();
    await at(s, 15);
    const lead = leadOf(s.city, tension.id)!;
    expect(lead).toMatchObject({ hold: true });
    expect(tension.ratePerDay).toBe(0);
    const factor = s.deps.rules.fronts.steward.holdFactor * s.deps.rules.time.night.clockFactor;
    expect(tension.clockRate).toBeCloseTo(factor);
    expect(tension.deadlineDay! - 15).toBeGreaterThan((left - 15) * 2);
    // Ночью ни одной вести: всё копится до утра.
    expect(s.llm.callsTo('herald')).toHaveLength(0);
    expect(s.city.nightNews).toHaveLength(1);
    // Утро: за ночь жрец только поставил сановника — вести нет, строка в разговоре.
    const out = await at(s, 150);
    expect(s.city.night).toBe(false);
    expect(s.llm.callsTo('herald')).toHaveLength(0);
    expect(out.filter((m) => m.kind === 'news')).toHaveLength(0);
    expect(s.city.dialog.at(-1)?.text).toContain('сдерживать беду');
    expect(s.city.nightNews).toEqual([]);
    expect(tension.clockRate).toBeCloseTo(s.deps.rules.fronts.steward.holdFactor);
  });

  test('днём по наказу «ставь сразу» о сдерживании — строка кода в разговоре, без вести и без глашатая', async () => {
    const s = await town();
    s.city.steward = { mode: 'act', wait: 'days', spare: [], text: 'ставь сразу' };
    const tension = trouble(s, 0);
    const out = await at(s, 1);
    expect(leadOf(s.city, tension.id)).toMatchObject({ hold: true });
    // Отдельной вести нет: строка ложится в разговор, жрец о ней знает.
    expect(out).toHaveLength(0);
    expect(s.city.dialog.at(-1)?.text).toContain('сдерживать беду');
    expect(s.llm.callsTo('herald')).toHaveLength(0);
    // Жрец видит, что сановник свободен для слова покровителя.
    const block = priestTurnBlock(s.deps.rules, s.city, 1);
    expect(block).toContain('по наказу сдерживает беду');
    expect(block).toContain('Ночью покровителя ставить сразу');
  });

  test('слово покровителя снимает сановника с удержания: он берётся за новое дело', async () => {
    const s = await town();
    s.city.steward = { mode: 'act', wait: 'days', spare: [], text: '' };
    const tension = trouble(s, 0);
    await at(s, 1);
    const holder = s.city.officers.find((o) => o.assignmentId)!;
    s.llm
      .script('will-interpreter', toolReply('submit_will', { label: 'strategy', front_id: tension.id, goal: 'Унять квартал', manner: 'Поставить дозор у башни' }))
      .script('alignment-judge', toolReply('submit_alignment', { verdict: 'spot_on', matched_move: 1 }));
    expect((await playerWill(s.deps, s.city, holder.office, 'Унять квартал', 1)).ok).toBe(true);
    const lead = leadOf(s.city, tension.id)!;
    expect(lead.hold).toBeFalsy();
    expect(tension.ratePerDay).toBeGreaterThan(0);
    // Взяться за беду всерьёз не хуже, чем сдерживать: срок идёт так же медленно.
    expect(tension.clockRate).toBe(s.r.fronts.steward.holdFactor);
  });

  test('«не беспокоить по пустякам»: мелкую историю жрец решает сам и молча', async () => {
    const s = await town();
    s.city.dayClock = dayClockFromLocal(0, 9, 0);
    s.city.steward = { mode: 'wait', wait: 'weeks', spare: [], text: 'не беспокой по пустякам', quiet: true };
    const find = createFront({ id: 'small', form: 'find', origin: 'story', title: 'Найти пропавший ключ', description: 'Пропал ключ от башни.', capacity: 2, milestones: 1, scale: 'situation', day: 0 });
    find.storyId = 'key';
    s.city.fronts.push(find);
    refreshAllFronts(s.deps, s.city, 0);
    await at(s, 1);
    const lead = leadOf(s.city, find.id)!;
    expect(lead.hold).toBeFalsy();
    expect(find.ratePerDay).toBeGreaterThan(0);
    for (let d = 2; d < 200 && find.status === 'active'; d += 5) await at(s, d);
    expect(find.status).toBe('done');
    expect(s.inbox.sent).toHaveLength(0);
    expect(s.llm.callsTo('herald')).toHaveLength(0);
  });

  test('фронты одной истории — одна история', () => {
    const city = blankCity();
    const mk = (id: string, form: Front['form'], storyId: string) => Object.assign(createFront({ id, form, origin: 'story', title: id, description: id, capacity: 4, day: 0 }), { storyId });
    city.fronts.push(mk('a', 'threat', 's1'), mk('b', 'find', 's1'), mk('c', 'find', 's2'), Object.assign(createFront({ id: 'd', form: 'clock', origin: 'story', title: 'd', description: 'd', capacity: 0, deadlineDay: 50, day: 0 }), { storyId: 's2' }));
    expect(storyCount(city)).toBe(1.5);
  });
});
