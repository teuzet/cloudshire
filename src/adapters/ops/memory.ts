/**
 * Журнал эксплуатации в памяти, по желанию с копией в JSONL-файлах (локальная игра без Mongo):
 *   <dir>/calls.jsonl, messages.jsonl, events.jsonl, settings.json
 * Тела вызовов в файле лежат рядом: <dir>/calls/<id>.md.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { CallRecord, EventRecord, MessageRecord, OpsQuery, OpsSettings, OpsStore } from '../../ports/ops.js';

const DEFAULT_LIMIT = 200;

export function matches(r: { at: string; ownerId?: string; cityId?: string; agent?: string; level?: string; ok?: boolean }, q: OpsQuery): boolean {
  if (q.since && r.at < q.since) return false;
  if (q.until && r.at > q.until) return false;
  if (q.ownerId && r.ownerId !== q.ownerId) return false;
  if (q.cityId && r.cityId !== q.cityId) return false;
  if (q.agent && r.agent !== q.agent) return false;
  if (q.level && r.level !== q.level) return false;
  if (q.failed && r.ok !== false) return false;
  return true;
}

function last<T>(rows: T[], q: OpsQuery): T[] {
  const limit = q.limit ?? DEFAULT_LIMIT;
  return limit > 0 ? rows.slice(-limit) : rows;
}

function readJsonl<T>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as T];
      } catch {
        return [];
      }
    });
}

export class MemoryOps implements OpsStore {
  private readonly callRows: CallRecord[] = [];
  private readonly bodies = new Map<string, string>();
  private readonly messageRows: MessageRecord[];
  private readonly eventRows: EventRecord[];
  private settings: OpsSettings = { allow: [], paused: false };

  constructor(private readonly dir: string | null = null) {
    if (dir) {
      fs.mkdirSync(path.join(dir, 'calls'), { recursive: true });
      this.callRows = readJsonl<CallRecord>(path.join(dir, 'calls.jsonl'));
      const settings = path.join(dir, 'settings.json');
      if (fs.existsSync(settings)) this.settings = JSON.parse(fs.readFileSync(settings, 'utf8')) as OpsSettings;
    }
    this.messageRows = dir ? readJsonl<MessageRecord>(path.join(dir, 'messages.jsonl')) : [];
    this.eventRows = dir ? readJsonl<EventRecord>(path.join(dir, 'events.jsonl')) : [];
  }

  private append(name: string, row: unknown): void {
    if (!this.dir) return;
    try {
      fs.appendFileSync(path.join(this.dir, name), JSON.stringify(row) + '\n');
    } catch {
      // Журнал не должен ронять игру.
    }
  }

  call(record: CallRecord): void {
    const { body, ...row } = record;
    this.callRows.push(row);
    this.append('calls.jsonl', row);
    if (body == null) return;
    if (this.dir) {
      try {
        fs.writeFileSync(path.join(this.dir, 'calls', `${record.id}.md`), body);
      } catch {
        // то же
      }
    } else this.bodies.set(record.id, body);
  }

  message(record: MessageRecord): void {
    this.messageRows.push(record);
    this.append('messages.jsonl', record);
  }

  event(record: EventRecord): void {
    this.eventRows.push(record);
    this.append('events.jsonl', record);
  }

  async calls(q: OpsQuery): Promise<CallRecord[]> {
    return last(this.callRows.filter((r) => matches(r, q)), q);
  }

  async getCall(id: string): Promise<CallRecord | null> {
    const row = this.callRows.find((r) => r.id === id);
    if (!row) return null;
    let body = this.bodies.get(id);
    if (body == null && this.dir) {
      const file = path.join(this.dir, 'calls', `${id}.md`);
      if (fs.existsSync(file)) body = fs.readFileSync(file, 'utf8');
    }
    return body == null ? { ...row } : { ...row, body };
  }

  async messages(q: OpsQuery): Promise<MessageRecord[]> {
    return last(this.messageRows.filter((r) => matches(r, q)), q);
  }

  async events(q: OpsQuery): Promise<EventRecord[]> {
    return last(this.eventRows.filter((r) => matches(r, q)), q);
  }

  async getSettings(): Promise<OpsSettings> {
    return { ...this.settings, allow: [...this.settings.allow] };
  }

  async saveSettings(settings: OpsSettings): Promise<void> {
    this.settings = { ...settings, allow: [...settings.allow] };
    if (this.dir) fs.writeFileSync(path.join(this.dir, 'settings.json'), JSON.stringify(this.settings, null, 2));
  }

  async flush(): Promise<void> {}
}
