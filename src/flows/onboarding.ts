/**
 * Онбординг и генезис.
 *
 *   onboardingMessage — разговор с проводником до готовой «рыбы»;
 *   runGenesis        — из «рыбы» город: портрет → список объектов со связями → их описания и статы →
 *                       сановники → бриф неизменного → сверка с питчем и добор → стартовая сцена.
 *
 * Генезис долгий (несколько вызовов модели), поэтому клиент запускает его отдельно
 * и показывает игроку, что город собирается.
 */

import { newCity, type City } from '../core/city.js';
import { appendChronicle, appendDialog } from '../core/chronicle.js';
import { scheduleJob } from '../core/jobs.js';
import { dayClockFromLocal, isNight, localTimeWords, parseLocalTime } from '../core/world/night.js';
import { createHolder, createOfficers, rollTemper } from '../core/officers.js';
import { createObject } from '../core/world/objects.js';
import { genesisStats, objectContribution } from '../core/world/stats.js';
import type { OnboardingDraft } from '../ports/storage.js';
import { guideOnboarding } from '../agents/onboarding-guide/run.js';
import { clerkBook } from '../agents/onboarding-guide/book.js';
import { drawSpirits, shortlistQuestions } from '../core/clerk.js';
import { writeCityPortrait } from '../agents/city-genesis/run.js';
import { genesisFocusBook } from '../agents/city-genesis/focus.js';
import { drawFocus } from '../core/genesis-focus.js';
import { writeOfficerNatures } from '../agents/officer-nature/run.js';
import { writeCityBrief } from '../agents/city-brief/run.js';
import { auditPitch } from '../agents/pitch-auditor/run.js';
import { writeCityIntro } from '../agents/city-intro/run.js';
import { describeWorldObjects, planWorldObjects, type GenesisObjectDraft, type ObjectPlan } from '../agents/world-objects-genesis/run.js';
import { namePerson, type Namer } from '../core/people.js';
import type { PoolName, World, WorldObject } from '../core/city.js';
import { drawIsland, storeIsland } from './pictures.js';
import { newId, requireWorld, returnNames, sendAll, takeNames, today, tryAgent, type FlowDeps } from './context.js';

export type OnboardingReply =
  /** text — реплика клерка; pitch — текст питча, если его надо показать игроку под репликой (новый или изменённый). */
  | { kind: 'reply'; text: string; pitch: string | null; ready: boolean }
  | { kind: 'busy'; text: string }
  | { kind: 'has_city' };

/**
 * Ход разговора с клерком. Клерк пишет реплику и текст питча; поток хранит питч, который игрок видел,
 * подаёт клерку настроения для набросков и вопросы на выбор и запускает сборку только после согласия игрока.
 */
export async function onboardingMessage(deps: FlowDeps, args: { ownerId: string; text: string }): Promise<OnboardingReply> {
  if (await deps.storage.getCityByOwner(args.ownerId)) return { kind: 'has_city' };
  const book = clerkBook();
  const draft: OnboardingDraft = (await deps.storage.getDraft(args.ownerId)) ?? {
    ownerId: args.ownerId,
    messages: [],
    seed: null,
    status: 'talking',
    revision: 0,
  };
  if (draft.status === 'generating') {
    // Пока город поднимается, игрок отвечает на вопрос о своём часе: от него ночь города.
    const local = parseLocalTime(args.text);
    if (!local) return { kind: 'busy', text: 'Город ещё поднимается. Жрец напишет, когда всё будет готово.' };
    const world = await requireWorld(deps);
    await deps.storage.saveDraft({ ...draft, dayClock: dayClockFromLocal(today(deps, world), local.hour, local.minute) });
    return { kind: 'busy', text: `${localTimeWords(local)} Город ещё поднимается.` };
  }

  draft.status = 'talking';
  const state = (draft.clerk ??= { spirits: [], spiritsUsed: [], asked: [], heard: [] });
  if (!state.spirits.length) state.spirits = drawSpirits(book, deps.random.rng, state.spiritsUsed).map((s) => s.id);
  const spirits = state.spirits.flatMap((id) => book.spirits.find((s) => s.id === id) ?? []);
  const questions = shortlistQuestions(book, deps.random.rng, state.asked, state.heard);
  const shown = draft.pitch ?? null;

  if (args.text.trim()) draft.messages.push({ role: 'patron', text: args.text.trim() });
  const out = await tryAgent(deps, 'onboarding-guide', () => guideOnboarding(deps.agents, { turns: draft.messages, pitch: shown, spirits, questions }), null);
  if (!out) {
    const text = 'Не расслышал. Скажи ещё раз, каким ты видишь свой город?';
    draft.messages.push({ role: 'guide', text });
    await deps.storage.saveDraft(draft);
    return { kind: 'reply', text, pitch: null, ready: false };
  }

  const changed = out.pitch != null && out.pitch !== shown;
  draft.pitch = out.pitch ?? shown;
  draft.messages.push({ role: 'guide', text: changed ? `${out.reply}\n\n[Питч, показанный игроку]\n${out.pitch}` : out.reply });
  if (out.usedQuestion && !state.asked.includes(out.usedQuestion)) state.asked.push(out.usedQuestion);
  state.heard = [...new Set([...state.heard, ...out.themesHeard])];
  if (out.usedSketches) {
    // Эти настроения показаны: попросит игрок другие варианты — придут свежие.
    state.spiritsUsed = [...new Set([...state.spiritsUsed, ...state.spirits])];
    state.spirits = [];
  }
  if (out.seed) {
    draft.seed = out.seed;
    draft.status = 'generating';
  }
  await deps.storage.saveDraft(draft);
  return { kind: 'reply', text: out.reply, pitch: changed ? out.pitch : null, ready: Boolean(out.seed) };
}

const PEOPLE = 5;

/**
 * Собрать город из «рыбы». Сломалась модель — черновик помечается failed,
 * игрок получает служебное сообщение и может начать заново.
 */
/** Шаги сборки города для полоски прогресса: номер шага и что сейчас делается. */
export type GenesisProgress = (step: number, total: number, label: string) => Promise<void>;

/** Портрет, сановники, список объектов, описания, бриф, сверка, стартовая сцена и готовый город. */
export const GENESIS_STEPS = 8;

/** Есть ли имя в тексте отдельным словом, в любом падеже (по основе). */
/** Раздатчик имён из вынутых генезисом: занятые (жрец, сановники, горожане портрета) пропускает. */
function localNamer(world: World, names: readonly PoolName[], taken: readonly string[]): Namer {
  const used = new Set(taken);
  return {
    known: new Set([...(world.allNames ?? []), ...names.map((n) => n.name), ...world.namePool.map((n) => n.name)]),
    take(gender) {
      const pick = names.find((n) => !used.has(n.name) && n.gender === gender) ?? names.find((n) => !used.has(n.name));
      if (!pick) return null;
      used.add(pick.name);
      return pick.name;
    },
  };
}

/** Дать имена безымянным людям списка; связи и родители идут за новым названием. */
function namePlanPeople(plan: ObjectPlan[], namer: Namer): ObjectPlan[] {
  const renamed = new Map<string, string>();
  for (const o of plan) {
    const name = namePerson(o.type, o.name, namer);
    if (name !== o.name) renamed.set(o.name, name);
  }
  if (!renamed.size) return plan;
  const to = (name: string) => renamed.get(name) ?? name;
  return plan.map((o) => ({ ...o, name: to(o.name), links: o.links.map(to), parent: o.parent ? to(o.parent) : null }));
}

function mentions(text: string, name: string): boolean {
  const stem = name.length > 4 ? name.slice(0, -1) : name;
  return new RegExp(`(^|[^А-ЯЁа-яё])${stem}`).test(text);
}

/** Запасная стартовая сцена, если агент сцены сломался. */
function fallbackIntro(cityName: string, patronName: string): { view: string; priestCall: string[] } {
  return {
    view: `Внизу, в облаках, плывёт твой остров. В его середине лежит город ${cityName}, и в храме горят огни ритуала.`,
    priestCall: [`${patronName}... Ты слышишь меня?`],
  };
}

/** Объекты города из черновиков: связи по именам становятся ссылками в обе стороны. */
function buildObjects(deps: FlowDeps, drafts: readonly GenesisObjectDraft[], day: number, existing: WorldObject[] = []): WorldObject[] {
  const key = (n: string): string => n.trim().toLowerCase();
  const byName = new Map(existing.map((o) => [key(o.name), o]));
  const made = drafts.map((d) => {
    const obj = createObject(deps.rules, {
      id: newId(deps, 'obj'),
      type: d.type,
      name: d.name,
      description: d.description,
      statEffect: objectContribution(deps.rules, d.weight, d.statProfile),
      day,
      hidden: d.hidden,
      arc: d.arc,
    });
    byName.set(key(d.name), obj);
    return obj;
  });
  drafts.forEach((d, i) => {
    const obj = made[i]!;
    if (d.parent) obj.parentId = byName.get(key(d.parent))?.id ?? null;
    for (const name of d.links) {
      const other = byName.get(key(name));
      if (!other || other.id === obj.id) continue;
      if (!obj.refs.includes(other.id)) obj.refs.push(other.id);
      if (!other.refs.includes(obj.id)) other.refs.push(obj.id);
    }
  });
  return made;
}

export async function runGenesis(deps: FlowDeps, ownerId: string, onProgress?: GenesisProgress): Promise<City | null> {
  const draft = await deps.storage.getDraft(ownerId);
  if (!draft?.seed || draft.status !== 'generating') return null;
  const world = await requireWorld(deps);
  const day = today(deps, world);
  const names = await takeNames(deps, PEOPLE + 10);

  const progress = async (step: number, label: string): Promise<void> => {
    try {
      await onProgress?.(step, GENESIS_STEPS, label);
    } catch (err) {
      deps.log?.warn('genesis_progress_failed', { ownerId, error: String(err) });
    }
  };

  try {
    const seed = draft.seed;
    await progress(0, 'начинаю…');
    // 1. Портрет: свободный текст о городе, скрытая правда, имя и жрец.
    // Стороны жизни по жребию: разнообразие городов приходит данными, а не словами промпта.
    const focus = drawFocus(genesisFocusBook(), deps.random.rng);
    const portrait = await writeCityPortrait(deps.agents, { seed, names, seasonRules: world.season.rules, focus });
    // 2. Сановники: до объектов, чтобы среди объектов не было их двойников.
    await progress(1, 'выбираю сановников…');
    const officers = await writeOfficerNatures(deps.agents, {
      rules: deps.rules,
      cityName: portrait.cityName,
      description: portrait.portrait,
      // Горожане, названные в портрете, станут объектами: сановникам нужны другие имена.
      names: names.filter((n) => n.name !== portrait.priest.name && !mentions(`${portrait.portrait}\n${portrait.hidden}`, n.name)),
      taken: [portrait.priest.name],
    });
    const people = [portrait.priest.name, ...Object.values(officers).map((p) => p.name)];
    const text = { rules: deps.rules, cityName: portrait.cityName, portrait: portrait.portrait, hidden: portrait.hidden, people, patron: seed.patronName };
    // 3–4. Объекты: список со связями, затем описания и вклад.
    await progress(2, 'расставляю места, людей и обычаи…');
    // Безымянные люди из списка получают имена из тех, что генезис держит под рукой.
    const namer = localNamer(world, names, [...people, ...names.filter((n) => mentions(`${portrait.portrait}\n${portrait.hidden}`, n.name)).map((n) => n.name)]);
    const plan = namePlanPeople(await planWorldObjects(deps.agents, text), namer);
    await progress(3, 'описываю каждое место…');
    const objects = buildObjects(deps, await describeWorldObjects(deps.agents, { ...text, plan }), day);
    // 5. Бриф: неизменное в городе, после объектов.
    await progress(4, 'записываю, чем живёт город…');
    const briefInput = {
      cityName: portrait.cityName,
      patronName: seed.patronName,
      patronGender: seed.patronGender,
      description: portrait.portrait,
      hidden: portrait.hidden,
      people,
    };
    const brief = await tryAgent(deps, 'city-brief', () => writeCityBrief(deps.agents, { ...briefInput, objects }), {
      brief: portrait.portrait.slice(0, 2000),
      unknowns: [],
    });
    // 6. Сверка с питчем: пропавшие детали добираются объектами.
    await progress(5, 'сверяю с твоим замыслом…');
    const audit = await tryAgent(deps, 'pitch-auditor', () => auditPitch(deps.agents, { pitch: seed.pitch, brief: brief.brief, objects }), {
      found: [],
      missing: [],
    });
    if (audit.missing.length) {
      const extra = await tryAgent(
        deps,
        'genesis-topup',
        async () => {
          const more = namePlanPeople(await planWorldObjects(deps.agents, { ...text, mustCover: audit.missing, existing: objects.map((o) => o.name) }), namer);
          return buildObjects(deps, await describeWorldObjects(deps.agents, { ...text, plan: more }), day, objects);
        },
        [],
      );
      objects.push(...extra);
      if (extra.length) deps.log?.warn('genesis_topup', { ownerId, missing: audit.missing, added: extra.map((o) => o.name) });
    }
    const stats = genesisStats(deps.rules, objects.map((o) => o.statEffect));
    // Картина острова рисуется параллельно со стартовой сценой; не вышла — город без картины.
    const painting = drawIsland(deps, { name: portrait.cityName, brief: brief.brief, objects }, seed.pitch);
    // 7. Стартовая сцена: вид сверху и первый зов жреца.
    await progress(6, 'жрец готовит ритуал…');
    const visible = objects.filter((o) => !o.hidden);
    const intro = await tryAgent(
      deps,
      'city-intro',
      () =>
        writeCityIntro(deps.agents, {
          cityName: portrait.cityName,
          patronName: seed.patronName,
          patronGender: seed.patronGender,
          brief: brief.brief,
          objects: visible,
          priest: portrait.priest,
        }),
      fallbackIntro(portrait.cityName, seed.patronName),
    );

    // Жрец и сановники — люди-объекты города: их можно потерять, должность тогда занимает преемник.
    const priestObj = createHolder(deps.rules, { id: newId(deps, 'obj'), post: 'priest', ...portrait.priest, day });
    const officerList = createOfficers(deps.rules, officers).map((o) => {
      const obj = createHolder(deps.rules, { id: newId(deps, 'obj'), post: o.office, name: o.name, gender: o.gender, nature: o.nature, day });
      objects.push(obj);
      // Характер-темп сановника бросается при рождении города и от должности не зависит.
      return { ...o, temper: rollTemper(deps.random.rng), objectId: obj.id };
    });
    objects.push(priestObj);
    const city = newCity({
      id: newId(deps, 'city'),
      worldId: world.id,
      ownerId,
      name: portrait.cityName,
      patronName: seed.patronName,
      description: portrait.portrait,
      brief: brief.brief,
      unknowns: brief.unknowns,
      facts: [],
      priest: { ...portrait.priest, objectId: priestObj.id },
      officers: officerList,
      objects,
      stats: stats.stats,
      statScale: stats.statScale,
      statLedger: stats.ledger,
      manaStart: deps.rules.mana.start,
      day,
    });
    const picture = await storeIsland(deps, city.id, await painting);
    if (picture) city.picture = picture;
    const she = portrait.priest.gender === 'female';
    const patronWord = seed.patronGender === 'female' ? 'своей богине-покровительнице' : 'своему богу-покровителю';
    appendChronicle(city, {
      id: newId(deps, 'chr'),
      day,
      text: `${she ? 'Верховная жрица' : 'Верховный жрец'} ${portrait.priest.name} ${she ? 'подготовила' : 'подготовил'} ритуал, и город впервые воззвал к ${patronWord} по имени ${seed.patronName}.`,
      source: 'genesis',
      frontId: null,
    });
    for (const line of intro.priestCall) appendDialog(city, { role: 'priest', text: line, day, kind: 'news' });
    scheduleJob(city, { id: newId(deps, 'job'), kind: 'seed', dueDay: day + deps.rules.seeding.firstStoryDay });

    // Имена из пула, ставшие горожанами-объектами, тоже заняты.
    const used = new Set([...people, ...names.filter((n) => objects.some((o) => mentions(o.name, n.name))).map((n) => n.name)]);
    await returnNames(deps, names.filter((n) => !used.has(n.name)));
    // Местный час игрок мог назвать, пока город поднимался.
    const told = (await deps.storage.getDraft(ownerId))?.dayClock ?? null;
    if (told) {
      city.dayClock = told;
      city.night = isNight(deps.rules, told, day);
    }
    const saved = await deps.storage.saveCity(city);
    await deps.storage.deleteDraft(ownerId);
    await progress(GENESIS_STEPS, 'город готов');
    await sendAll(deps, [
      { ownerId, text: intro.view, kind: 'system', cityId: saved.id },
      ...intro.priestCall.map((line) => ({ ownerId, text: line, kind: 'news' as const, cityId: saved.id })),
    ]);
    return saved;
  } catch (err) {
    deps.log?.warn('genesis_failed', { ownerId, error: String(err) });
    await returnNames(deps, names);
    const fresh = await deps.storage.getDraft(ownerId);
    if (fresh) await deps.storage.saveDraft({ ...fresh, status: 'failed' });
    await sendAll(deps, [{ ownerId, text: 'Город не поднялся: что-то пошло не так. Напиши что-нибудь, и попробуем ещё раз.', kind: 'system', cityId: null }]);
    return null;
  }
}

/** Игрок хочет начать заново: город и черновик удаляются. */
export async function resetPlayer(deps: FlowDeps, ownerId: string): Promise<void> {
  const city = await deps.storage.getCityByOwner(ownerId);
  if (city) await deps.storage.deleteCity(city.id);
  await deps.storage.deleteDraft(ownerId);
}
