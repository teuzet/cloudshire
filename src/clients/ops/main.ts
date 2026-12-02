/**
 * Журнал эксплуатации из командной строки: читает ту же базу, что бот (MONGODB_URI или DATA_DIR).
 * Нужен, когда до /ops бота не достучаться: Claude запускает это на компьютере Ника.
 *
 *   npm run ops -- summary [часы|all]          — сводка (по умолчанию 24 ч)
 *   npm run ops -- messages [ownerId] [часы]   — переписка
 *   npm run ops -- calls [ownerId] [часы]      — вызовы моделей
 *   npm run ops -- call <id>                   — вызов целиком
 *   npm run ops -- events [часы]               — ошибки и предупреждения
 */

import { buildStorage, loadDotEnv } from '../app.js';
import type { OpsQuery } from '../../ports/ops.js';
import { callsTable, eventsList, sinceHours, summaryReport, transcript } from './report.js';

function windowOf(raw: string | undefined): OpsQuery {
  if (raw === 'all') return {};
  return { since: sinceHours(Number(raw) || 24) };
}

const isOwner = (s: string | undefined): s is string => !!s && /^\d{4,}$/.test(s);

async function main(): Promise<void> {
  loadDotEnv();
  const [cmd = 'summary', a, b] = process.argv.slice(2);
  const { storage, ops, close } = await buildStorage(process.env);
  try {
    if (cmd === 'summary') process.stdout.write(await summaryReport(ops, storage, windowOf(a)));
    else if (cmd === 'messages') {
      const q = isOwner(a) ? { ...windowOf(b), ownerId: a } : windowOf(a);
      process.stdout.write(transcript(await ops.messages({ limit: 500, ...q })));
    } else if (cmd === 'calls') {
      const q = isOwner(a) ? { ...windowOf(b), ownerId: a } : windowOf(a);
      process.stdout.write(callsTable(await ops.calls(q)));
    } else if (cmd === 'call') {
      const call = a ? await ops.getCall(a) : null;
      process.stdout.write(call?.body ?? 'нет такого вызова\n');
    } else if (cmd === 'events') process.stdout.write(eventsList(await ops.events(windowOf(a))));
    else throw new Error(`не знаю команду ${cmd}: summary, messages, calls, call, events`);
  } finally {
    await close();
  }
}

main().catch((err) => {
  console.error(String(err));
  process.exit(1);
});
