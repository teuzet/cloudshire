/**
 * Посевщик историй: адаптирует заготовку под город или пишет историю по зерну.
 * Ответ проверяется той же схемой, что и заготовки в scenarios/*.yaml.
 */

import type { CanonicalUnknown, PoolName, WorldObject } from '../../core/city.js';
import { scenarioDraftSchema, scenarioLooseDraftSchema, touchedMysteries, type Scenario } from '../../core/world/scenario.js';
import { composeSystem, loadPrompt } from '../_shared/canon.js';
import { bullets, namesBlock, objectsBlock, section } from '../_shared/format.js';
import { runStructured, type AgentDeps, type StructuredAgent } from '../_shared/runtime.js';

export interface ScenarioWriterInput {
  cityBrief: string;
  objects: WorldObject[];
  /** Заготовка, которую надо подогнать, или null. */
  template: Scenario | null;
  /** Зерно, если заготовки нет: одна-две фразы. */
  seed: string | null;
  names: readonly PoolName[];
  /** Тайны острова: их объекты новая история не трогает. */
  unknowns: readonly CanonicalUnknown[];
  /** Имена объектов, вокруг которых город живёт сейчас: история охотнее цепляется за них. */
  focus?: readonly string[];
  /** Узлы с прошлым: история обязана взять в роль хотя бы один из них. */
  grow?: ReadonlyArray<{ id: string; name: string }>;
}

/** Какие объекты города история берёт в роли: участники и носители фронтов, цели ставок, вложенность и связи объектов. */
export function rolesTaken(s: Scenario): Set<string> {
  const ids = new Set<string>();
  for (const f of s.fronts) {
    for (const r of f.refs) ids.add(r);
    if (f.livesOn) ids.add(f.livesOn);
    const st = f.stake;
    const target = st && 'modify' in st ? st.modify.target : st && 'delete' in st ? st.delete.target : st && 'uncover' in st ? st.uncover.target : null;
    if (target) ids.add(target);
  }
  for (const o of s.objects) {
    for (const r of o.refs) ids.add(r);
    if (o.inside) ids.add(o.inside);
  }
  if (s.window) ids.add(s.window.livesOn);
  return ids;
}

const prompt = loadPrompt(import.meta.url);

function mysteryBlock(unknowns: readonly CanonicalUnknown[]): string {
  const locked = unknowns.filter((u) => u.objectIds.length);
  if (!locked.length) return '';
  return section(
    'ТАЙНЫ ОСТРОВА (эти объекты не трогай: ни ссылкой, ни ставкой)',
    bullets(locked.map((u) => `${u.objectIds.join(', ')} — ${u.text}`)),
  );
}

/**
 * Модель иногда теряет последний знак длинного id («obj_x3hnqjnnb24» вместо «obj_x3hnqjnnb24e»).
 * Такую ссылку правим на единственный объект города, чей id с неё начинается.
 */
function repairRefs(raw: Scenario, existing: Set<string>, local: Set<string>): void {
  const fix = (id: string): string => {
    if (local.has(id) || existing.has(id)) return id;
    const hits = [...existing].filter((e) => e.startsWith(id) && e.length - id.length <= 2);
    return hits.length === 1 ? hits[0]! : id;
  };
  for (const o of raw.objects) {
    o.refs = o.refs.map(fix);
    if (o.inside) o.inside = fix(o.inside);
  }
  if (raw.window) raw.window.livesOn = fix(raw.window.livesOn);
  for (const f of raw.fronts) {
    f.refs = f.refs.map(fix);
    if (f.livesOn) f.livesOn = fix(f.livesOn);
    const s = f.stake;
    if (s && 'modify' in s) s.modify.target = fix(s.modify.target);
    if (s && 'delete' in s) s.delete.target = fix(s.delete.target);
    if (s && 'uncover' in s) s.uncover.target = fix(s.uncover.target);
  }
}

/** `carriers` — сверять носители и окно: у подогнанной заготовки они берутся из заготовки, а не из черновика. */
function checkIds(raw: Scenario, existing: Set<string>, carriers: boolean): string | null {
  repairRefs(raw, existing, new Set([...raw.objects.map((o) => o.id), ...raw.fronts.map((f) => f.id)]));
  const local = new Set<string>();
  for (const id of [...raw.objects.map((o) => o.id), ...raw.fronts.map((f) => f.id)]) {
    if (local.has(id)) return `id ${id} повторяется`;
    local.add(id);
  }
  // Носитель — объект: этой истории или города.
  const objectIds = new Set(raw.objects.map((o) => o.id));
  const carrier = (id: string) => objectIds.has(id) || existing.has(id);
  const known = (id: string) => local.has(id) || existing.has(id);
  for (const o of raw.objects) {
    for (const r of o.refs) if (!known(r)) return `объект ${o.id}: нет ссылки ${r}`;
    if (carriers && o.inside && (!carrier(o.inside) || o.inside === o.id)) return `объект ${o.id}: нет объекта inside ${o.inside}`;
  }
  if (carriers && raw.window && !carrier(raw.window.livesOn)) return `window.livesOn: нет объекта ${raw.window.livesOn}`;
  for (const f of raw.fronts) {
    for (const r of f.refs) if (!known(r)) return `фронт ${f.id}: нет ссылки ${r}`;
    if (carriers && f.livesOn && !carrier(f.livesOn)) return `фронт ${f.id}: нет объекта livesOn ${f.livesOn}`;
    const s = f.stake;
    const target = s && 'modify' in s ? s.modify.target : s && 'delete' in s ? s.delete.target : s && 'uncover' in s ? s.uncover.target : null;
    if (target && !known(target)) return `фронт ${f.id}: нет цели ставки ${target}`;
    const sub = new Set<string>();
    for (const id of [...f.events.map((e) => e.id), ...f.clues.map((c) => c.id)]) {
      if (sub.has(id)) return `фронт ${f.id}: id ${id} повторяется`;
      sub.add(id);
    }
  }
  return null;
}

/**
 * Подгонка меняет слова, а не устройство: состав объектов, числа, род и срок фронтов, вклад и
 * скрытость и вложенность объектов, носители, якоря и окно берутся из заготовки. Новых объектов и фронтов нет: дописанные писателем
 * объекты забегали вперёд истории (готовый результат, разгадка тайны) и выдавали её с первого дня.
 */
function keepTemplate(raw: Scenario, template: Scenario): Scenario {
  const tObjects = new Map(template.objects.map((o) => [o.id, o]));
  // Под каким id объект заготовки вышел у писателя: носители и окно переводятся на него.
  const objectId = new Map<string, string>();
  // Писатель иногда переименовывает id: тогда объект заготовки узнаём по месту и типу.
  const objects = raw.objects.flatMap((o, i) => {
    const byPlace = template.objects[i];
    const t = tObjects.get(o.id) ?? (byPlace && byPlace.type === o.type && !raw.objects.some((x) => x.id === byPlace.id) ? byPlace : undefined);
    if (!t) return [];
    objectId.set(t.id, o.id);
    const { weight: _w, statProfile: _p, hidden: _h, holds: _a, inside: _i, ...rest } = o;
    return [{ ...rest, type: t.type, ...(t.weight ? { weight: t.weight } : {}), ...(t.statProfile ? { statProfile: t.statProfile } : {}), ...(t.hidden ? { hidden: true } : {}), ...(t.holds ? { holds: t.holds } : {}), ...(t.inside ? { inside: t.inside } : {}) }];
  });
  // Объект заготовки, который писатель потерял, возвращается как есть.
  const kept = new Set(objects.map((o) => o.id));
  const matched = new Set(raw.objects.flatMap((o, i) => (tObjects.has(o.id) ? [o.id] : template.objects[i] && template.objects[i]!.type === o.type ? [template.objects[i]!.id] : [])));
  for (const t of template.objects) if (!kept.has(t.id) && !matched.has(t.id)) objects.push(t);
  // Писатель мог переименовать объект заготовки: его слово главнее, заново объект не добавляем.
  const present = new Set(objects.map((o) => o.id));
  const targetOf = (st: Scenario['fronts'][number]['stake']) =>
    st && 'modify' in st ? st.modify.target : st && 'delete' in st ? st.delete.target : st && 'uncover' in st ? st.uncover.target : null;
  const written = new Map(raw.fronts.map((f) => [f.id, f]));
  const fronts = template.fronts.map((t, i) => {
    const byPlace = raw.fronts[i];
    const w = written.get(t.id) ?? (byPlace && !template.fronts.some((x) => x.id === byPlace.id) ? byPlace : undefined);
    if (!w) return { ...t, refs: t.refs.filter((r) => present.has(r)) };
    const sameKind = (a: Scenario['fronts'][number]['stake'], b: Scenario['fronts'][number]['stake']) =>
      Boolean(a && b && Object.keys(a)[0] === Object.keys(b)[0]);
    // Ставку-создание и раскрытие писатель может переназвать; числа и цели остаются из заготовки.
    const lost = targetOf(t.stake);
    const stake =
      (t.stake && w.stake && sameKind(t.stake, w.stake) && ('create' in t.stake || 'reveal' in t.stake)) || (lost && !present.has(lost))
        ? w.stake
        : t.stake;
    const fixed = stake && t.stake && 'create' in t.stake && 'create' in stake
      ? { create: { ...stake.create, type: t.stake.create.type, weight: t.stake.create.weight, statProfile: t.stake.create.statProfile, holds: t.stake.create.holds } }
      : stake;
    return {
      ...w,
      livesOn: t.livesOn ? (objectId.get(t.livesOn) ?? t.livesOn) : undefined,
      impact: t.impact,
      drift: t.drift,
      beatCount: t.beatCount,
      ...(t.form ? { form: t.form } : { form: undefined }),
      stake: fixed,
      events: w.events.length === t.events.length ? w.events : t.events,
      clues: w.clues.length === t.clues.length ? w.clues : t.clues,
    };
  });
  // Толчки другим фронтам берутся из заготовки, а цели переводятся на id, которые дал писатель.
  const finalId = new Map(template.fronts.map((t, i) => [t.id, fronts[i]!.id]));
  const anchors = <H extends { front: string }>(holds: H[] | undefined) => holds?.map((h) => ({ ...h, front: finalId.get(h.front) ?? h.front }));
  const withCloses = fronts.map((f, i) => ({
    ...f,
    closes: template.fronts[i]!.closes.map((c) => ({ target: finalId.get(c.target) ?? c.target, share: c.share })),
    ...(f.stake && 'create' in f.stake && f.stake.create.holds ? { stake: { create: { ...f.stake.create, holds: anchors(f.stake.create.holds) } } } : {}),
  }));
  const withAnchors = objects.map((o) => ({ ...o, ...(o.holds ? { holds: anchors(o.holds) } : {}), ...(o.inside ? { inside: objectId.get(o.inside) ?? o.inside } : {}) }));
  // Окно: что его закрывает и на чём оно живёт, решает заготовка; слова может дать писатель.
  const words = raw.window?.description.trim();
  const window = template.window
    ? { ...template.window, livesOn: objectId.get(template.window.livesOn) ?? template.window.livesOn, ...(words ? { description: words, title: raw.window?.title ?? template.window.title } : {}) }
    : undefined;
  return { ...raw, id: template.id, objects: withAnchors, fronts: withCloses, window, ...(template.axes ? { axes: template.axes } : {}), ...(template.scale ? { scale: template.scale } : {}) };
}

export const scenarioWriter: StructuredAgent<ScenarioWriterInput, Scenario, Scenario> = {
  name: 'scenario-writer',
  tool: 'submit_scenario',
  description: 'Объекты и фронты новой истории.',
  // Черновик сверяется по итогу: по заготовке — после слияния с ней, без заготовки — как есть.
  schema: scenarioLooseDraftSchema as unknown as typeof scenarioDraftSchema,
  system: ({ cityBrief, objects, names, unknowns, focus, grow }) =>
    composeSystem(
      ['world', 'style-names'],
      prompt,
      section('Город', cityBrief),
      section('Объекты города', objectsBlock(objects)),
      grow?.length
        ? section('Эта история вырастает из того, что уже было в городе: возьми в неё хотя бы одно из этого (в refs фронта, как livesOn или как цель ставки)', bullets(grow.map((g) => `${g.id} — ${g.name}`)))
        : section('Сейчас город живёт вокруг этого (историю лучше связать с одним из них)', focus?.length ? bullets([...focus]) : null),
      mysteryBlock(unknowns),
      namesBlock(names),
    ),
  user: ({ template, seed }) =>
    template
      ? `Заготовка. Расскажи её заново для этого острова: устройство и id объектов и фронтов сохрани как есть, и предмет заготовки — то, о чём она и что на кону, — тоже. Место, людей и обстановку возьми из описания и объектов города: там, где заготовка с островом не сходится, её обстановка уступает острову.\n${JSON.stringify(template, null, 2)}`
      : `Зерно истории: ${seed ?? 'на твой выбор, по городу'}`,
  check: (raw, { objects, unknowns, template, grow }) => {
    const whole = scenarioDraftSchema.safeParse(template ? keepTemplate(raw, template) : raw);
    if (!whole.success) {
      return whole.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    }
    const touched = touchedMysteries(raw, new Set(unknowns.flatMap((u) => u.objectIds)));
    if (touched.length) return `история касается тайны острова: ${touched.join(', ')}. Эти объекты не трогай`;
    const ids = checkIds(raw, new Set(objects.filter((o) => o.status === 'active').map((o) => o.id)), !template);
    if (ids) return ids;
    if (grow?.length) {
      const taken = rolesTaken(template ? keepTemplate(raw, template) : raw);
      if (!grow.some((g) => taken.has(g.id))) return `история не взяла в роль ничего из того, что уже было в городе: возьми хотя бы одно из ${grow.map((g) => g.id).join(', ')}`;
    }
    return null;
  },
  finish: (raw, { template }) => (template ? keepTemplate(raw, template) : raw),
};

export async function writeScenario(deps: AgentDeps, input: ScenarioWriterInput): Promise<Scenario> {
  return (await runStructured(deps, scenarioWriter, input)).value;
}
