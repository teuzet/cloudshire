/**
 * Жрец: ход разговора с покровителем. Модель зовёт тулы дел, пока не сдаст речь.
 * Сами дела (поручение на фронт, воля как фронт, снятие, заметка) выполняет поток
 * через переданные обработчики — агент только переводит речь в вызовы.
 */

import { stewardOrder } from '../../core/world/steward.js';
import type { City, DialogEntry } from '../../core/city.js';
import type { Rules } from '../../core/rules.js';
import { activeAssignments, pausedFor } from '../../core/world/assignments.js';
import { activeFronts, findFront, frontGist } from '../../core/world/fronts.js';
import { isSide } from '../../core/world/objects.js';
import { activeFacts } from '../../core/lore.js';
import { qualitativeStats } from '../../core/world/stats.js';
import { gameDate } from '../../core/time.js';
import type { LlmMessage, LlmUsage } from '../../ports/llm.js';
import { composeSystem, loadPrompt } from '../_shared/canon.js';
import { bullets, chronicleBlock, frontLine, officerLine, section } from '../_shared/format.js';
import { runToolLoop, type AgentDeps, type LoopTool } from '../_shared/runtime.js';
import {
  assignOfficerSchema,
  consultSchema,
  existenceCheckSchema,
  noteSchema,
  orderChangeSchema,
  queueOrderSchema,
  unqueueSchema,
  replySchema,
  standingOrderSchema,
  withdrawSchema,
  type AssignOfficerArgs,
  type ConsultArgs,
  type ExistenceCheckArgs,
  type NoteArgs,
  type OrderChangeArgs,
  type QueueOrderArgs,
  type UnqueueArgs,
  type StandingOrderArgs,
  type WithdrawArgs,
} from './schema.js';

/** Что вернул обработчик. `say` — что жрецу сказать о результате, словами мира. */
export type ToolOutcome = { ok: true; say: string } | { ok: false; error: string; say: string };

export interface PriestHandlers {
  assignOfficer(args: AssignOfficerArgs): Promise<ToolOutcome>;
  orderChange(args: OrderChangeArgs): Promise<ToolOutcome>;
  withdraw(args: WithdrawArgs): Promise<ToolOutcome>;
  writeNote(args: NoteArgs): Promise<ToolOutcome>;
  queueOrder(args: QueueOrderArgs): Promise<ToolOutcome>;
  unqueue(args: UnqueueArgs): Promise<ToolOutcome>;
  setStandingOrder(args: StandingOrderArgs): Promise<ToolOutcome>;
  consultLoremaster(args: ConsultArgs): Promise<ToolOutcome>;
  checkExistence(args: ExistenceCheckArgs): Promise<ToolOutcome>;
}

export interface PriestTurnInput {
  rules: Rules;
  city: City;
  day: number;
  message: string;
  /** Если покровитель ответил на конкретное сообщение — его текст. */
  quote: string | null;
  /** Сколько последних реплик разговора дать модели. */
  dialogDepth?: number;
}

export interface PriestTurn {
  reply: string;
  /** Было ли заведено, изменено или снято дело (для цены хода). */
  acted: boolean;
  calls: Array<{ name: string; args: unknown; result: unknown }>;
  usage: LlmUsage;
}

const prompt = loadPrompt(import.meta.url);
const ACTIONS = new Set(['assign_officer', 'order_change', 'withdraw_assignment', 'queue_order']);

const MODE_WORDS = { act: 'сразу ставить свободного сановника и сообщать', wait: 'ждать слова покровителя', report: 'только сообщать и ждать слова' } as const;
const WAIT_WORDS = { days: 'считанные дни', weeks: 'недели', season: 'сезон' } as const;

function standingOrderLine(rules: Rules, city: City): string {
  const o = stewardOrder(rules, city);
  const how = o.mode === 'wait' ? `${MODE_WORDS.wait} ${WAIT_WORDS[o.wait]}, потом ставить свободного самой` : MODE_WORDS[o.mode];
  const spare = o.spare.length ? ` Не трогать: ${o.spare.map((s) => city.officers.find((x) => x.office === s)?.name ?? s).join(', ')}.` : '';
  const night = o.night ? ' Ночью покровителя ставить сразу, а вести копить до утра.' : ' Ночью тоже ждать его слова.';
  const quiet = o.quiet ? ' По пустякам не беспокоить: мелкие истории решать самой и молча.' : ' Сообщать и о мелочах.';
  // Сановник, которого ставит жрец, беду сдерживает, а решает её слово покровителя.
  return `${o.text ? `«${o.text}» — ` : 'Покровитель наказа не давал, по обычаю: '}${how}; поставленный так сановник беду сдерживает.${night}${quiet}${spare}`;
}

function queueLines(city: City): string[] {
  return (city.queue ?? []).map((q, i) => {
    const who = q.office ? (city.officers.find((o) => o.office === q.office)?.name ?? q.office) : q.condition ? 'первый свободный' : 'первый освободившийся';
    return `${i + 1}. ${who}: ${q.task}${q.condition ? ` (когда: ${q.condition.text})` : ''}`;
  });
}

/** Сколько дней новый жрец помнит, что он недавно на месте. */
const NEW_PRIEST_DAYS = 60;

/** Блок хода: всё, что жрец знает о городе сейчас. */
export function priestTurnBlock(rules: Rules, city: City, day: number): string {
  const assignments = activeAssignments(city);
  const officers = city.officers.map((o) => {
    const a = assignments.find((x) => x.id === o.assignmentId);
    const front = a ? findFront(city, a.frontId) : null;
    const project = front ? city.projects.find((p) => p.frontId === front.id && p.status === 'running') : null;
    const step = project ? `замысел «${project.title}», шаг ${project.stageIndex + 1} из ${project.stages.length}: ` : '';
    // Малое дело, на которое сановник отвлёкся: к прежнему он вернётся сам.
    const paused = a ? pausedFor(city, a) : null;
    const pausedFront = paused ? findFront(city, paused.frontId) : null;
    const back = pausedFront ? `; потом вернётся к делу «${frontGist(pausedFront)}»` : '';
    // Сановник жреца сдерживает беду: покровитель может дать ему любое дело, беда тогда пойдёт быстрее.
    if (a?.hold) return `${officerLine(o)} — по наказу сдерживает беду: ${front ? frontGist(front) : 'беда'}; свободен для слова покровителя`;
    return `${officerLine(o)} — ${a ? `занят: ${step}${front ? frontGist(front) : 'дело'}${a.text ? ` (наказ: ${a.text})` : ''}${back}` : 'свободен'}`;
  });
  const fronts = activeFronts(city).map((f) => frontLine(city, f, day, rules));
  const waiting = city.projects
    .filter((p) => p.status === 'waiting')
    .map((p) => `${p.id}: ${p.title} (следующий шаг: ${p.stages[p.stageIndex]?.title ?? 'не назван'})`);
  const facts = activeFacts(city).slice(-30).map((f) => f.text);
  // Память о частях города: что выбыло и что с чем случалось. Хроника про события, это про вещи.
  const seen = city.objects.filter((o) => !o.hidden && !o.temporary);
  const unreached = seen
    .filter((o) => o.status === 'active' && o.out?.unreached)
    .slice(-12)
    .map((o) => `${o.name}: ${o.description} Город знает о нём, но ещё не добрался: оно ${o.out?.cause}. Добраться — отдельное дело.`);
  const lost = seen
    .filter((o) => o.out && !o.out.unreached && (o.status === 'active' || o.out.forever))
    .sort((a, b) => (b.out?.day ?? 0) - (a.out?.day ?? 0))
    .slice(0, 12)
    // Стороны не пропадают, а уходят: разбитые и изгнанные помнят, что с ними было, и могут вернуться.
    .map((o) => `${o.name}: ${o.out?.forever ? (isSide(o) ? 'ушли из города' : 'утрачено навсегда') : 'не действует, можно вернуть делом'} — ${gameDate(o.out?.day ?? 0).label}, после «${o.out?.cause}»`);
  const memory = seen
    .filter((o) => o.log?.length && (o.status === 'active' || o.out?.forever))
    .sort((a, b) => (b.log?.at(-1)?.day ?? 0) - (a.log?.at(-1)?.day ?? 0))
    .slice(0, 10)
    .map((o) => `${o.name}: ${(o.log ?? []).slice(-2).map((l) => `${gameDate(l.day).label}: ${l.text}`).join(' / ')}`);
  return [
    // Порядок под кэш промптов: что меняется реже, то выше; дата меняется каждый день и стоит последней.
    section('ОПИСАНИЕ ГОРОДА', city.brief),
    `Ты: ${city.priest.name} (${city.priest.gender === 'female' ? 'она' : 'он'}), ${city.priest.nature}`,
    // Новый жрец знает, что недавно на месте и кого сменил.
    city.priest.predecessor && day - city.priest.predecessor.day <= NEW_PRIEST_DAYS
      ? `Ты недавно занял${city.priest.gender === 'female' ? 'а' : ''} место верховного жреца. Прежде на нём был человек по имени ${city.priest.predecessor.name}; что с ним случилось: ${city.priest.predecessor.cause}.`
      : '',
    `Город: ${city.name}. Покровитель: ${city.patronName}.`,
    // Стартовая сцена: жрец позвал первым; первый ответ бога — радость, дела потом.
    city.dialog.some((d) => d.role === 'patron')
      ? ''
      : 'Это первое слово покровителя за всю историю города: ритуал удался, и бог впервые тебе ответил. Порадуйся этому как живой человек, а о делах города заговори после.',
    section('Состояние города', qualitativeStats(rules, city.stats)),
    section('Наказ покровителя на беду, пока он молчит', standingOrderLine(rules, city)),
    section('Память', bullets(city.notes.map((n) => n.text))),
    section('Известные факты', bullets(facts)),
    section('Что в городе выбыло из строя', bullets(lost)),
    section('Что известно, но ещё не досталось городу', bullets(unreached)),
    section('Что случалось с частями города', bullets(memory)),
    section('Замыслы, которые ждут слова покровителя (id: что дальше)', bullets(waiting)),
    section('Поручения на потом, по очереди', bullets(queueLines(city))),
    section('Сановники', bullets(officers)),
    section('Что сейчас идёт в городе (id: что идёт)', bullets(fronts)),
    section('Последние записи хроники', chronicleBlock(city.chronicle.slice(-5))),
    `Сегодня: ${gameDate(day).label}.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function dialogMessages(dialog: DialogEntry[], message: string, quote: string | null): LlmMessage[] {
  const messages: LlmMessage[] = dialog.map((d) =>
    d.role === 'patron' ? { role: 'user', content: d.text } : { role: 'assistant', content: d.text },
  );
  if (messages[0]?.role === 'assistant') messages.unshift({ role: 'user', content: '(начало разговора)' });
  const current = quote ? `Цитата:\n${quote.split('\n').map((l) => `> ${l}`).join('\n')}\n\n${message}` : message;
  messages.push({ role: 'user', content: current });
  return messages;
}

function tool<A>(name: string, description: string, schema: LoopTool<PriestHandlers>['schema'], run: (h: PriestHandlers, a: A) => Promise<ToolOutcome>): LoopTool<PriestHandlers> {
  return { name, description, schema, run: (args: never, h: PriestHandlers) => run(h, args as A) };
}

const TOOLS: LoopTool<PriestHandlers>[] = [
  tool<AssignOfficerArgs>('assign_officer', 'Поручить сановнику работу.', assignOfficerSchema, (h, a) => h.assignOfficer(a)),
  tool<OrderChangeArgs>('order_change', 'Воля изменить сам город: построить, учредить, снести.', orderChangeSchema, (h, a) => h.orderChange(a)),
  tool<WithdrawArgs>('withdraw_assignment', 'Снять сановника с его дела. Дело остаётся стоять без ведущего. Прекратить дело совсем — order_change «отменить дело …».', withdrawSchema, (h, a) => h.withdraw(a)),
  tool<NoteArgs>('write_note', 'Постоянная заметка памяти.', noteSchema, (h, a) => h.writeNote(a)),
  tool<QueueOrderArgs>(
    'queue_order',
    'Поручение на потом: сановник возьмётся за него, как только освободится, раньше любой новой беды. С условием — когда случится то, о чём сказал покровитель.',
    queueOrderSchema,
    (h, a) => h.queueOrder(a),
  ),
  tool<UnqueueArgs>(
    'unqueue_order',
    'Убрать поручение из очереди на потом: покровитель его отменил или хочет поставить в другом порядке.',
    unqueueSchema,
    (h, a) => h.unqueue(a),
  ),
  tool<StandingOrderArgs>(
    'set_standing_order',
    'Наказ покровителя: как поступать с новой бедой, пока он молчит. Заменяет прежний наказ.',
    standingOrderSchema,
    (h, a) => h.setStandingOrder(a),
  ),
  tool<ConsultArgs>(
    'consult_loremaster',
    'Спросить лормастера о конкретике мира, которой нет в блоке хода. Один вопрос за вызов.',
    consultSchema,
    (h, a) => h.consultLoremaster(a),
  ),
  tool<ExistenceCheckArgs>(
    'check_existence',
    'Есть ли такое в мире. Зови, когда покровитель называет место, людей, вещь или обычай, которых нет в блоке хода, до того как отказать или поручить дело. Новое, что покровитель велит построить или завести, проверять не нужно: это сразу order_change «построить …». Ответ скажет: уже есть, теперь записано, неизвестно (можно поручить поиск) или такого нет.',
    existenceCheckSchema,
    (h, a) => h.checkExistence(a),
  ),
];

const LATE = /к сроку не успеть/;
const SAID_LATE = /не\s+(по)?успе|опозда|не\s+хватит\s+времени|раньше,?\s+чем\s+(мы\s+)?(закончим|успеем|справимся)|слишком\s+поздно|не\s+в\s+срок/i;

/** Мир сказал, что дело к сроку не успеет, а в речи жреца этого нет: покровитель должен это узнать. */
export function lateUnsaid(text: string, calls: ReadonlyArray<{ result: unknown }>): string | null {
  const late = calls.some((c) => LATE.test(String((c.result as { say?: unknown } | null)?.say ?? '')));
  if (!late || SAID_LATE.test(text)) return null;
  return 'Покровитель ещё не знает главного: эта работа к сроку не успеет. Скажи ему это прямо, своими словами, в той же речи, и снова вызови submit_reply.';
}

export async function runPriestTurn(deps: AgentDeps, input: PriestTurnInput, handlers: PriestHandlers): Promise<PriestTurn> {
  const { rules, city, day } = input;
  const system = composeSystem(
    ['safety', 'world', 'patron', 'priest', 'time', 'foreign', 'style-names', 'style-priest-voice'],
    prompt,
    `БЛОК ХОДА\n\n${priestTurnBlock(rules, city, day)}`,
  );
  const result = await runToolLoop(deps, {
    agent: 'priest',
    system,
    messages: dialogMessages(city.dialog.slice(-(input.dialogDepth ?? 12)), input.message, input.quote),
    tools: TOOLS,
    final: { name: 'submit_reply', description: 'Речь жреца покровителю. Только её он увидит.', schema: replySchema, check: (reply, calls) => lateUnsaid(reply.text, calls) },
    ctx: handlers,
    maxSteps: 8,
  });
  const acted = result.calls.some((c) => ACTIONS.has(c.name) && (c.result as ToolOutcome).ok);
  return { reply: result.final.text, acted, calls: result.calls, usage: result.usage };
}
