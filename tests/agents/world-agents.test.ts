import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, test } from 'vitest';
import { FakeLlm, toolReply } from '../../src/adapters/llm/fake.js';
import { fixedSettings, parseAgentSettings } from '../../src/agents/_shared/settings.js';
import { writeScenario } from '../../src/agents/scenario-writer/run.js';
import { describeWorldObjects, keepArcs, listProblem, planWorldObjects } from '../../src/agents/world-objects-genesis/run.js';
import { objectPlan } from '../helpers/genesis.js';
import { createObject } from '../../src/core/world/objects.js';
import { parseScenario } from '../../src/core/world/scenario.js';
import { rules } from '../helpers/fixtures.js';

const r = rules();
const ROOT = path.resolve(import.meta.dirname, '../..');
const deps = (llm: FakeLlm) => ({ llm, settings: fixedSettings() });

function tower() {
  return createObject(r, { id: 'tower', type: 'structure', name: 'Башня', description: 'Закрытая башня', day: 0 });
}

describe('настройки моделей', () => {
  test('config/agents.yaml разбирается, и каждый агент в нём существует', () => {
    const raw = yaml.load(fs.readFileSync(path.join(ROOT, 'config/agents.yaml'), 'utf8')) as { agents: Record<string, unknown> };
    expect(() => parseAgentSettings(raw)).not.toThrow();
    for (const name of Object.keys(raw.agents)) expect(fs.existsSync(path.join(ROOT, 'src/agents', name, 'run.ts'))).toBe(true);
  });

  test('узкие агенты системы фронтов работают на модели по умолчанию', () => {
    const raw = yaml.load(fs.readFileSync(path.join(ROOT, 'config/agents.yaml'), 'utf8'));
    const settings = parseAgentSettings(raw);
    const narrow = ['will-interpreter', 'canon-warden', 'stage-planner', 'contribution-appraiser', 'risk-appraiser', 'footprint-mapper', 'influence-appraiser', 'key-sealer', 'alignment-judge', 'role-fitter', 'condition-judge', 'costumer', 'dynamics-composer', 'beat-writer', 'resolver', 'faith-appraiser', 'theme-tagger', 'description-rewriter', 'chronicler'];
    for (const name of narrow) expect(settings(name).model).toBe('openai:gpt-5.6-luna');
  });
});

describe('посев и генезис объектов', () => {
  const template = parseScenario(yaml.load(fs.readFileSync(path.join(ROOT, 'scenarios/lantern-isle.yaml'), 'utf8')));

  test('scenario-writer: битая ссылка отбивается, id заготовки сохраняется', async () => {
    const broken = structuredClone(template);
    broken.fronts[0]!.refs = ['nowhere'];
    const adapted = { ...structuredClone(template), id: 'renamed', title: 'Островок у Мерва' };
    const llm = new FakeLlm().script('scenario-writer', toolReply('submit_scenario', broken), toolReply('submit_scenario', adapted));
    const s = await writeScenario(deps(llm), { cityBrief: 'Мерв', objects: [], template, seed: null, names: [], unknowns: [] });
    expect(s.id).toBe('lantern-isle');
    expect(s.title).toBe('Островок у Мерва');
    expect(JSON.stringify(llm.requests[1]?.messages)).toContain('nowhere');
  });

  test('scenario-writer: подгонка меняет слова, устройство остаётся из заготовки', async () => {
    const drifted = structuredClone(template);
    drifted.fronts[0]!.impact = 'DEFINING';
    drifted.fronts[0]!.drift = 'FAST';
    drifted.fronts[0]!.description = 'Пробраться в башню у Мерва.';
    drifted.fronts.push({ ...structuredClone(drifted.fronts[0]!), id: 'extra' });
    drifted.objects[0]!.statProfile = { security: 5 };
    drifted.objects.push({ id: 'decor', type: 'policy', name: 'Запрет', description: '', refs: [], weight: 'MAJOR', statProfile: { influence: 3 } });
    const llm = new FakeLlm().script('scenario-writer', toolReply('submit_scenario', drifted));
    const s = await writeScenario(deps(llm), { cityBrief: 'Мерв', objects: [], template, seed: null, names: [], unknowns: [] });
    expect(s.fronts.map((f) => f.id)).toEqual(template.fronts.map((f) => f.id));
    expect(s.fronts[0]).toMatchObject({ impact: template.fronts[0]!.impact, drift: 'NONE', description: 'Пробраться в башню у Мерва.' });
    expect(s.objects[0]!.statProfile).toEqual(template.objects[0]!.statProfile);
    expect(s.objects.find((o) => o.id === 'decor')).toBeUndefined();
  });

  test('scenario-writer: переименованные id узнаются по месту', async () => {
    const renamed = structuredClone(template);
    renamed.objects[0]!.id = 'isle_x';
    renamed.objects[0]!.statProfile = {};
    renamed.objects[1]!.refs = ['isle_x'];
    renamed.fronts[0]!.id = 'recipe_x';
    renamed.fronts[0]!.impact = 'DEFINING';
    renamed.fronts[0]!.refs = ['isle_x'];
    const llm = new FakeLlm().script('scenario-writer', toolReply('submit_scenario', renamed));
    const s = await writeScenario(deps(llm), { cityBrief: 'Мерв', objects: [], template, seed: null, names: [], unknowns: [] });
    expect(s.objects[0]).toMatchObject({ id: 'isle_x', statProfile: template.objects[0]!.statProfile });
    expect(s.fronts).toHaveLength(1);
    expect(s.fronts[0]).toMatchObject({ id: 'recipe_x', impact: template.fronts[0]!.impact, refs: ['isle_x'] });
    // Окно и вложенность берутся из заготовки и переводятся на id, которые дал писатель.
    expect(s.window).toMatchObject({ livesOn: 'isle_x', description: template.window!.description });
    expect(s.objects[1]).toMatchObject({ inside: 'isle_x' });
  });

  test('scenario-writer: носители, якоря и окно остаются из заготовки, слова окна может дать писатель', async () => {
    const shard = parseScenario({
      id: 'shard',
      title: 'Осколок',
      objects: [
        { id: 'thing', type: 'site', name: 'Осколок у кромки' },
        { id: 'grove', type: 'resource', name: 'Роща на осколке', inside: 'thing' },
      ],
      window: { title: 'Осколок оторвёт', description: 'Осколок оторвёт от кромки и унесёт.', livesOn: 'thing' },
      fronts: [
        { id: 'main', form: 'deed', description: 'Удержать осколок.', impact: 'MINOR', refs: ['thing'], stake: { create: { type: 'district', name: 'Новая земля', description: 'Осколок сросся с островом.', holds: [{ front: 'window', effect: 'stop' }] } } },
        { id: 'wood', form: 'deed', description: 'Взять лес из рощи.', impact: 'MINOR', livesOn: 'grove' },
      ],
    });
    const draft = structuredClone(shard) as unknown as { objects: Array<Record<string, unknown>>; fronts: Array<Record<string, unknown>>; window: Record<string, unknown> };
    draft.objects[0]!.id = 'land_x';
    draft.objects[1]!.inside = undefined;
    draft.objects[1]!.holds = [{ front: 'main', effect: 'stop' }];
    draft.fronts[0]!.refs = ['land_x'];
    draft.fronts[0]!.stake = { create: { type: 'district', name: 'Прирезанная земля', description: 'Осколок прирос к Мерву.' } };
    draft.fronts[1]!.livesOn = 'land_x';
    draft.window = { description: 'Осколок сорвёт с кромки первым же сильным ветром.', livesOn: 'grove' };
    const llm = new FakeLlm().script('scenario-writer', toolReply('submit_scenario', draft));
    const s = await writeScenario(deps(llm), { cityBrief: 'Мерв', objects: [], template: shard, seed: null, names: [], unknowns: [] });
    expect(s.window).toMatchObject({ id: 'window', livesOn: 'land_x', description: 'Осколок сорвёт с кромки первым же сильным ветром.' });
    expect(s.objects[1]).toMatchObject({ id: 'grove', inside: 'land_x' });
    expect(s.objects[1]!.holds).toBeUndefined();
    expect(s.fronts[0]!.stake).toMatchObject({ create: { name: 'Прирезанная земля', holds: [{ front: 'window', effect: 'stop' }] } });
    expect(s.fronts[1]!.livesOn).toBe('grove');
  });

  test('scenario-writer: в истории по зерну носитель и окно ведут на объект истории или города', async () => {
    const story = (livesOn: string) => ({
      id: 'x',
      title: 'x',
      objects: [{ id: 'flock', type: 'resource', name: 'Перелётная стая' }],
      window: { description: 'Стая снимется и уйдёт с первым холодом.', livesOn },
      fronts: [{ id: 'f', description: 'Собрать пух со стаи.', impact: 'MINOR', livesOn }],
    });
    const llm = new FakeLlm().script('scenario-writer', toolReply('submit_scenario', story('herd')), toolReply('submit_scenario', story('flock')));
    const out = await writeScenario(deps(llm), { cityBrief: '', objects: [], template: null, seed: 'стая', names: [], unknowns: [] });
    expect(JSON.stringify(llm.requests[1]?.messages)).toContain('window.livesOn: нет объекта herd');
    expect(out.window?.livesOn).toBe('flock');
    expect(out.fronts[0]?.livesOn).toBe('flock');
  });

  test('scenario-writer: можно ссылаться на живой объект города', async () => {
    const s = { id: 'x', title: 'x', fronts: [{ id: 'f', description: 'Трещина в башне', impact: 'MINOR', refs: ['tower'], stake: { delete: { target: 'tower' } } }] };
    const llm = new FakeLlm().script('scenario-writer', toolReply('submit_scenario', s));
    const out = await writeScenario(deps(llm), { cityBrief: '', objects: [tower()], template: null, seed: 'трещина', names: [], unknowns: [] });
    expect(out.fronts[0]?.refs).toEqual(['tower']);
  });

  test('scenario-writer: id без последнего знака правится на объект города', async () => {
    const s = { id: 'x', title: 'x', fronts: [{ id: 'f', description: 'Трещина в башне', impact: 'MINOR', refs: ['towe'], stake: { delete: { target: 'towe' } } }] };
    const llm = new FakeLlm().script('scenario-writer', toolReply('submit_scenario', s));
    const out = await writeScenario(deps(llm), { cityBrief: '', objects: [tower()], template: null, seed: 'трещина', names: [], unknowns: [] });
    expect(out.fronts[0]?.refs).toEqual(['tower']);
    expect(out.fronts[0]?.stake).toEqual({ delete: { target: 'tower' } });
    expect(llm.requests).toHaveLength(1);
  });

  test('scenario-writer: объект тайны острова закрыт для посадки', async () => {
    const touching = { id: 'x', title: 'x', fronts: [{ id: 'f', description: 'Трещина в башне', impact: 'MINOR', refs: ['tower'], stake: null }] };
    const clean = { id: 'x', title: 'x', fronts: [{ id: 'f', description: 'Спор на рынке', impact: 'MINOR', stake: null }] };
    const llm = new FakeLlm().script('scenario-writer', toolReply('submit_scenario', touching), toolReply('submit_scenario', clean));
    const unknowns = [{ text: 'Кто построил башню, не установлено.', objectIds: ['tower'] }];
    const out = await writeScenario(deps(llm), { cityBrief: '', objects: [tower()], template: null, seed: 'что-нибудь', names: [], unknowns });
    expect(out.fronts[0]?.description).toBe('Спор на рынке');
    expect(llm.requests[0]?.system).toContain('ТАЙНЫ ОСТРОВА');
    expect(JSON.stringify(llm.requests[1]?.messages)).toContain('касается тайны острова: tower');
  });

  test('world-objects-genesis: список проверяется на число, связи, скрытое и большие вещи', () => {
    const n = r.fronts.genesisObjects.minCount;
    const list = (objects: Array<Record<string, unknown>>) => ({ objects }) as Parameters<typeof listProblem>[0];
    const ok = objectPlan(n);
    expect(listProblem(list(ok), { rules: r })).toBeNull();
    expect(listProblem(list(ok.slice(0, 3)), { rules: r })).toMatch(/объектов 3/);
    // Связь к несуществующему просто не считается: объект без других связей становится сиротой.
    expect(listProblem(list(ok.map((o, i) => (i === 5 ? { ...o, links: ['Нигде', ...(o.links as string[])] } : o))), { rules: r })).toBeNull();
    // Объект без связей: ни своих, ни чужих.
    const lonely = [...ok.slice(0, -1).map((o, i) => (i === n - 2 ? { ...o, links: ['Мастерская 0'] } : o)), { ...ok[n - 1]!, name: 'Сирота', links: [] }];
    expect(listProblem(list(lonely), { rules: r })).toMatch(/Сирота/);
    expect(listProblem(list(ok.map((o) => ({ ...o, arc: 'none' }))), { rules: r })).toMatch(/от двух до четырёх/);
    expect(listProblem(list(ok.map((o, i) => ({ ...o, arc: i < 2 ? 'danger' : 'none' }))), { rules: r })).toMatch(/одного рода/);
    // Лишние большие вещи снимаются кодом: остаётся по одной каждого рода, всего не больше четырёх.
    expect(keepArcs(['danger', 'danger', 'danger', 'mystery', 'promise', null, 'danger'])).toEqual(['danger', 'danger', null, 'mystery', 'promise', null, null]);
    expect(listProblem(list(ok.map((o, i) => (i === 3 ? { ...o, name: 'Таэн' } : o))), { rules: r, people: ['Таэн'] })).toMatch(/жреца и сановников/);
    // Покровитель не человек в городе; его святыня — объект.
    expect(listProblem(list(ok.map((o, i) => (i === 3 ? { ...o, name: 'Арель, тёплая Опара', type: 'person' } : o))), { rules: r, patron: 'Тёплая Опара' })).toMatch(/покровитель не человек/);
    expect(listProblem(list(ok.map((o, i) => (i === 3 ? { ...o, name: 'Святыня Тёплой Опары', type: 'site' } : o))), { rules: r, patron: 'Тёплая Опара' })).toBeNull();
    // Тайна за тайной: скрытое, связанное только со скрытым, которое связано с видимым, находится цепочкой.
    const hide = (o: Record<string, unknown>, links: string[]) => ({ ...o, hidden: true, links });
    const chain = [...ok.slice(0, -2), hide({ ...ok[n - 2]!, name: 'Святыня' }, ['Мастерская 0']), hide({ ...ok[n - 1]!, name: 'Ответ' }, ['Святыня'])];
    expect(listProblem(list(chain), { rules: r })).toBeNull();
    const sealed = [...ok.slice(0, -2), hide({ ...ok[n - 2]!, name: 'Святыня' }, ['Ответ']), hide({ ...ok[n - 1]!, name: 'Ответ' }, ['Святыня'])];
    expect(listProblem(list(sealed), { rules: r })).toMatch(/скрытые объекты без связи с видимым: Святыня, Ответ/);
    // Добор: малый список, связи к уже существующим, большие вещи не нужны.
    const topup = list([{ name: 'Колокол', type: 'object', links: ['Мастерская 0'], parent: '', hidden: false, arc: 'none' }]);
    expect(listProblem(topup, { rules: r, mustCover: ['колокол'], existing: ['Мастерская 0'] })).toBeNull();
  });

  test('world-objects-genesis: описания для каждого объекта списка, связи и пометки сохраняются', async () => {
    const plan = await planWorldObjects(
      deps(new FakeLlm().script('world-objects-genesis', toolReply('submit_object_list', { objects: objectPlan(r.fronts.genesisObjects.minCount) }))),
      { rules: r, cityName: 'Мерв', portrait: 'Город', hidden: 'Тайна' },
    );
    const row = (name: string) => ({ name, description: 'Мастерская.', weight: 'MAJOR', stat_profile: { influence: 3 } });
    const llm = new FakeLlm().script(
      'world-objects-genesis',
      toolReply('submit_object_details', { objects: [row('Мастерская 0')] }),
      toolReply('submit_object_details', { objects: plan.slice(1).map((p) => row(p.name)) }),
    );
    const out = await describeWorldObjects(deps(llm), { rules: r, cityName: 'Мерв', portrait: 'Город', hidden: 'Тайна', plan });
    expect(out).toHaveLength(plan.length);
    expect(out[0]).toMatchObject({ arc: 'mystery', links: ['Мастерская 1'], statProfile: { influence: 3 } });
    expect(out[2]?.hidden).toBe(true);
    // Описанное сохраняется; второй круг спрашивает только о недописанном.
    const second = JSON.stringify(llm.requests[1]?.messages);
    expect(second).toContain('Мастерская 1');
    expect(second).not.toContain('Мастерская 0 (');
  });
});
