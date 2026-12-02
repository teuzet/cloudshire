/**
 * Склейка журнала с клиентом: вести, ушедшие игроку, ложатся в журнал;
 * ошибки игры зовут админа; HTTP-сервер собирает обработчики (/ops, /admin, мини-аппка).
 */

import http from 'node:http';
import type { Notifier, OutboundMessage } from '../../ports/notifier.js';
import type { EventRecord, OpsLog, OpsStore } from '../../ports/ops.js';
import type { Handler } from './http.js';

/** Notifier, который пишет каждую весть в журнал как исходящее сообщение. */
export class RecordingNotifier implements Notifier {
  constructor(
    private readonly inner: Notifier,
    private readonly log: OpsLog,
  ) {}

  async send(message: OutboundMessage): Promise<void> {
    await this.inner.send(message);
    this.log.message({
      at: new Date().toISOString(),
      ownerId: message.ownerId,
      ...(message.cityId ? { cityId: message.cityId } : {}),
      direction: 'out',
      kind: message.kind,
      text: message.text,
    });
  }
}

/**
 * Каждая ошибка игры (level error) зовёт alert, но не чаще раза в `quietMs`:
 * накопившееся за тишину приходит одной строкой со следующей ошибкой.
 */
export function watchErrors(ops: OpsStore, alert: (text: string) => void, quietMs = 10 * 60_000): void {
  const event = ops.event.bind(ops);
  let lastAt = 0;
  let missed = 0;
  ops.event = (record: EventRecord) => {
    event(record);
    if (record.level !== 'error') return;
    const now = Date.now();
    if (now - lastAt < quietMs) return void (missed += 1);
    const extra = missed ? ` (и ещё ${missed} с прошлого раза)` : '';
    lastAt = now;
    missed = 0;
    const who = record.ownerId ? ` · игрок ${record.ownerId}` : record.cityId ? ` · город ${record.cityId}` : '';
    alert(`⚠️ ${record.event}${who}${extra}\n${JSON.stringify(record.data ?? {}).slice(0, 600)}`);
  };
}

export function startHttp(handlers: Handler[], port: number): http.Server {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      for (const handle of handlers) if (await handle(req, res, url)) return;
      res.writeHead(404).end();
    } catch (err) {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(err));
    }
  });
  server.listen(port, () => console.log(`cloudshire: http на порту ${(server.address() as { port: number }).port}`));
  return server;
}
