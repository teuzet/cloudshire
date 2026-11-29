/**
 * Приказ уже дела: способ, которым велено искать, решает, что даст поиск с призом.
 * Судья досягаемости смотрит при постановке; дальше всё считает код.
 */

import { describe, expect, test } from 'vitest';
import { toolReply } from '../../src/adapters/llm/fake.js';
import { priestTurnBlock } from '../../src/agents/priest/run.js';
import type { City, Front } from '../../src/core/city.js';
import { leadOf } from '../../src/core/world/assignments.js';
import { describeChanges } from '../../src/core/world/changes.js';
import { createFront, nextEventDay } from '../../src/core/world/fronts.js';
import { createObject } from '../../src/core/world/objects.js';
import { applyStake } from '../../src/core/world/stake.js';
import { recomputeStats } from '../../src/core/world/stats.js';
import { today } from '../../src/flows/context.js';
import { processDue } from '../../src/flows/day.js';
import { refreshAllFronts } from '../../src/flows/fronts.js';
import { playerWill } from '../../src/flows/will.js';
import { blankCity } from '../helpers/fixtures.js';
import { lastUser, scriptFrontAgents, stand } from '../helpers/game.js';

type Stand = Awaited<ReturnType<typeof stand>> & { city: City; door: Front };

/** В подвале храма бронзовая дверь; за ней хранилище первых жрецов, о котором город не знает. */
async function cellar(): Promise<Stand> {
  const s = await stand();
  const city = blankCity();
  city.steward = { mode: 'report', wait: 'weeks', spare: [], text: '' };
  scriptFrontAgents(s.llm);
  city.objects.push(
    createObject(s.r, { id: 'gate', type: 'landmark', name: 'Бронзовая дверь', description: 'Низкая дверь в подвале храма под семью восковыми печатями.', day: 0 }),
    createObject(s.r, { id: 'vault', type: 'site', name: 'Хранилище первых жрецов', description: 'Таблички о небесных явлениях и сосуд с прахом основателя.', statEffect: { knowledge: 4 }, hidden: true, day: 0 }),
  );
  const door = createFront({ id: 'door', form: 'find', origin: 'story', title: 'Что за дверью', description: 'Понять, что скрыто за бронзовой дверью в подвале храма.', capacity: 8, refs: ['gate', 'vault'], stake: [{ op: 'reveal', target: 'vault' }], day: 0 });
  city.fronts.push(door);
  recomputeStats(city, s.r);
  refreshAllFronts(s.deps, city, 0);
  return { ...s, city, door };
}

async function order(s: Stand, manner: string, mode: 'take' | 'know' | 'edge', how: string, barrier: string | null = null) {
  s.llm
    .script('will-interpreter', toolReply('submit_will', { label: 'strategy', front_id: 'door', goal: 'Понять, что за дверью', manner }))
    .script('reach-judge', toolReply('submit_reach', { mode, how, barrier }));
  const world = (await s.deps.storage.getWorld())!;
  return playerWill(s.deps, s.city, 'keeper', manner, today(s.deps, world));
}

async function finish(s: Stand, front: Front) {
  for (let i = 0; i < 30 && front.status === 'active' && leadOf(s.city, front.id); i++) {
    const world = (await s.deps.storage.getWorld())!;
    s.passDays(Math.max(0, nextEventDay(front)! - today(s.deps, world)));
    await processDue(s.deps, world, s.city);
  }
}

describe('что даст способ на поиске с призом', () => {
  test('только узнать: хранилище открывается недоступным, вклада нет, пока до него не доберутся', async () => {
    const s = await cellar();
    const { city, door } = s;
    const out = await order(s, 'дверь не открывать, разобраться по архивам', 'know', 'В архивах находят запись первых жрецов о том, что они укрыли за дверью.', 'за запертой бронзовой дверью');
    expect(out.ok).toBe(true);
    expect(out.say).toContain('Так город узнает, что там, но в руки найденное этим способом не дастся');
    // Что найдут и где, жрец до конца работы не знает.
    expect(out.say).not.toContain('архивах');
    expect(out.say).not.toContain('за запертой бронзовой дверью');
    expect(leadOf(city, 'door')?.reach).toMatchObject({ mode: 'know' });

    const knowledge = city.stats.knowledge;
    await finish(s, door);
    const vault = city.objects.find((o) => o.id === 'vault')!;
    expect(door.status).toBe('done');
    expect(vault.hidden).toBe(false);
    expect(vault.out).toMatchObject({ unreached: true, cause: 'за запертой бронзовой дверью' });
    expect(city.stats.knowledge).toBeCloseTo(knowledge);
    // Рассказчик узнаёт путь знания, а не «открыла».
    const beat = s.llm.callsTo('beat-writer').map(lastUser).find((u) => u.includes('Узнают так'));
    expect(beat).toContain('туда никто не входит');
    expect(lastUser(s.llm.callsTo('chronicler').at(-1)!)).toContain('Город до него ещё не добрался: оно за запертой бронзовой дверью');
    const priest = priestTurnBlock(s.r, city, 60);
    expect(priest).toContain('Что известно, но ещё не досталось городу');
    expect(priest).toContain('Хранилище первых жрецов');
    expect(priest).not.toContain('Что в городе выбыло из строя');

    // Добраться — обычное дело «вернуть»: вклад приходит, слова говорят о первом доступе.
    const made = applyStake(s.r, city, [{ op: 'restore', target: 'vault' }], { day: 90, newId: (p: string) => `${p}_1`, frontId: null });
    expect(vault.out).toBeNull();
    expect(describeChanges(s.r, made.changes).join(' ')).toContain('Город добрался до того, о чём знал');
  });

  test('до края: работа останавливается на виде снаружи, приз скрыт, сановник ждёт слова', async () => {
    const s = await cellar();
    const { city, door } = s;
    const out = await order(s, 'осмотреть дверь, ничего не трогая', 'edge', 'Дверь осмотрена снаружи: знак на печатях срисован.');
    expect(out.say).toContain('Этим способом работа дойдёт только до того, что видно снаружи');

    await finish(s, door);
    expect(door.status).toBe('active');
    expect(leadOf(city, 'door')).toBeFalsy();
    expect(door.waitingSince).toBeDefined();
    expect(door.progress).toBeCloseTo(door.capacity * s.r.fronts.reachEdgeShare);
    expect(city.objects.find((o) => o.id === 'vault')!.hidden).toBe(true);
    expect(lastUser(s.llm.callsTo('beat-writer').at(-1)!)).toContain('работа дошла до того, что видно снаружи');
    expect(lastUser(s.llm.callsTo('herald').at(-1)!)).toContain('Повод: этап');

    // Иной способ ведёт дальше: поиск доводят, хранилище открывается как обычно.
    await order(s, 'вскрыть дверь осторожно', 'take', 'Мастера снимают створ и входят.');
    expect(leadOf(city, 'door')?.reach).toBeUndefined();
    await finish(s, door);
    expect(door.status).toBe('done');
    const vault = city.objects.find((o) => o.id === 'vault')!;
    expect(vault.hidden).toBe(false);
    expect(vault.out ?? null).toBeNull();
  });

  test('без приза судью не зовут', async () => {
    const s = await cellar();
    s.city.fronts[0]!.stake = [];
    await order(s, 'дверь не открывать', 'know', 'Неважно.');
    expect(s.llm.callsTo('reach-judge')).toHaveLength(0);
  });
});
