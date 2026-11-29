/**
 * Ход жреца: покровитель написал — город догоняется до сегодня, жрец отвечает,
 * дела заводятся, мана списывается. Чтение бесплатно: без маны жрец не слышит,
 * но вести и хроника доступны всегда.
 */

import type { City } from '../core/city.js';
import type { Office } from '../core/rules.js';
import { appendDialog } from '../core/chronicle.js';
import { fillOffices } from './succession.js';
import { canAfford, spendMana, turnCost } from '../core/mana.js';
import { runPriestTurn, type PriestHandlers, type ToolOutcome } from '../agents/priest/run.js';
import { askLoremaster } from '../agents/loremaster/run.js';
import { judgeExistence } from '../agents/existence-judge/run.js';
import { activeFacts } from '../core/lore.js';
import { conditionalOrders } from '../core/world/conditions.js';
import { activeFronts, frontGist } from '../core/world/fronts.js';
import type { CityLocks } from './city-lock.js';
import { newId, requireWorld, sendAll, today, tryAgent, type FlowDeps } from './context.js';
import { processDue, setLocalTime } from './day.js';
import { morningNews } from './chronicle.js';
import { bareTime, localTimeWords, timeIn } from '../core/world/night.js';
import { playerWill, withdraw } from './will.js';

const MAX_NOTES = 20;

export type PatronReply =
  | { kind: 'reply'; text: string; acted: boolean; manaLeft: number }
  | { kind: 'no_mana'; text: string }
  | { kind: 'no_city' }
  | { kind: 'failed'; text: string };

/** Поручение, которое ждёт события: следит за идущими делами, которые назвал жрец, или за новыми бедами. */
function conditionalOrder(deps: FlowDeps, city: City, args: { office: Office | null; task: string; text: string; watch: string[]; day: number }): ToolOutcome {
  const max = deps.rules.fronts.steward.conditionsMax;
  if (conditionalOrders(city).length >= max) {
    return { ok: false, error: 'too_many_conditions', say: `Поручений с условием уже ${max}, больше разом не уследить. Пусть покровитель снимет одно из них или велит делать сразу.` };
  }
  const fronts = activeFronts(city).filter((f) => args.watch.includes(f.id));
  const condition = { text: args.text, watch: fronts.map((f) => f.id), heard: [] };
  city.queue = [...(city.queue ?? []), { id: newId(deps, 'queue'), office: args.office, task: args.task, day: args.day, condition }];
  const who = args.office ? (city.officers.find((o) => o.office === args.office)?.name ?? args.office) : 'первый свободный';
  const watched = fronts.length ? `Следить буду за тем, что идёт: ${fronts.map((f) => frontGist(f)).join('; ')}.` : 'Следить буду за новыми бедами города.';
  return { ok: true, say: `Поручение ждёт условия «${args.text}»: когда оно сбудется, за него возьмётся ${who}. ${watched}` };
}

/** Инструменты жреца на этот ход. Экспорт — для тестов. */
export function handlersFor(deps: FlowDeps, city: City, day: number): PriestHandlers {
  const tired = (): ToolOutcome => ({ ok: false, error: 'no_mana', say: 'Сил на новое дело сегодня нет: веры не хватает. Можно только говорить.' });
  const withAction = deps.rules.mana.turnCostWithAction;

  return {
    // Оба инструмента ведут в один поток: что это за приказ, решает Толкователь воли.
    async assignOfficer({ office, task }) {
      if (!canAfford(city, withAction)) return tired();
      return playerWill(deps, city, office, task, day);
    },
    async orderChange({ office, intent }) {
      if (!canAfford(city, withAction)) return tired();
      return playerWill(deps, city, office, intent, day);
    },
    async withdraw({ office }) {
      return withdraw(deps, city, office, day);
    },
    async writeNote({ text }) {
      city.notes.push({ id: newId(deps, 'note'), text, day });
      if (city.notes.length > MAX_NOTES) city.notes.splice(0, city.notes.length - MAX_NOTES);
      return { ok: true, say: 'Запомнил.' };
    },
    async queueOrder({ office, task, condition, watch }) {
      if (!canAfford(city, withAction)) return tired();
      const text = condition?.trim().replace(/[.!]+$/, '');
      if (text) return conditionalOrder(deps, city, { office, task, text, watch: watch ?? [], day });
      city.queue = [...(city.queue ?? []), { id: newId(deps, 'queue'), office, task, day }];
      const who = office ? (city.officers.find((o) => o.office === office)?.name ?? office) : 'первый, кто освободится';
      return { ok: true, say: `Поручение в очереди: ${who} возьмётся за него, как только освободится, раньше новых бед.` };
    },
    async unqueue({ number }) {
      const queue = city.queue ?? [];
      const gone = queue[number - 1];
      if (!gone) return { ok: false, error: 'no_such_order', say: `В очереди нет поручения номер ${number}.` };
      city.queue = queue.filter((q) => q.id !== gone.id);
      return { ok: true, say: `Убрано из очереди: ${gone.task}` };
    },
    async setStandingOrder({ mode, wait, spare, night, quiet, text }) {
      city.steward = { mode, wait, spare: [...new Set(spare)], night, quiet, text };
      return { ok: true, say: 'Наказ принят: так и будет, пока покровитель не скажет иначе.' };
    },
    async consultLoremaster({ question, story_id }) {
      try {
        const lore = await askLoremaster(deps.agents, {
          city,
          day,
          questions: [question],
          asker: 'priest',
          frontId: story_id ?? null,
          newFactId: () => newId(deps, 'fact'),
        });
        return { ok: true, say: lore.text };
      } catch (err) {
        deps.log?.warn('loremaster_failed', { cityId: city.id, error: String(err) });
        return { ok: false, error: 'loremaster_failed', say: 'Сейчас это не припомнить. Отвечай из того, что знаешь, или скажи, что не знаешь.' };
      }
    },
    async checkExistence({ thing, context }) {
      const ruling = await tryAgent(
        deps,
        'existence-judge',
        () =>
          judgeExistence(deps.agents, {
            thing,
            context,
            objects: city.objects.filter((o) => o.status === 'active' && !o.hidden),
            facts: activeFacts(city),
          }),
        { verdict: 'unknown' as const, objectId: null, reason: '' },
      );
      if (ruling.verdict === 'exists') {
        const obj = ruling.objectId ? city.objects.find((o) => o.id === ruling.objectId) : null;
        return { ok: true, say: obj ? `Это есть в городе: ${obj.name}. ${obj.description}` : `Это есть в городе. ${ruling.reason}` };
      }
      if (ruling.verdict === 'absent') return { ok: true, say: `Такого в мире нет: ${ruling.reason}` };
      if (ruling.verdict === 'unknown') {
        // Рассказчики должны знать, что этого пока не нашли: иначе отряд «обследует катакомбы», которых нет.
        city.sought = [...new Set([thing, ...(city.sought ?? [])])].slice(0, 10);
        return {
          ok: true,
          say: `Есть ли «${thing}», неизвестно. Если покровитель велит это найти, это поручение искать (order_change «найти …»). Если велит построить или завести заново, это order_change «построить …» с его конечной целью.`,
        };
      }
      // Подробность без пользы сама по себе: лормастер дописывает её в канон.
      try {
        const lore = await askLoremaster(deps.agents, {
          city,
          day,
          questions: [`Что такое «${thing}» в нашем городе? Опиши коротко, как это устроено. Повод: ${context}`],
          asker: 'priest',
          frontId: null,
          newFactId: () => newId(deps, 'fact'),
        });
        return { ok: true, say: `Это есть в городе. ${lore.text}` };
      } catch (err) {
        deps.log?.warn('loremaster_failed', { cityId: city.id, error: String(err) });
        return { ok: true, say: `Это есть в городе: ${thing}. ${ruling.reason}` };
      }
    },
  };
}

export async function patronMessage(
  deps: FlowDeps,
  locks: CityLocks,
  args: { ownerId: string; text: string; quote?: string | null },
): Promise<PatronReply> {
  const found = await deps.storage.getCityByOwner(args.ownerId);
  if (!found) return { kind: 'no_city' };

  return locks.run(found.id, async () => {
    const world = await requireWorld(deps);
    let city = (await deps.storage.getCity(found.id)) ?? found;
    const news = await processDue(deps, world, city);
    // Если ход сорвётся, дела, заведённые на полпути, не должны остаться без ответа жреца.
    const beforeTurn = structuredClone(city);
    const day = today(deps, world);

    // Ночные вести копились до утра; покровитель уже здесь — он узнаёт их сейчас.
    let morningTold = false;
    if (city.nightNews?.length) {
      const morning = await morningNews(deps, city, day);
      if (morning) news.push(morning);
      morningTold = Boolean(morning);
    }

    let reply: PatronReply;
    // Ответ на вопрос генезиса о местном часе: его запоминает код, жрецу тут говорить нечего.
    const local = city.dayClock?.told ? null : bareTime(args.text);
    // Час внутри обычной реплики тоже запоминается, а сама реплика идёт жрецу.
    const inside = local || city.dayClock?.told ? null : timeIn(args.text);
    if (inside) setLocalTime(deps, city, day, inside.hour, inside.minute);
    if (local) {
      setLocalTime(deps, city, day, local.hour, local.minute);
      reply = { kind: 'reply', text: localTimeWords(local, city.priest), acted: false, manaLeft: Math.floor(city.mana.value) };
    } else if (!canAfford(city, turnCost(deps.rules, { acted: false }))) {
      reply = { kind: 'no_mana', text: 'Алтарь молчит: веры не хватает, чтобы жрец услышал тебя. Она прибудет со временем.' };
    } else {
      try {
        const turn = await runPriestTurn(
          deps.agents,
          { rules: deps.rules, city, day, message: [
            args.text,
            inside ? '(Свой час покровитель назвал, ответ о нём уже дан; об этом часе не говори.)' : null,
            morningTold ? '(Утренняя весть о том, что было за ночь, только что ушла покровителю: она последняя твоя реплика выше. Ночные события — это она; повторять её незачем.)' : null,
          ]
            .filter(Boolean)
            .join('\n\n'), quote: args.quote ?? null, dialogDepth: deps.rules.priest.dialogDepth },
          handlersFor(deps, city, day),
        );
        const cost = turnCost(deps.rules, { acted: turn.acted });
        if (!spendMana(city, cost)) spendMana(city, turnCost(deps.rules, { acted: false }));
        appendDialog(city, { role: 'patron', text: args.text, day, kind: 'reply' });
        appendDialog(city, { role: 'priest', text: turn.reply, day, kind: 'reply' });
        // Воля покровителя могла унести человека с должности: преемник встаёт сразу.
        news.push(...(await fillOffices(deps, city, day)));
        const said = inside ? `${localTimeWords(inside, city.priest)}\n\n${turn.reply}` : turn.reply;
        reply = { kind: 'reply', text: said, acted: turn.acted, manaLeft: Math.floor(city.mana.value) };
      } catch (err) {
        deps.log?.warn('priest_failed', { cityId: city.id, error: String(err) });
        city = beforeTurn;
        reply = { kind: 'failed', text: 'Жрец не ответил. Этот ход не засчитан — повтори волю, когда будешь готов.' };
      }
    }
    await deps.storage.saveCity(city);
    await sendAll(deps, news);
    return reply;
  });
}

