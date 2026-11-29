/**
 * День города: разобрать задания, чей срок наступил, в порядке наступления.
 *
 *   front_event — ближайшее событие фронта: веха, завершение, срок или месячный бросок;
 *   seed        — проверить, хватает ли городу живых историй.
 *
 * Время не тикает: задание стоит на дне, когда фронт дойдёт до события при нынешней
 * скорости. Скорость меняется — задание переставляется.
 */

import type { City, Front, Job, StakeOp, World, WorldObject } from '../core/city.js';
import { claimJob, completeJob, dueJobs, failJob, pruneJobs, recoverRunningJobs, scheduleJob } from '../core/jobs.js';
import { dayClockAt, dayClockFromLocal, isNight, nextBoundary } from '../core/world/night.js';
import { accrueMana } from '../core/mana.js';
import { DAYS_PER_MONTH } from '../core/time.js';
import { describeChanges, type Change } from '../core/world/changes.js';
import { tensionToThreat } from '../core/world/complications.js';
import { dueEvent, findFront, frontGist, frontObjectIds, neighbors, closeFront, settleProgress, shareDone, graceDay } from '../core/world/fronts.js';
import { attachedTo, findObject, deleteWithChildren, scalePull } from '../core/world/objects.js';
import { fillOffices } from './succession.js';
import { closeAssignment, leadOf } from '../core/world/assignments.js';
import { prizeOf } from '../core/world/hidden.js';
import { biting, effectOf, hindrancesOf } from '../core/world/hindrance.js';
import { applyStake } from '../core/world/stake.js';
import { rememberSides } from '../core/world/seamless.js';
import { themeNames } from '../core/world/themes.js';
import type { OutboundMessage } from '../ports/notifier.js';
import type { ObjectBrief } from '../agents/_shared/blocks.js';
import { judgeAlignment } from '../agents/alignment-judge/run.js';
import { writeBeat, type Beat } from '../agents/beat-writer/run.js';
import { rewriteDescription } from '../agents/description-rewriter/run.js';
import { resolveEvent, type Resolution } from '../agents/resolver/run.js';
import { tagThemes } from '../agents/theme-tagger/run.js';
import { appraise, briefOf, leadLabel, situationOf, workWords } from './briefs.js';
import { morningNews, record, storyFrontIds, type Happening } from './chronicle.js';
import { runSteward } from './steward.js';
import { complicateRolled, describeHits, refreshAfterChange, resolveModify, rollFor, rollForFailure } from './complications.js';
import { newId, requireWorld, sendAll, today, tryAgent, withNamer, type FlowDeps } from './context.js';
import { faithEvent, refreshAllFronts, willWords } from './fronts.js';
import { autoStage, autoStageBlock } from './will.js';
import { seedStories } from './seeding.js';

/** Сколько заданий разбирать за один проход, чтобы проход не тянулся вечно. */
const MAX_JOBS_PER_PASS = 50;
const MAX_PARTICIPANTS = 6;
/** Скольким соседним делам предложить готовый результат в помощь. */
const MAX_NEIGHBORS = 2;

function stakeCtx(deps: FlowDeps, front: Pick<Front, 'id' | 'scale' | 'origin'>, day: number) {
  // Жреца и сановника уносит только крупная история или воля покровителя.
  const holderLoss = front.origin === 'player' || Boolean(front.scale && deps.rules.succession.lossScales.includes(front.scale));
  return { day, newId: (p: string) => newId(deps, p), frontId: front.id, pull: scalePull(deps.rules, front.scale, day), holderLoss, namer: deps.namer ?? null };
}

/** Кого событие касается: объекты отпечатка, участники, цели ставок. Без места работ. */
function participants(city: City, front: Front): ObjectBrief[] {
  return frontObjectIds(front)
    .filter((id) => id !== front.siteId)
    .map((id) => findObject(city, id))
    .filter((o): o is WorldObject => Boolean(o) && o?.status === 'active' && !o.hidden)
    .slice(0, MAX_PARTICIPANTS)
    .map((o) => briefOf(o));
}

/** Что получится в конце, словами: чтобы вехи вели к результату. */
function resultWords(city: City, front: Front): string | null {
  // Способ, который даёт только знание или только вид снаружи, ведёт к своему итогу, а не к призу.
  const reach = leadOf(city, front.id)?.reach ?? null;
  if (reach?.mode === 'edge' && prizeOf(city, front).length) return `работа дойдёт до того, что видно снаружи: ${reach.how}`;
  if (reach?.mode === 'know') {
    const prize = prizeOf(city, front);
    if (prize.length) return `узнают, что есть: ${prize.map((o) => `${o.name}. ${o.description}`).join(' ')} Узнают так: ${reach.how} Само оно останется ${reach.barrier ?? 'вне досягаемости'}, туда никто не входит`;
  }
  for (const op of front.stake) {
    if (op.op === 'create') return `${op.object.name}. ${op.object.description}`;
    if (op.op === 'fact') return op.text;
    if (op.op === 'attach') return `делу помогут: ${op.object.name}. ${op.object.description}`;
    if (op.op === 'reveal') {
      const hidden = findObject(city, op.target);
      if (hidden) return `откроется: ${hidden.name}. ${hidden.description}`;
      continue;
    }
    if (op.op === 'progress') {
      const pushed = findFront(city, op.frontId);
      if (!pushed || pushed.status !== 'active') continue;
      return `шаг к развязке «${pushed.title}»`;
    }
    if (op.op === 'revalue' || op.op === 'modify' || op.op === 'delete') {
      const target = findObject(city, op.target);
      if (!target) continue;
      if (op.op === 'delete') return `${target.name} исчезнет`;
      const how = op.op === 'modify' ? op.intent : op.description;
      return how ? `${target.name}. ${how}` : `${target.name} станет иным`;
    }
  }
  return null;
}

/** Что случилось по ставке, словами кода: Развязчик пишет вокруг этого. */
function consequenceWords(city: City, ops: readonly StakeOp[]): string | null {
  const parts: string[] = [];
  for (const op of ops) {
    switch (op.op) {
      case 'revalue':
        parts.push(`задето: ${findObject(city, op.target)?.name ?? 'часть города'}`);
        break;
      case 'delete':
        parts.push(`утрачено: ${findObject(city, op.target)?.name ?? 'часть города'}`);
        break;
      case 'retire':
        parts.push(`${op.forever ? 'ушло из города насовсем' : 'больше не служит городу'}: ${findObject(city, op.target)?.name ?? 'часть города'}`);
        break;
      case 'create':
        parts.push(`появилось: ${op.object.name}`);
        break;
      case 'rollback':
        parts.push('дело, которому это грозило, откатилось на шаг назад');
        break;
      case 'cancel':
        parts.push('дело, которому это грозило, остановлено');
        break;
      case 'attach':
        parts.push(op.rate < 0 ? `делу теперь мешает: ${op.object.name}` : `делу теперь помогает: ${op.object.name}`);
        break;
      case 'fact':
        parts.push(`стало известно: ${op.text}`);
        break;
      case 'stats':
        parts.push('город ощутил это на себе');
        break;
      default:
        break;
    }
  }
  return parts.length ? parts.join('; ') : null;
}

/** Проект, чьё дело оборвалось, тоже оборван. */
function syncProjects(city: City): void {
  for (const project of city.projects) {
    if (project.status !== 'running' || !project.frontId) continue;
    const front = findFront(city, project.frontId);
    if (front && front.status === 'active') continue;
    project.status = 'cancelled';
    project.frontId = null;
  }
}

/** Одно последствие развязки, которое выбрал Развязчик, исполняет код. */
async function applyEffect(deps: FlowDeps, city: City, front: Front, resolution: Resolution, day: number): Promise<Change[]> {
  const ctx = stakeCtx(deps, front, day);
  if (resolution.effect === 'fact') return applyStake(deps.rules, city, [{ op: 'fact', text: resolution.fact }], ctx).changes;
  if (resolution.effect === 'link') return applyStake(deps.rules, city, [{ op: 'link', a: resolution.a, b: resolution.b }], ctx).changes;
  if (resolution.effect === 'gone') return applyStake(deps.rules, city, [{ op: 'delete', target: resolution.objectId }], ctx).changes;
  if (resolution.effect === 'trace') {
    const { points } = await appraise(deps, city, resolution.trace);
    return applyStake(deps.rules, city, [{ op: 'create', object: { ...resolution.trace, points, refs: front.footprint.map((f) => f.objectId) } }], ctx).changes;
  }
  return [];
}

/**
 * Записать случившееся и обновить дела, которых коснулась перемена.
 * `source` — перемены самой ставки: обновление идёт только от них, а не от осложнений,
 * которые родились в том же событии. Сами перемены новых фронтов не рождают:
 * последствия рождает фронт в свои моменты (веха, завершение, срыв) через словарь динамик.
 */
async function finish(deps: FlowDeps, city: City, h: Happening, source: readonly Change[], except: string[], out: OutboundMessage[]): Promise<void> {
  syncProjects(city);
  const msg = await record(deps, city, h);
  if (msg) out.push(msg);
  // Делу рядом важно, что стало с людьми, местами и вещами, а не как это отозвалось в жизни города.
  // Опора, вставшая или павшая, живёт своей связью и в описании дела не нужна: иначе беда,
  // которую опора остановила, переписывается как уже решённая.
  const lines = describeChanges(deps.rules, source.filter((c) => c.kind !== 'front_held' && c.kind !== 'front_freed'))
    .filter((l) => !l.startsWith('В жизни города'))
    .map((l) => l.replace(/\. В жизни города: .*$/, ''));
  await refreshAfterChange(deps, city, source, except, lines.length ? lines.join('. ') : h.gist, h.day);
}

// ───────────────────────────── веха ─────────────────────────────

/** Последние записи хроники об этом деле: новая веха продолжает их, а не пересказывает. */
function earlierBeats(city: City, front: Front): string[] {
  // Осложнение родилось из родителя: его прошлое — и последние записи родителя.
  const ids = new Set([...storyFrontIds(city, front.id), ...(front.parentId ? [front.parentId] : [])]);
  // Побочная беда без родителя: её рождение записано днём появления.
  return city.chronicle
    // Строка наказа — для покровителя, а не событие истории: рассказчики о ней узнают от ведущего.
    .filter((e) => e.source !== 'steward')
    .filter((e) => (e.frontId != null && ids.has(e.frontId)) || (front.origin === 'complication' && e.day === front.createdDay))
    .slice(-3)
    .map((e) => e.text);
}

async function onMilestone(deps: FlowDeps, city: City, front: Front, day: number, out: OutboundMessage[]): Promise<void> {
  front.milestonesFired += 1;
  const lead = leadLabel(city, front, true);
  // Работа над посаженной историей сначала находит улики, потом застаёт события. Улики делятся
  // на вехи до развязки поровну: актов у истории может быть меньше, чем улик.
  const hidden = front.script?.clues.filter((c) => !c.revealed) ?? [];
  const clues = hidden.slice(0, Math.ceil(hidden.length / Math.max(1, front.milestones - front.milestonesFired)));
  const clue = clues[0] ?? null;
  const event = clue ? null : (front.script?.events.find((e) => !e.fired) ?? null);
  const reveal = clues.length ? clues.map((c) => c.fact).join(' ') : (event?.description ?? null);
  const beat = await tryAgent<Beat>(
    deps,
    'beat-writer',
    () =>
      writeBeat(deps.agents, {
        title: frontGist(front),
        description: workWords(front),
        share: shareDone(front, day),
        lead: lead.label,
        manner: lead.manner,
        result: front.unattainable ? null : resultWords(city, front),
        reveal,
        allowed: reveal ? ['none', 'reveal'] : ['none'],
        before: earlierBeats(city, front),
      }),
    { text: reveal ?? `Работа идёт: ${frontGist(front)}.`, effect: reveal ? 'reveal' : 'none' },
  );
  const changes: Change[] = [];
  if (beat.effect === 'reveal') {
    if (event) event.fired = true;
    for (const c of clues) {
      c.revealed = true;
      changes.push(...applyStake(deps.rules, city, [{ op: 'fact', text: c.fact }], stakeCtx(deps, front, day)).changes);
    }
  }
  const rolled = front.origin === 'player' ? rollFor(deps, city, front) : null;
  const trouble = await complicateRolled(deps, city, front, rolled, { moment: 'milestone' }, day);
  if (trouble) changes.push(...trouble.changes);
  // Акт истории: сановник довёл этап и возвращается с ним; дальше история ждёт слова покровителя,
  // а беда тем временем идёт своим сроком. Так история проходит за несколько приказов, а не за один.
  const act = front.origin === 'story' ? leadOf(city, front.id) : null;
  const paused = Boolean(act && !act.hold && !act.paused);
  if (act && paused) {
    closeAssignment(city, act, day);
    front.waitingSince = day;
  }
  const msg = await record(deps, city, {
    gist: [beat.text, trouble?.gist].filter(Boolean).join(' '),
    changes,
    source: 'milestone',
    frontId: front.id,
    day,
    kind: paused ? 'act' : 'beat',
    officer: lead.officer,
    // Шаг своего дела покровитель видит в ответах жреца; весть о нём нужна, когда шаг что-то открыл
    // или принёс осложнение. Иначе вести о ходе работ заслоняют события города.
    announce: front.origin !== 'player' || beat.effect === 'reveal' || Boolean(trouble),
  });
  if (msg) out.push(msg);
}

// ───────────────────────────── завершение ─────────────────────────────

/** Беду отвели: угроза снята или напряжение погашено до прорыва. */
function hiddenRefs(city: City, front: Front): WorldObject[] {
  return front.refs.flatMap((id) => {
    const o = findObject(city, id);
    return o && o.status === 'active' && o.hidden ? [o] : [];
  });
}

/** Развязка истории всегда оставляет в мире узел для следующей: «следа нет» у неё не бывает. У осложнения как выйдет. */
function endings(front: Front): Array<'none'> {
  return front.origin === 'story' ? [] : ['none'];
}

async function avert(deps: FlowDeps, city: City, front: Front, day: number, out: OutboundMessage[]): Promise<void> {
  const lead = leadLabel(city, front, true);
  const will = willWords(city, front);
  // Скрытый виновник осложнения открывается, когда беду отвели: тайна осложнения в этом и состоит.
  const unmasked = front.origin === 'complication' ? applyStake(deps.rules, city, hiddenRefs(city, front).map((o) => ({ op: 'reveal' as const, target: o.id })), stakeCtx(deps, front, day)).changes : [];
  const culprits = unmasked.flatMap((c) => (c.kind === 'object_revealed' ? [`${c.name}: ${c.description ?? ''}`.trim()] : []));
  const description = culprits.length ? `${front.description} Выяснилось, кто за этим стоял: ${culprits.join('; ')}.` : front.description;
  const helpers = attachedTo(city, front.id).filter((o) => o.temporary && (o.attach?.rate ?? 0) > 0);
  const people = [...participants(city, front), ...helpers.map((o) => briefOf(o))];
  const resolution = await tryAgent<Resolution>(
    deps,
    'resolver',
    () =>
      resolveEvent(deps.agents, {
        before: earlierBeats(city, front),
        title: frontGist(front),
        description,
        ending: 'averted',
        consequence: null,
        participants: people,
        keepable: helpers.map((h) => h.id),
        lead: lead.label,
        manner: lead.manner,
        allowed: [...endings(front), 'fact', 'gone', ...(people.length >= 2 ? (['link'] as const) : []), ...(helpers.length ? (['keep'] as const) : [])],
      }),
    { text: `Обошлось: ${frontGist(front)}.`, effect: 'none' },
  );
  const changes: Change[] = [...unmasked];
  // Того, кого решено оставить городу, надо отвязать до закрытия фронта: иначе он исчезнет вместе с ним.
  if (resolution.effect === 'keep') {
    const kept = findObject(city, resolution.objectId);
    if (kept && kept.status === 'active') {
      kept.temporary = false;
      kept.attach = null;
      kept.parentId = null;
      kept.freshDay = day;
      changes.push({ kind: 'object_created', objectId: kept.id, name: kept.name, type: kept.type, points: { prosperity: 0, security: 0, knowledge: 0, influence: 0 }, temporary: false, hidden: false });
    }
  }
  changes.push(...closeFront(deps.rules, city, front, 'done', day, { outcome: 'averted' }));
  changes.push(...(await applyEffect(deps, city, front, resolution, day)));
  await faithEvent(deps, city, { event: resolution.text, will, day });
  await finish(deps, city, { gist: resolution.text, changes, source: 'completion', frontId: front.id, day, kind: 'resolution', officer: lead.officer, announce: true }, changes, [front.id], out);
}

/** Атомарное дело сделано: его ставка двигает родителя, а бросок риска идёт против родителя. */
async function completeDeed(deps: FlowDeps, city: City, front: Front, day: number, out: OutboundMessage[]): Promise<void> {
  const parent = front.parentId ? findFront(city, front.parentId) : null;
  const target = parent && parent.status === 'active' ? parent : null;
  const lead = leadLabel(city, front, true);
  const result = resultWords(city, front);
  const rolled = target && target.origin === 'player' ? rollFor(deps, city, front, target) : null;
  const changes = closeFront(deps.rules, city, front, 'done', day);
  changes.push(...applyStake(deps.rules, city, front.stake, stakeCtx(deps, target ?? front, day)).changes);
  // Задание — часть большого дела: в списке перемен и в сути видно, что большое дело идёт дальше.
  if (target && !changes.some((c) => c.kind === 'front_moved' && c.frontId === target.id)) changes.push({ kind: 'front_moved', frontId: target.id, title: frontGist(target), how: front.stake.some((op) => op.op === 'progress') ? 'pushed' : front.stake.some((op) => op.op === 'delete') ? 'cleared' : 'helped' });
  // Задание приближает большое дело, но не решает его: найденное и узнанное приходит только с вехами большого дела.
  const description = target
    ? `${front.description}. Это шаг в работе над «${target.title}»: ответ и итог «${target.title}» ещё впереди.`
    : front.description;
  const beat = await tryAgent<Beat>(
    deps,
    'beat-writer',
    () => writeBeat(deps.agents, { title: frontGist(front), description, share: 1, lead: lead.label, manner: lead.manner, result, reveal: null, allowed: ['none'] }),
    { text: `Сделано: ${frontGist(front)}.`, effect: 'none' },
  );
  const trouble = target ? await complicateRolled(deps, city, target, rolled, { moment: 'milestone' }, day) : null;
  await finish(
    deps,
    city,
    { gist: [beat.text, trouble?.gist].filter(Boolean).join(' '), changes: [...changes, ...(trouble?.changes ?? [])], source: 'completion', frontId: target?.id ?? front.id, day, kind: 'beat', officer: lead.officer, announce: true },
    changes,
    [front.id, ...(target ? [target.id] : [])],
    out,
  );
}

/** Недостижимое дело дошло до последней вехи: крах со следом. */
async function collapse(deps: FlowDeps, city: City, front: Front, day: number, out: OutboundMessage[]): Promise<void> {
  const lead = leadLabel(city, front, true);
  const resolution = await tryAgent<Resolution>(
    deps,
    'resolver',
    () =>
      resolveEvent(deps.agents, {
        before: earlierBeats(city, front),
        title: frontGist(front),
        description: front.description,
        ending: 'collapsed',
        consequence: front.unattainable,
        participants: participants(city, front),
        keepable: [],
        lead: lead.label,
        manner: lead.manner,
        allowed: ['fact', 'trace'],
      }),
    { text: `Затея рухнула: ${frontGist(front)}. ${front.unattainable ?? ''}`.trim(), effect: 'none' },
  );
  const changes = closeFront(deps.rules, city, front, 'failed', day);
  changes.push(...(await applyEffect(deps, city, front, resolution, day)));
  await faithEvent(deps, city, { event: resolution.text, will: 'Дело велел бог, хотя его предупреждали, что довести его до конца город не сможет.', day });
  await finish(deps, city, { gist: resolution.text, changes, source: 'completion', frontId: front.id, day, kind: 'resolution', officer: lead.officer, announce: true }, changes, [front.id], out);
}

/** Исход с подвохом: результат выходит не таким, как ждали. Переписчик и Оценщик вклада дают, каким именно. */
async function applyTwist(deps: FlowDeps, city: City, ops: readonly StakeOp[], twist: string): Promise<StakeOp[]> {
  const out: StakeOp[] = [];
  const rewrite = (name: string, description: string) =>
    tryAgent(deps, 'description-rewriter', () => rewriteDescription(deps.agents, { name, description, change: twist }), description);
  for (const op of ops) {
    if (op.op === 'create' && op.result) {
      const description = await rewrite(op.object.name, op.object.description);
      const { points } = await appraise(deps, city, { type: op.object.type, name: op.object.name, description }, { points: op.object.points, event: twist });
      out.push({ ...op, object: { ...op.object, description, points } });
    } else if (op.op === 'revalue') {
      const target = findObject(city, op.target);
      if (!target) continue;
      const description = await rewrite(target.name, op.description ?? target.description);
      const { points } = await appraise(deps, city, { type: target.type, name: target.name, description }, { points: op.points, event: twist });
      out.push({ ...op, points, description });
    } else {
      out.push(op);
    }
  }
  out.push({ op: 'fact', text: twist });
  return out;
}

/** Готовый результат может оказаться кстати соседнему делу: тогда он становится его постоянным помощником. */
async function offerHelp(deps: FlowDeps, city: City, result: WorldObject, near: readonly Front[]): Promise<Change[]> {
  for (const front of near) {
    if (front.status !== 'active' || result.attach) break;
    const moves = front.key?.moves ?? [];
    if (!moves.length) continue;
    const ruling = await tryAgent(
      deps,
      'alignment-judge',
      () => judgeAlignment(deps.agents, { situation: situationOf(front), moves, proposal: `В городе появилось новое, и его пускают в ход: ${result.name}. ${result.description}` }),
      { verdict: 'fits' as const, matchedMove: null },
    );
    if (ruling.verdict !== 'spot_on') continue;
    result.attach = { frontId: front.id, rate: deps.rules.fronts.helper.unitsPerMonth };
    return [{ kind: 'front_moved', frontId: front.id, title: frontGist(front), how: 'helped' }];
  }
  return [];
}

/** Шкала заполнена: дело, поиск или удобный случай приносят свою ставку. */
async function complete(deps: FlowDeps, city: City, front: Front, day: number, out: OutboundMessage[]): Promise<void> {
  const lead = leadLabel(city, front, true);
  const will = willWords(city, front);
  const expected = resultWords(city, front);
  const rolled = front.origin === 'player' ? rollFor(deps, city, front) : null;
  const twist = front.key?.twist ?? null;
  const reach = leadOf(city, front.id)?.reach ?? null;
  let ops = await resolveModify(deps, city, front.stake, (front.description || frontGist(front)));
  // Способ дал знание без доступа: найденное открывается, но город до него ещё не добрался.
  if (reach?.mode === 'know') ops = ops.map((op) => (op.op === 'reveal' ? { ...op, unreached: reach.barrier ?? 'вне досягаемости' } : op));
  if (twist) ops = await applyTwist(deps, city, ops, twist);
  // Помеха, которую так и не обошли и которая бьёт по итогу, оставляет в готовом свой след.
  for (const flaw of hindrancesOf(city, front.id).filter((o) => biting(o) && effectOf(o) === 'outcome')) {
    ops = await applyTwist(deps, city, ops, `В готовом остался след того, что мешало работе: ${flaw.name}. ${flaw.description}`);
  }
  const near = neighbors(city, front)
    .filter((n) => n.capacity > 0)
    .slice(0, MAX_NEIGHBORS);

  const changes = closeFront(deps.rules, city, front, 'done', day);
  const applied = applyStake(deps.rules, city, ops, stakeCtx(deps, front, day));
  changes.push(...applied.changes);
  rememberSides(deps.rules, city, front, day);
  const result = applied.resultId ? findObject(city, applied.resultId) : null;
  // Что дело узнало: это и есть его итог, рассказчик называет его прямо.
  const found = front.stake.some((op) => op.op === 'uncover') ? (foundWords(applied.changes) ?? NOTHING_FOUND) : null;
  if (result) {
    result.themes = await tryAgent(deps, 'theme-tagger', () => tagThemes(deps.agents, { subject: briefOf(result), themes: themeNames(city) }), []);
  }

  const project = front.projectId ? (city.projects.find((p) => p.id === front.projectId) ?? null) : null;
  let finished = true;
  if (project) {
    project.frontId = null;
    project.stageIndex += 1;
    finished = project.stageIndex >= project.stages.length;
    project.status = finished ? 'done' : 'waiting';
  }
  const next = project && !finished ? project.stages[project.stageIndex] : null;

  const beat = await tryAgent<Beat>(
    deps,
    'beat-writer',
    () =>
      writeBeat(deps.agents, {
        title: frontGist(front),
        description: front.description,
        share: 1,
        lead: lead.label,
        manner: lead.manner,
        result: expected,
        reveal: [twist, found].filter(Boolean).join(' ') || null,
        allowed: twist || found ? ['reveal'] : ['none'],
      }),
    { text: `Сделано: ${frontGist(front)}.${twist ? ` ${twist}` : ''}${found ? ` ${found}` : ''}`, effect: 'none' },
  );
  await faithEvent(deps, city, { event: beat.text, will, day });
  const trouble = await complicateRolled(deps, city, front, rolled, { moment: 'completion', resultId: applied.resultId }, day);
  const helped = result ? await offerHelp(deps, city, result, near) : [];

  // Следующий шаг идёт сам, если покровитель не велел докладывать и по делу не пришла беда.
  const officer = lead.officer;
  const held = project && next ? (trouble ? 'по делу пришла беда' : autoStageBlock(city, project, officer)) : null;
  const onward = project && next && !held && officer;
  const nextWords = !project || !next ? null : onward ? `Замысел «${project.title}» идёт дальше сам: ${officer.gender === 'female' ? 'она взялась' : 'он взялся'} за следующий шаг: ${next.title}.` : `Замысел «${project.title}» ждёт слова покровителя. Следующий шаг: ${next.title}.`;
  const gist = [beat.text, trouble?.gist, nextWords].filter(Boolean).join(' ');
  await finish(
    deps,
    city,
    { gist, changes: [...changes, ...(trouble?.changes ?? []), ...helped], source: 'completion', frontId: front.id, day, kind: finished ? 'resolution' : 'beat', officer: lead.officer, announce: true },
    changes,
    [front.id],
    out,
  );
  if (onward && project && officer) {
    const started = await autoStage(deps, city, project, officer, day);
    // Шаг не начался: замысел ждёт слова покровителя, как прежде.
    if (!started.ok) {
      if (project.status === 'running') project.status = 'waiting';
      deps.log?.warn('auto_stage_failed', { cityId: city.id, projectId: project.id, error: started.error, say: started.say });
    }
  }
}

/** Поиск, которому нечего было открыть: люди возвращаются и говорят это прямо. */
const NOTHING_FOUND = 'Люди возвращаются с тем же, что город уже знал: всё, что здесь можно было разузнать, известно, и нового никто не рассказал.';

/** Что открыло дело «узнать»: улика или участник. */
function foundWords(changes: readonly Change[]): string | null {
  const words = changes.flatMap((c) => (c.kind === 'fact' ? [c.text] : c.kind === 'object_revealed' ? [`Открылось: ${c.name}. ${c.description}`] : []));
  return words.length ? words.join(' ') : null;
}

async function onCompletion(deps: FlowDeps, city: City, front: Front, day: number, out: OutboundMessage[]): Promise<void> {
  front.milestonesFired = front.milestones;
  // Улики, до которых вехи не дошли, открываются развязкой: история договаривает своё.
  const left = front.script?.clues.filter((c) => !c.revealed) ?? [];
  for (const c of left) c.revealed = true;
  if (left.length) applyStake(deps.rules, city, left.map((c) => ({ op: 'fact' as const, text: c.fact })), stakeCtx(deps, front, day));
  if (front.form === 'threat' || front.form === 'tension') return avert(deps, city, front, day, out);
  const reach = leadOf(city, front.id)?.reach ?? null;
  if (reach?.mode === 'edge' && prizeOf(city, front).length) return stopAtEdge(deps, city, front, reach.how, day, out);
  if (front.origin === 'deed') return completeDeed(deps, city, front, day, out);
  if (front.unattainable) return collapse(deps, city, front, day, out);
  return complete(deps, city, front, day, out);
}

/**
 * Способ не ведёт к призу: работа дошла до края дозволенного. Сановник возвращается с тем, что видно
 * снаружи, приз остаётся скрытым, дело ждёт слова покровителя: чтобы узнать больше, нужен иной способ.
 */
async function stopAtEdge(deps: FlowDeps, city: City, front: Front, how: string, day: number, out: OutboundMessage[]): Promise<void> {
  const lead = leadLabel(city, front, true);
  const act = leadOf(city, front.id);
  front.progress = front.capacity * deps.rules.fronts.reachEdgeShare;
  front.progressDay = day;
  // Развязка ещё впереди: её принесёт иной способ.
  front.milestonesFired = Math.max(0, front.milestones - 1);
  if (act) closeAssignment(city, act, day);
  front.waitingSince = day;
  const beat = await tryAgent<Beat>(
    deps,
    'beat-writer',
    () =>
      writeBeat(deps.agents, {
        title: frontGist(front),
        description: workWords(front),
        share: deps.rules.fronts.reachEdgeShare,
        lead: lead.label,
        manner: lead.manner,
        result: `работа дошла до того, что видно снаружи: ${how}`,
        reveal: null,
        allowed: ['none'],
        before: earlierBeats(city, front),
      }),
    { text: how, effect: 'none' },
  );
  const msg = await record(deps, city, { gist: beat.text, changes: [], source: 'milestone', frontId: front.id, day, kind: 'act', officer: lead.officer, announce: true });
  if (msg) out.push(msg);
}

// ───────────────────────────── срок ─────────────────────────────

/** Беда случилась (или пришёл час отложенной перемены): ставка исполняется. */
async function strike(deps: FlowDeps, city: City, front: Front, stake: readonly StakeOp[], status: 'failed' | 'done', day: number, out: OutboundMessage[]): Promise<void> {
  const lead = leadLabel(city, front, true);
  const will = willWords(city, front);
  const event = front.outburst ?? front.description;
  const ops = await describeHits(deps, city, await resolveModify(deps, city, stake, event), event);
  const people = participants(city, front);
  const resolution = await tryAgent<Resolution>(
    deps,
    'resolver',
    () =>
      resolveEvent(deps.agents, {
        before: earlierBeats(city, front),
        title: frontGist(front),
        description: front.description,
        ending: 'struck',
        consequence: consequenceWords(city, ops),
        participants: people,
        keepable: [],
        lead: lead.label,
        manner: lead.manner,
        allowed: [...endings(front), 'fact', ...(people.length >= 2 ? (['link'] as const) : [])],
      }),
    { text: event, effect: 'none' },
  );
  const changes = closeFront(deps.rules, city, front, status, day, { outcome: 'failed' });
  // Беда выводит объекты из строя, а не стирает: их можно вернуть делом. Что утрачено
  // безвозвратно, решил Развязчик; такое уходит из города и остаётся только в памяти.
  changes.push(...applyStake(deps.rules, city, ops, { ...stakeCtx(deps, front, day), trouble: front.title }).changes);
  for (const id of resolution.lostForever ?? []) {
    const obj = findObject(city, id);
    if (!obj?.out || obj.protected) continue;
    // Об утрате уже сказано выше; сюда идёт только то, что утрата потянула за собой.
    const lost = applyStake(deps.rules, city, [{ op: 'retire', target: obj.id, forever: true }], { ...stakeCtx(deps, front, day), trouble: front.title }).changes;
    changes.push(...lost.filter((c) => c.kind !== 'object_removed'));
  }
  changes.push(...(await applyEffect(deps, city, front, resolution, day)));
  await faithEvent(deps, city, { event: resolution.text, will, day });
  // Срыв — свой момент жизни фронта: беда может потянуть за собой новую.
  const trouble = status === 'failed' ? await complicateRolled(deps, city, front, rollForFailure(deps, city), { moment: 'failure' }, day) : null;
  const gist = [resolution.text, trouble?.gist].filter(Boolean).join(' ');
  await finish(
    deps,
    city,
    { gist, changes: [...changes, ...(trouble?.changes ?? [])], source: 'deadline', frontId: front.id, day, kind: 'resolution', officer: lead.officer, announce: true },
    changes,
    [front.id],
    out,
  );
}

async function onDeadline(deps: FlowDeps, city: City, front: Front, day: number, out: OutboundMessage[]): Promise<void> {
  // Дело на волоске: почти готовое дело срок дожидается, молча. Срыв на последнем шаге обиден, а не интересен.
  const grace = graceDay(deps.rules, city, front, day);
  if (grace != null) {
    front.deadlineDay = grace;
    front.graced = true;
    return;
  }
  // Удобный случай просто уходит.
  if (front.plus) {
    // Удача посаженной истории — заметное событие: что она ушла, покровитель узнаёт, иначе она пропадает молча.
    // Мелкий случай из осложнения уходит тихо.
    const lead = leadLabel(city, front, true);
    const loud = front.origin === 'story';
    const gist = !loud ? `Случай упущен: ${frontGist(front)}.` : lead.label ? `${lead.label} не успел${lead.officer?.gender === 'female' ? 'а' : ''} воспользоваться случаем, и он ушёл: ${frontGist(front)}.` : `Случай ушёл, за него так никто и не взялся: ${frontGist(front)}.`;
    const changes = closeFront(deps.rules, city, front, 'cancelled', day, { outcome: 'expired' });
    const msg = await record(deps, city, { gist, changes, source: 'deadline', frontId: front.id, day, kind: 'resolution', officer: lead.officer, announce: loud });
    if (msg) out.push(msg);
    return;
  }
  // Часы пришли. У окна истории это уход того, с чем пришёл случай: он уносит всё, что на нём было и жило.
  if (front.form === 'clock') return strike(deps, city, front, front.stake, 'done', day, out);
  // Напряжение прорывается: мелкое сразу бьёт, остальное становится угрозой с коротким сроком.
  if (front.form === 'tension' && front.bound !== 'slow') {
    const parent = front.parentId ? findFront(city, front.parentId) : null;
    tensionToThreat(deps.rules, front, day);
    const changes: Change[] = [{ kind: 'front_moved', frontId: front.id, title: frontGist(front), how: 'burst' }];
    if (parent && parent.status === 'active' && front.bound) changes.push({ kind: 'front_moved', frontId: parent.id, title: frontGist(parent), how: 'frozen' });
    const msg = await record(deps, city, {
      gist: front.outburst ?? front.description,
      changes,
      source: 'deadline',
      frontId: front.id,
      day,
      kind: 'beat',
      officer: leadLabel(city, front).officer,
      announce: true,
    });
    if (msg) out.push(msg);
    return;
  }
  return strike(deps, city, front, front.failStake, 'failed', day, out);
}

// ───────────────────────────── месячный бросок ─────────────────────────────

async function onPulse(deps: FlowDeps, city: City, front: Front, day: number, out: OutboundMessage[]): Promise<void> {
  // Посаженная история развивается сама: её события наступают по времени, даже если никто не вмешался.
  if (front.script) {
    const event = front.script.events.find((e) => !e.fired) ?? null;
    if (event) event.fired = true;
    const left = front.script.events.filter((e) => !e.fired).length;
    front.pulseDay = left && front.deadlineDay != null ? day + Math.max(1, Math.floor((front.deadlineDay - day) / (left + 1))) : null;
    if (!event) return;
    const lead = leadLabel(city, front);
    const beat = await tryAgent<Beat>(
      deps,
      'beat-writer',
      () =>
        writeBeat(deps.agents, {
          title: frontGist(front),
          description: front.description,
          share: shareDone(front, day),
          lead: lead.label,
          manner: lead.manner,
          result: null,
          reveal: event.description,
          allowed: ['reveal'],
        }),
      { text: event.description, effect: 'reveal' },
    );
    const msg = await record(deps, city, { gist: beat.text, changes: [], source: 'scenario', frontId: front.id, day, kind: 'beat', officer: lead.officer, announce: true });
    if (msg) out.push(msg);
    return;
  }
  front.pulseDay = day + DAYS_PER_MONTH;
  if (front.origin !== 'player') return;
  const trouble = await complicateRolled(deps, city, front, rollFor(deps, city, front), { moment: 'milestone' }, day);
  if (!trouble) return;
  const msg = await record(deps, city, {
    gist: trouble.gist,
    changes: trouble.changes,
    source: 'complication',
    frontId: front.id,
    day,
    kind: 'beat',
    officer: leadLabel(city, front).officer,
    announce: true,
  });
  if (msg) out.push(msg);
}

// ───────────────────────────── очередь ─────────────────────────────

async function frontEvent(deps: FlowDeps, city: City, job: Job, out: OutboundMessage[]): Promise<void> {
  const front = job.payload.frontId ? findFront(city, job.payload.frontId) : null;
  if (!front || front.status !== 'active') return;
  const day = job.dueDay;
  settleProgress(front, day);
  switch (dueEvent(front, day)) {
    case 'milestone':
      await onMilestone(deps, city, front, day, out);
      break;
    case 'completion':
      await onCompletion(deps, city, front, day, out);
      break;
    case 'deadline':
      await onDeadline(deps, city, front, day, out);
      break;
    case 'pulse':
      await onPulse(deps, city, front, day, out);
      break;
    default:
      break;
  }
  syncProjects(city);
  refreshAllFronts(deps, city, day);
}

async function handle(deps: FlowDeps, city: City, job: Job, out: OutboundMessage[]): Promise<void> {
  if (job.kind === 'front_event') return frontEvent(deps, city, job, out);
  if (job.kind === 'night') return nightTurn(deps, city, job.dueDay, out);
  out.push(...(await seedStories(deps, city, job.dueDay)));
}

// ───────────────────────────── ночь игрока ─────────────────────────────

/** Часы игрока есть всегда: не назвал свой час — по поясу по умолчанию. И задание на ближайшую границу ночи. */
export function ensureNight(deps: FlowDeps, city: City, now: number, day = now): void {
  if (!city.dayClock) {
    city.dayClock = dayClockAt(now, deps.clock.now(), deps.rules.time.night.defaultOffsetHours, false);
    city.night = isNight(deps.rules, city.dayClock, day);
    refreshAllFronts(deps, city, day);
  }
  if (!city.jobs.some((j) => j.kind === 'night' && (j.state === 'pending' || j.state === 'running'))) {
    scheduleJob(city, { id: newId(deps, 'job'), kind: 'night', dueDay: nextBoundary(deps.rules, city.dayClock, day) });
  }
}

/** Игрок назвал свой местный час: часы города идут от него, граница ночи пересчитывается. */
export function setLocalTime(deps: FlowDeps, city: City, day: number, hour: number, minute: number): void {
  city.dayClock = dayClockFromLocal(day, hour, minute);
  for (const j of city.jobs) if (j.kind === 'night' && j.state === 'pending') j.state = 'done';
  city.night = isNight(deps.rules, city.dayClock, day);
  refreshAllFronts(deps, city, day);
  ensureNight(deps, city, day);
}

/** Граница ночи: сроки бед меняют ход, утром — одна весть обо всём, что было ночью. */
async function nightTurn(deps: FlowDeps, city: City, day: number, out: OutboundMessage[]): Promise<void> {
  const clock = city.dayClock;
  if (!clock) return;
  const night = isNight(deps.rules, clock, day);
  if (night !== Boolean(city.night)) {
    city.night = night;
    refreshAllFronts(deps, city, day);
    if (!night) {
      const msg = await morningNews(deps, city, day);
      if (msg) out.push(msg);
    }
  }
  scheduleJob(city, { id: newId(deps, 'job'), kind: 'night', dueDay: nextBoundary(deps.rules, clock, day) });
}

/**
 * Разобрать наступившие задания уже загруженного города. Город меняется
 * в памяти; вести возвращаются, чтобы отправить их после сохранения.
 */
export async function processDue(deps: FlowDeps, world: World, city: City): Promise<OutboundMessage[]> {
  return withNamer(deps, (d) => runDue(d, world, city));
}

async function runDue(deps: FlowDeps, world: World, city: City): Promise<OutboundMessage[]> {
  const now = today(deps, world);
  const out: OutboundMessage[] = [];
  recoverRunningJobs(city);
  ensureNight(deps, city, now, Math.min(now, ...city.jobs.filter((j) => j.state === 'pending').map((j) => j.dueDay)));
  for (let n = 0; n < MAX_JOBS_PER_PASS; n++) {
    const job = dueJobs(city, now)[0];
    if (!job || !claimJob(job)) break;
    try {
      // Граница ночи сначала меняет время суток: жрец ставит сановников уже по нему.
      if (job.kind === 'night') await handle(deps, city, job, out);
      out.push(...(await runSteward(deps, city, job.dueDay)));
      if (job.kind !== 'night') await handle(deps, city, job, out);
      completeJob(job);
    } catch (err) {
      failJob(job, String(err));
      deps.log?.warn('job_failed', { cityId: city.id, job: job.kind, error: String(err) });
    }
  }
  out.push(...(await runSteward(deps, city, now)));
  // Должности не пустуют: кого унесли истории дня, того сменяет преемник.
  out.push(...(await fillOffices(deps, city, now)));
  accrueMana(deps.rules, city, now);
  pruneJobs(city);
  return out;
}

/** Догнать город до текущего дня, сохранить и разослать вести. */
export async function advanceCity(deps: FlowDeps, cityId: string): Promise<number> {
  const world = await requireWorld(deps);
  const city = await deps.storage.getCity(cityId);
  if (!city) return 0;
  const out = await processDue(deps, world, city);
  await deps.storage.saveCity(city);
  await sendAll(deps, out);
  return out.length;
}
