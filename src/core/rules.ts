/**
 * Игровые числа и справочники. Источник — config/game.yaml, но core не читает файлы:
 * сюда приходит уже распарсенный объект, а parseRules проверяет его целиком.
 * Отсутствие ключа — ошибка с точным путём, а не молчаливый запасной вариант.
 */

import { z } from 'zod';

export const STAT_IDS = ['prosperity', 'security', 'knowledge', 'influence'] as const;
export type StatId = (typeof STAT_IDS)[number];
export type StatMap = Record<StatId, number>;

export const IMPACT_LEVELS = ['NONE', 'MINOR', 'SIGNIFICANT', 'MAJOR', 'DEFINING'] as const;
export type Impact = (typeof IMPACT_LEVELS)[number];

/** Масштаб истории: узкий случай, общее событие, глава в жизни города, перелом с «до» и «после». */
export const SCALES = ['situation', 'episode', 'crisis', 'rupture'] as const;
export type Scale = (typeof SCALES)[number];

export const DRIFT_BANDS = ['NONE', 'SLOW', 'STEADY', 'FAST'] as const;
export type DriftBand = (typeof DRIFT_BANDS)[number];

export const OBJECT_TYPES = [
  'building',
  'structure',
  'landmark',
  'district',
  'settlement',
  'site',
  'object',
  'resource',
  'organization',
  'community',
  'person',
  'practice',
  'capability',
  'policy',
  'threat',
  'mystery',
] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];

export const OFFICES = ['treasurer', 'marshal', 'keeper', 'chancellor'] as const;
export type Office = (typeof OFFICES)[number];

/** Лестница риска: от полностью предсказуемого дела до затеи против здравого смысла. */
export const RISK_STEPS = ['safe', 'normal', 'hard', 'risky', 'impossible'] as const;
export type RiskStep = (typeof RISK_STEPS)[number];

/** Пять механических форм фронта. */
export const FRONT_FORMS = ['deed', 'tension', 'threat', 'clock', 'find'] as const;
export type FrontForm = (typeof FRONT_FORMS)[number];

/** Классы вклада в стат. «Нет вклада» — отсутствие записи. */
export const GRADES = ['small', 'medium', 'large', 'huge'] as const;
export type Grade = (typeof GRADES)[number];

/** Один эффект объекта на стат: класс и знак. Числа из класса делает только core. */
export interface StatGrade {
  stat: StatId;
  direction: 'up' | 'down';
  size: Grade;
}

/** Позиция одного рычага темпа: медлим, обычно, торопимся. */
export type Tempo = -1 | 0 | 1;
export const TEMPO_WORDS = ['careful', 'steady', 'hurry'] as const;
export type TempoWord = (typeof TEMPO_WORDS)[number];
export function tempoOf(word: TempoWord | null | undefined): Tempo | null {
  return word === 'hurry' ? 1 : word === 'careful' ? -1 : word === 'steady' ? 0 : null;
}

/** Характер сановника: его собственный рычаг темпа. */
export const TEMPERS = ['slow', 'even', 'hasty'] as const;
export type Temper = (typeof TEMPERS)[number];

/** Вердикт Судьи соответствия на стратегию или дело. */
export const VERDICTS = ['spot_on', 'fits', 'off'] as const;
/** Наказ жрецу на беду без ответа покровителя: ставить сразу, ждать слова, только сообщать. */
export const STEWARD_MODES = ['act', 'wait', 'report'] as const;
export type StewardMode = (typeof STEWARD_MODES)[number];
/** Сколько ждать слова покровителя, словами людей. */
export const STEWARD_WAITS = ['days', 'weeks', 'season'] as const;
export type StewardWait = (typeof STEWARD_WAITS)[number];
export type Verdict = (typeof VERDICTS)[number];

/** Отношения дела с объектами города (отпечаток). */
export const RELATIONS = ['occupies', 'linked', 'pressures', 'benefits', 'helps', 'hinders'] as const;
export type Relation = (typeof RELATIONS)[number];

/** Во что выливается осложнение: какой род события соберёт код. */
export const SHAPES = ['tension', 'threat', 'hindrance', 'accident', 'clock', 'opportunity'] as const;
/**
 * Чем помеха бьёт по делу: замедляет работу, съедает срок, делает работу опаснее
 * (ступень риска выше) или портит готовое. Что именно — решает агент по смыслу, силу считает код.
 */
export const HINDRANCE_EFFECTS = ['pace', 'deadline', 'risk', 'outcome'] as const;
export type HindranceEffect = (typeof HINDRANCE_EFFECTS)[number];

/**
 * Чем постоянный объект держит фронт, пока цел: останавливает, замедляет, торопит,
 * делает опаснее, делает безопаснее или меняет исход.
 */
export const HOLD_EFFECTS = ['stop', 'slow', 'hurry', 'riskier', 'safer', 'outcome'] as const;
export type HoldEffect = (typeof HOLD_EFFECTS)[number];
/**
 * Как результат дела влияет на то, что идёт рядом: устраняет причину (фронт закрыт в день
 * готовности) или держит его как якорь, пока цел.
 */
export const LINK_EFFECTS = ['removes', ...HOLD_EFFECTS] as const;
export type LinkEffect = (typeof LINK_EFFECTS)[number];
export type Shape = (typeof SHAPES)[number];

/** Случаи и сила события для веры. */
export const FAITH_CASES = ['harm_willed', 'harm_unguarded', 'harm_averted', 'boon_willed', 'none'] as const;
export type FaithCase = (typeof FAITH_CASES)[number];
export const FAITH_STRENGTHS = ['minor', 'notable', 'grave', 'shock'] as const;
export type FaithStrength = (typeof FAITH_STRENGTHS)[number];

const statId = z.enum(STAT_IDS);
/** Таблица «уровень → значение» с обязательным ключом на каждый уровень. */
function table<K extends string, V extends z.ZodTypeAny>(keys: readonly K[], value: V): z.ZodType<Record<K, z.infer<V>>> {
  return z.object(Object.fromEntries(keys.map((k) => [k, value]))) as unknown as z.ZodType<Record<K, z.infer<V>>>;
}

const byImpact = table(IMPACT_LEVELS, z.number());
const byDrift = table(DRIFT_BANDS, z.number().nonnegative());
const byRiskStep = table(RISK_STEPS, z.number().min(0).max(1));
const byGrade = table(GRADES, z.number().positive());
const byVerdict = table(VERDICTS, z.number().positive());
const byObjectType = table(OBJECT_TYPES, z.number().positive());
const faithRow = table(
  FAITH_CASES.filter((c): c is Exclude<FaithCase, 'none'> => c !== 'none'),
  z.number(),
);

/** Откуда берётся объект в роль записи словаря динамик. */
export const ROLE_SOURCES = [...RELATIONS, 'helper', 'site', 'result', 'nearby', 'same-type', 'struck', 'opponent', 'word'] as const;
export type RoleSource = (typeof ROLE_SOURCES)[number];

/** Двигатель истории: почему сюжет идёт вперёд. Мягкая ось режиссёра. */
export const ENGINES = ['refusal', 'feud', 'discovery', 'betrayal', 'dilemma', 'crisis', 'success', 'ideology', 'opportunity'] as const;
export type Engine = (typeof ENGINES)[number];
/** Где живёт причина. Мягкая ось режиссёра. */
export const SOURCES = ['people', 'custom', 'creature', 'ecology', 'matter', 'sky', 'phenomenon'] as const;
export type Source = (typeof SOURCES)[number];

const dynamicDef = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  enabled: z.boolean(),
  class: z.enum(['bound', 'side', 'plus']),
  when: z.array(z.enum(['milestone', 'completion', 'failure'])),
  light: z.enum(SHAPES).nullable(),
  heavy: z.enum(SHAPES).nullable(),
  from: z.array(z.enum(ROLE_SOURCES)).min(1),
  types: z.array(z.enum(OBJECT_TYPES)),
  hits: z.enum(['parent', 'role', 'result']),
  condition: z.string(),
  skeleton: z.string().min(1),
  helps: z.string(),
  needsNew: z.boolean(),
  newHidden: z.boolean(),
  /** В наброске есть непонятное: у события может быть тайна, которую найдёт поиск. */
  mystery: z.boolean(),
  requires: z.enum(['noLead']).nullable(),
  minStep: z.enum(RISK_STEPS),
  /** Оси режиссёра: двигатель, источник причины, сфера города (её сановник). */
  engine: z.enum(ENGINES),
  source: z.enum(SOURCES),
  sphere: statId,
});

const statDef = z.object({
  id: statId,
  name: z.string().min(1),
  about: z.string().default(''),
  covers: z.string().default(''),
  changeWhen: z.string().default(''),
  scale: z.record(z.string(), z.string()).default({}),
});

const officeDef = z.object({
  office: z.enum(OFFICES),
  statId,
  title: z.string().min(1),
  titleGen: z.string().min(1),
  focus: z.string().default(''),
  strategy: z.string().default(''),
});

export const rulesSchema = z.object({
  time: z.object({
    realHoursPerYear: z.number().positive(),
    /** Ночь игрока: с какого по какой час местного времени, во сколько раз медленнее идут сроки, пояс по умолчанию. */
    night: z.object({
      fromHour: z.number().int().min(0).max(23),
      toHour: z.number().int().min(0).max(23),
      clockFactor: z.number().positive().max(1),
      defaultOffsetHours: z.number().min(-12).max(14),
    }),
  }),
  stats: z.array(statDef).length(STAT_IDS.length),
  statEpithets: z.record(z.string(), z.string()),
  faith: z.object({
    name: z.string(),
    about: z.string(),
    pullPerMonth: z.number().min(0).max(1),
    impulses: table(FAITH_STRENGTHS, faithRow),
  }),
  mana: z.object({
    name: z.string(),
    about: z.string(),
    max: z.number().positive(),
    start: z.number().nonnegative(),
    turnCost: z.number().nonnegative(),
    turnCostWithAction: z.number().nonnegative(),
  }),
  genesis: z.object({
    statBudget: z.number().int().positive(),
    statMin: z.number().int(),
    statMax: z.number().int(),
  }),
  officers: z.array(officeDef).length(OFFICES.length),
  succession: z.object({
    /** Масштабы историй, ставка которых может унести жреца или сановника. */
    lossScales: z.array(z.enum(SCALES)),
  }),
  fronts: z.object({
    impact: z.object({ rawBudget: byImpact }),
    work: z.object({
      unitsPerMonth: z.number().positive(),
      fitFloor: z.number().positive(),
      fitSpan: z.number().nonnegative(),
      profileBonus: z.number().nonnegative(),
    }),
    contribution: byGrade,
    basePrice: z.object({ edit: z.number().positive(), fact: z.number().positive(), byType: byObjectType }),
    scale: z
      .array(z.object({ id: z.string().min(1), upTo: z.number().positive().nullable(), milestones: z.number().int().positive() }))
      .min(1),
    occupiedShare: z.number().min(0).max(1),
    verdict: byVerdict,
    tempoStep: z.number().min(0).max(0.3),
    helper: z.object({ unitsPerMonth: z.number().positive(), maxShare: z.number().positive() }),
    hindrance: z.object({ unitsPerMonth: z.number().negative(), removalShare: z.number().positive(), removalMin: z.number().positive(), deadlineShare: z.number().min(0).max(1) }),
    /** Якорь: объект держит фронт, пока цел. Беда со сроком идёт медленнее или быстрее, дело получает или теряет работу. */
    hold: z.object({
      slowFactor: z.number().positive().max(1),
      hurryFactor: z.number().min(1),
      unitsPerMonth: z.number().positive(),
      /** Цена якоря: доля остатка шкалы фронта, который он держит на пользу городу. */
      price: z.object({ stop: z.number().positive(), slow: z.number().positive(), hurry: z.number().positive(), safer: z.number().positive(), outcome: z.number().positive() }),
      /** Якорь «на слове» стоит эту долю от прочного. */
      wordShare: z.number().positive().max(1),
      priceMin: z.number().positive(),
      /** Смягчённый удар: какая доля прежнего удара остаётся, пока якорь цел. */
      softenKeep: z.number().min(0).max(1),
      /** Найденное на старте дела (стоящее рядом помогает или мешает) меняет скорость ведущего не больше этой доли. */
      foundCap: z.number().min(0).max(1),
    }),
    push: z.object({ share: z.number().positive(), min: z.number().positive() }),
    detour: z.object({ maxCapacity: z.number().positive() }),
    threat: z.object({ capacityShare: z.number().positive(), boundShare: z.number().positive(), capacityMin: z.number().positive() }),
    tension: z.object({
      quenchShare: z.number().positive(),
      sideQuenchShare: z.number().positive(),
      quenchMin: z.number().positive(),
      burstMonthsMin: z.number().int().positive(),
      burstMonthsMax: z.number().int().positive(),
    }),
    opportunity: z.object({ capacityShare: z.number().positive(), capacityMin: z.number().positive() }),
    deadlines: z.object({ ownRiskMonths: z.number().positive(), worldMonths: z.number().positive(), unitsPerMonth: z.number().positive(), slack: z.number().min(1) }),
    risk: z.object({
      chance: byRiskStep,
      heavyShare: byRiskStep,
      /** Недостижимое дело: каждая N-я беда заменяется находкой. */
      plusEvery: z.number().int().positive(),
      accidentLoss: z.number().min(0).max(1),
    }),
    outcome: z.object({ asPlanned: z.number().nonnegative(), twist: z.number().nonnegative() }),
    director: z.object({
      /** Плейтест: заготовки и заказы свободному автору выбираются равновероятно, без вкуса режиссёра. */
      uniform: z.boolean(),
      freshWeight: z.number().positive(),
      freshDays: z.number().int().positive(),
      fitterCalls: z.number().int().positive(),
      windowDays: z.number().int().positive(),
      repeatPenalty: z.number().nonnegative(),
      loadPenalty: z.number().nonnegative(),
      mysteryShare: z.number().min(0).max(1),
      mysteryBoost: z.number().min(1),
      calmTroubles: z.number().int().positive(),
      /** Насколько тяга объекта умножает его вес в жребии осложнений: 1 + pullWeight × тяга. */
      pullWeight: z.number().nonnegative(),
      /** Противник дела (сторона, которой результат во вред) охотнее становится участником осложнения: вес × opponentWeight. */
      opponentWeight: z.number().positive(),
      /** Вещь, которая держит фронт на слове (слух, уговор, перемирие), охотнее становится участником осложнения: вес × wordWeight. */
      wordWeight: z.number().positive(),
      /** Поток бед: сколько сановников и какую долю их времени беды должны занимать при хорошей игре. */
      pressure: z.object({ officers: z.number().positive(), share: z.number().min(0).max(1), verdict: z.enum(VERDICTS), windowMonths: z.number().int().positive() }),
      plusBase: z.number().min(0).max(1),
      plusMax: z.number().min(0).max(1),
      engines: z.record(z.enum(ENGINES), z.string().min(1)),
      sources: z.record(z.enum(SOURCES), z.string().min(1)),
      spheres: z.record(z.enum(STAT_IDS), z.string().min(1)),
      /** Вкус к источнику причины: множитель веса жребия. Больше единицы — такие истории желаннее. */
      sourceTaste: z.record(z.enum(SOURCES), z.number().positive()),
    }),
    /** Жрец сам ставит свободного сановника на беду без ведущего по наказу покровителя. */
    steward: z.object({
      mode: z.enum(STEWARD_MODES),
      wait: z.enum(STEWARD_WAITS),
      waitDays: table(STEWARD_WAITS, z.number().int().nonnegative()),
      verdict: z.enum(VERDICTS),
      /** Сановник, которого жрец поставил сам, только сдерживает беду: её срок идёт во столько раз медленнее. */
      holdFactor: z.number().positive().max(1),
      /** Ночью жрец ставит сановника сразу и копит вести до утра. */
      night: z.boolean(),
      /** Не беспокоить по пустякам: мелкие истории жрец решает сам и молча. */
      quiet: z.boolean(),
      /** Сколько поручений с условием может стоять в очереди сразу. */
      conditionsMax: z.number().int().nonnegative(),
    }),
    failure: z.object({ chance: z.number().min(0).max(1), heavyShare: z.number().min(0).max(1) }),
    refresh: z.object({ maxFronts: z.number().int().nonnegative() }),
    /** Дело на волоске: срок, который кончил бы почти готовое дело, один раз ждёт его до maxDays. */
    grace: z.object({ share: z.number().min(0).max(1), maxDays: z.number().int().nonnegative() }),
    /** Шаг истории не идёт отдельной вестью, если о той же истории уже сказали за последние столько дней. */
    storyNewsGapDays: z.number().int().nonnegative(),
    /** Способ не ведёт к призу поиска: на какой доле работа останавливается и ждёт слова. */
    reachEdgeShare: z.number().gt(0).lt(1),
    unattainableWarnDays: z.number().int().positive(),
    objects: z.object({
      nameMax: z.number().int().positive(),
      descriptionMax: z.number().int().positive(),
      /** Виды объектов, которые после беды остаются в городе выбывшими и ждут восстановления. */
      keepLost: z.array(z.enum(OBJECT_TYPES)),
      /** Сколько строк памяти хранит объект. */
      logMax: z.number().int().positive(),
    }),
    genesisObjects: z.object({
      minCount: z.number().int().positive(),
      maxCount: z.number().int().positive(),
      profileRange: z.number().positive(),
    }),
    dynamics: z.array(dynamicDef),
  }),
  seeding: z.object({
    activeStories: z.number().int().nonnegative(),
    checkEveryDays: z.number().int().positive(),
    /** Не чаще: после посаженной истории следующая не раньше стольких дней. */
    storyGapDays: z.number().int().nonnegative(),
    firstStoryDay: z.number().int().nonnegative(),
    dormantDays: z.number().int().positive(),
    freeMaxFronts: z.number().int().positive(),
    freeMaxDrifting: z.number().int().nonnegative(),
    freeMaxImpact: z.enum(IMPACT_LEVELS),
    namesPerCall: z.number().int().nonnegative(),
    capacity: byImpact,
    driftMonths: byDrift,
    /**
     * Масштаб истории: budget — пункты статов, которые история ставит на кон (удар бед и отдельно выигрыш);
     * pull — тяга, которую получают её объекты; pullDays — за сколько дней тяга сходит на нет (null — не сходит);
     * weight — вес жребия масштаба для истории по зерну.
     */
    scale: table(SCALES, z.object({ budget: z.number().positive(), acts: z.number().int().positive(), pull: z.number().nonnegative(), pullDays: z.number().int().positive().nullable(), weight: z.number().nonnegative() })),
    freeMaxScale: z.enum(SCALES),
    /** Ёмкость фронта с выигрышем: доля выигрыша в пунктах. */
    gainShare: z.number().positive(),
    /** Окно истории-возможности в месяцах: не взялись и не довели — она уходит. */
    chanceMonths: z.number().positive(),
    /** Каждая N-я посаженная история берёт в роль узел с прошлым, если такой есть. Ноль — никогда. */
    nodeEvery: z.number().int().nonnegative(),
  }),
  priest: z.object({ dialogDepth: z.number().int().positive() }),
});

export type Rules = z.infer<typeof rulesSchema>;
export type StatDef = Rules['stats'][number];
export type OfficeDef = Rules['officers'][number];
export type Dynamic = Rules['fronts']['dynamics'][number];

/** Проверить сырой объект правил. Бросает ошибку с путём до первого кривого ключа. */
export function parseRules(raw: unknown): Rules {
  const parsed = rulesSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? issue.path.join('.') : '?';
    throw new Error(`правила игры: ${where}: ${issue?.message ?? 'неверно'}`);
  }
  const rules = parsed.data;
  const ids = new Set(rules.stats.map((s) => s.id));
  if (ids.size !== STAT_IDS.length) throw new Error('правила игры: stats: id статов повторяются');
  const offices = new Set(rules.officers.map((o) => o.office));
  if (offices.size !== OFFICES.length) throw new Error('правила игры: officers: должности повторяются');
  const g = rules.genesis;
  if (g.statMin * STAT_IDS.length > g.statBudget || g.statMax * STAT_IDS.length < g.statBudget) {
    throw new Error('правила игры: genesis: бюджет не влезает в коридор statMin..statMax');
  }
  const go = rules.fronts.genesisObjects;
  if (go.minCount > go.maxCount) throw new Error('правила игры: fronts.genesisObjects: minCount > maxCount');
  const f = rules.fronts;
  if (f.scale.at(-1)?.upTo != null) throw new Error('правила игры: fronts.scale: последняя ступень должна быть без верхней границы');
  if (f.scale.slice(0, -1).some((row) => row.upTo == null)) throw new Error('правила игры: fronts.scale: без границы только последняя ступень');
  if (f.tension.burstMonthsMin > f.tension.burstMonthsMax) throw new Error('правила игры: fronts.tension: burstMonthsMin > burstMonthsMax');
  if (f.outcome.asPlanned + f.outcome.twist <= 0) throw new Error('правила игры: fronts.outcome: веса исходов нулевые');
  const dyn = new Set(f.dynamics.map((d) => d.id));
  if (dyn.size !== f.dynamics.length) throw new Error('правила игры: fronts.dynamics: id записей повторяются');
  return rules;
}

export function emptyStatMap(): StatMap {
  return { prosperity: 0, security: 0, knowledge: 0, influence: 0 };
}

export function isImpact(raw: unknown): raw is Impact {
  return typeof raw === 'string' && (IMPACT_LEVELS as readonly string[]).includes(raw);
}

export function impactRank(level: Impact): number {
  return IMPACT_LEVELS.indexOf(level);
}
