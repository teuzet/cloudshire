/**
 * Telegram-бот. Тонкий: сообщение → поток → ответ. Вести шлёт TelegramNotifier,
 * дни городов двигает таймер runDueCities.
 *
 *   TELEGRAM_BOT_TOKEN   — токен бота (обязателен)
 *   TELEGRAM_ALLOW_IDS   — через запятую: кому можно играть. Админ допускает ещё и на ходу (/allow).
 *                          Пусто и нет ни ADMIN_IDS, ни допущенных — играть могут все.
 *   ADMIN_IDS            — через запятую: telegram id админов (команды /stats, /pause…, тревоги об ошибках)
 *   OPS_TOKEN            — включает HTTP: /ops (журнал для Claude) и /admin (админка); PORT — порт (3000)
 *   OPENAI_API_KEY / ANTHROPIC_API_KEY, MONGODB_URI или DATA_DIR — см. clients/app.ts
 */

import TelegramBot from 'node-telegram-bot-api';
import { sendText, TelegramNotifier } from '../../adapters/notifier/telegram.js';
import { onboardingMessage, resetPlayer, runGenesis } from '../../flows/onboarding.js';
import { GENESIS_TUTORIAL, genesisProgressBar } from '../genesis-progress.js';
import { patronMessage } from '../../flows/priest-turn.js';
import { runDueCities } from '../../flows/scheduler.js';
import { requireWorld, today } from '../../flows/context.js';
import type { MessageRecord } from '../../ports/ops.js';
import { buildApp, loadDotEnv } from '../app.js';
import { opsHandler } from '../ops/http.js';
import { sinceHours, shortSummary } from '../ops/report.js';
import { RecordingNotifier, startHttp, watchErrors } from '../ops/wiring.js';
import { cityStatus } from '../views.js';

const TICK_MS = 20_000;

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const stripTags = (text: string): string => text.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const ids = (raw: string | undefined): Set<string> => new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean));

async function main(): Promise<void> {
  loadDotEnv();
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('нет TELEGRAM_BOT_TOKEN');
  const envAllow = ids(process.env.TELEGRAM_ALLOW_IDS);
  const admins = ids(process.env.ADMIN_IDS);

  const bot = new TelegramBot(token, { polling: true });
  // Notifier нужен приложению до журнала: журнал подставляется в обёртку после сборки.
  const notifier = new TelegramNotifier(bot);
  const recording: { inner: RecordingNotifier | null } = { inner: null };
  const app = await buildApp(process.env, { send: (m) => (recording.inner ?? notifier).send(m) });
  const { deps, locks, ops } = app;
  recording.inner = new RecordingNotifier(notifier, ops);
  const busy = new Set<string>();
  const knocked = new Set<string>();

  const toAdmins = (text: string): void => {
    for (const id of admins) bot.sendMessage(id, text).catch(() => undefined);
  };
  watchErrors(ops, toAdmins);

  /** Ответ игроку: в Telegram и в журнал. */
  async function reply(ownerId: string, chatId: number, text: string, html: boolean, kind: MessageRecord['kind'] = 'reply'): Promise<void> {
    await sendText(bot, chatId, text, html);
    ops.message({ at: new Date().toISOString(), ownerId, direction: 'out', kind, text: html ? stripTags(text) : text });
  }

  async function sendIsland(ownerId: string, chatId: number): Promise<void> {
    try {
      const key = (await deps.storage.getCityByOwner(ownerId))?.picture;
      const picture = key ? await app.pictures.load(key) : null;
      if (picture) await bot.sendPhoto(chatId, Buffer.from(picture.bytes), {}, { filename: 'island.jpg', contentType: picture.mime });
    } catch (err) {
      deps.log?.warn('island_photo_failed', { ownerId, error: String(err) });
    }
  }

  async function startGenesis(ownerId: string, chatId: number): Promise<void> {
    // Сообщения системы идут курсивом, речь жреца — обычным текстом.
    await reply(ownerId, chatId, `<i>${escapeHtml(GENESIS_TUTORIAL)}</i>`, true, 'system');
    let bar: { message_id: number } | null = null;
    let shown = '';
    const city = await runGenesis(deps, ownerId, async (step, total, label) => {
      const text = `<i>${escapeHtml(genesisProgressBar(step, total, label))}</i>`;
      if (text === shown) return;
      shown = text;
      if (bar) await bot.editMessageText(text, { chat_id: chatId, message_id: bar.message_id, parse_mode: 'HTML' });
      else bar = await bot.sendMessage(chatId, text, { parse_mode: 'HTML' });
      // Город сохранён, вид сверху и зов жреца ещё не ушли: сначала картина острова.
      if (step === total) await sendIsland(ownerId, chatId);
    });
    ops.event({ at: new Date().toISOString(), level: 'info', event: 'genesis_done', ownerId, ...(city ? { cityId: city.id } : {}) });
  }

  /** Команды админа. true — команда разобрана. */
  async function adminCommand(chatId: number, text: string): Promise<boolean> {
    const [cmd, arg] = text.split(/\s+/, 2);
    const settings = await ops.getSettings();
    switch (cmd) {
      case '/stats': {
        const hours = Number(arg) || 24;
        await bot.sendMessage(chatId, await shortSummary(ops, deps.storage, { since: sinceHours(hours) }));
        return true;
      }
      case '/pause':
      case '/resume':
        await ops.saveSettings({ ...settings, paused: cmd === '/pause' });
        ops.event({ at: new Date().toISOString(), level: 'info', event: cmd === '/pause' ? 'admin_pause' : 'admin_resume' });
        await bot.sendMessage(chatId, cmd === '/pause' ? 'Мир на паузе: дни стоят, игрокам отвечаю, что мир спит.' : 'Мир снова идёт.');
        return true;
      case '/allow':
      case '/deny': {
        if (!arg || !/^\d+$/.test(arg)) return void (await bot.sendMessage(chatId, `Напиши ${cmd} <telegram id>`)), true;
        const allow = new Set(settings.allow);
        if (cmd === '/allow') allow.add(arg);
        else allow.delete(arg);
        await ops.saveSettings({ ...settings, allow: [...allow] });
        ops.event({ at: new Date().toISOString(), level: 'info', event: cmd === '/allow' ? 'admin_allow' : 'admin_deny', ownerId: arg });
        await bot.sendMessage(chatId, cmd === '/allow' ? `${arg} допущен.` : `${arg} больше не допущен.`);
        if (cmd === '/allow') bot.sendMessage(arg, 'Ворота открыты. Напиши /start.').catch(() => undefined);
        return true;
      }
      case '/admin':
        await bot.sendMessage(chatId, '/stats [часы] — сводка\n/pause, /resume — пауза мира\n/allow <id>, /deny <id> — допуск\nАдминка — по адресу /admin у бота.');
        return true;
      default:
        return false;
    }
  }

  async function handle(msg: TelegramBot.Message): Promise<void> {
    const chatId = msg.chat.id;
    const ownerId = String(msg.from?.id ?? '');
    const text = (msg.text ?? '').trim();
    if (!ownerId || msg.chat.type !== 'private') return;
    const from = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') + (msg.from?.username ? ` @${msg.from.username}` : '');
    const isAdmin = admins.has(ownerId);
    if (isAdmin && text.startsWith('/') && (await adminCommand(chatId, text))) return;

    const settings = await ops.getSettings();
    // Открыто всем, только пока не задан ни допуск, ни админ: с админом игра закрыта по умолчанию.
    const open = !envAllow.size && !settings.allow.length && !admins.size;
    const allowed = isAdmin || open || envAllow.has(ownerId) || settings.allow.includes(ownerId);
    if (!allowed) {
      await bot.sendMessage(chatId, 'Игра пока закрыта.');
      if (!knocked.has(ownerId)) {
        knocked.add(ownerId);
        ops.event({ at: new Date().toISOString(), level: 'info', event: 'knock', ownerId, data: { from } });
        toAdmins(`Стучится ${from || 'без имени'}, id ${ownerId}. Пустить: /allow ${ownerId}`);
      }
      return;
    }
    ops.message({ at: new Date().toISOString(), ownerId, direction: 'in', kind: 'player', text, ...(from ? { from } : {}) });
    if (settings.paused && !isAdmin) return void (await reply(ownerId, chatId, 'Мир ненадолго уснул. Жрец ответит, когда он проснётся.', false, 'system'));

    if (text === '/reset') return void (await reply(ownerId, chatId, 'Город и вся его память исчезнут. Если точно — напиши /reset да', false, 'system'));
    if (text === '/reset да') {
      await resetPlayer(deps, ownerId);
      ops.event({ at: new Date().toISOString(), level: 'info', event: 'player_reset', ownerId });
      await reply(ownerId, chatId, 'Всё стёрто.', false, 'system');
      const r = await onboardingMessage(deps, { ownerId, text: '' });
      if (r.kind === 'reply') await reply(ownerId, chatId, r.text, true);
      return;
    }
    if (text === '/city') {
      const city = await deps.storage.getCityByOwner(ownerId);
      const world = await requireWorld(deps);
      return void (await reply(ownerId, chatId, city ? cityStatus(deps.rules, city, today(deps, world)) : 'Города ещё нет.', false, 'system'));
    }

    await bot.sendChatAction(chatId, 'typing');
    if (await deps.storage.getCityByOwner(ownerId)) {
      const quote = msg.reply_to_message?.text ?? null;
      const r = await patronMessage(deps, locks, { ownerId, text, quote });
      if (r.kind !== 'no_city') await reply(ownerId, chatId, r.text, false);
      return;
    }
    const r = await onboardingMessage(deps, { ownerId, text: text === '/start' ? '' : text });
    if (r.kind === 'reply' || r.kind === 'busy') await reply(ownerId, chatId, r.text, r.kind === 'reply', r.kind === 'reply' ? 'reply' : 'system');
    // Питч идёт отдельным сообщением-цитатой: это текст города, а не слова клерка.
    if (r.kind === 'reply' && r.pitch) await reply(ownerId, chatId, `<blockquote>${escapeHtml(r.pitch)}</blockquote>`, true);
    if (r.kind === 'reply' && r.ready) await startGenesis(ownerId, chatId);
  }

  bot.on('message', (msg) => {
    const key = String(msg.from?.id ?? '');
    if (busy.has(key)) return void bot.sendMessage(msg.chat.id, 'Жрец ещё отвечает на прошлое слово.');
    busy.add(key);
    const work = deps.scoped ? deps.scoped({ ownerId: key }, () => handle(msg)) : handle(msg);
    work
      .catch((err) => {
        console.error('[telegram]', err);
        ops.event({ at: new Date().toISOString(), level: 'error', event: 'message_failed', ownerId: key, data: { error: String(err), stack: (err as Error)?.stack?.slice(0, 1500) } });
        bot.sendMessage(msg.chat.id, 'Что-то пошло не так. Мы уже знаем и чиним.').catch(() => undefined);
      })
      .finally(() => busy.delete(key));
  });

  let ticking = false;
  setInterval(() => {
    if (ticking) return;
    ticking = true;
    ops
      .getSettings()
      .then((s) => (s.paused ? null : runDueCities(deps, locks)))
      .catch((err) => {
        console.error('[tick]', err);
        ops.event({ at: new Date().toISOString(), level: 'error', event: 'tick_failed', data: { error: String(err) } });
      })
      .finally(() => (ticking = false));
  }, TICK_MS);

  const opsToken = process.env.OPS_TOKEN;
  const server = opsToken
    ? startHttp(
        [
          opsHandler({
            token: opsToken,
            ops,
            storage: deps.storage,
            actions: {
              say: (ownerId, text) => reply(ownerId, Number(ownerId), text, false, 'system'),
              reset: (ownerId) => resetPlayer(deps, ownerId),
            },
          }),
        ],
        Number(process.env.PORT ?? 3000),
      )
    : null;

  const stop = async () => {
    await bot.stopPolling();
    server?.close();
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  ops.event({ at: new Date().toISOString(), level: 'info', event: 'bot_started' });
  console.log('cloudshire: бот запущен');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
