/**
 * Журнал эксплуатации в MongoDB: коллекции ops_calls, ops_messages, ops_events, ops_settings.
 * Тела вызовов лежат сжатыми (gzip) и живут CALL_TTL_DAYS дней, остальное — бессрочно.
 * Запись не ждёт базу: промисы копятся и дожидаются в flush().
 */

import { gzipSync, gunzipSync } from 'node:zlib';
import { Binary, type Collection, type Db, type Filter } from 'mongodb';
import type { CallRecord, EventRecord, MessageRecord, OpsQuery, OpsSettings, OpsStore } from '../../ports/ops.js';

const CALL_TTL_DAYS = 30;
const DEFAULT_LIMIT = 200;

type CallDoc = Omit<CallRecord, 'body'> & { _id: string; atDate: Date; body?: Binary };
type Row<T> = T & { atDate: Date };

function filter(q: OpsQuery): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  if (q.since || q.until) f.at = { ...(q.since ? { $gte: q.since } : {}), ...(q.until ? { $lte: q.until } : {}) };
  if (q.ownerId) f.ownerId = q.ownerId;
  if (q.cityId) f.cityId = q.cityId;
  if (q.agent) f.agent = q.agent;
  if (q.level) f.level = q.level;
  if (q.failed) f.ok = false;
  return f;
}

async function lastRows<T>(col: Collection<Row<T>>, q: OpsQuery, projection: Record<string, 0> = {}): Promise<T[]> {
  const limit = q.limit ?? DEFAULT_LIMIT;
  const cursor = col.find(filter(q) as Filter<Row<T>>, { projection: { _id: 0, atDate: 0, ...projection } }).sort({ at: -1 });
  const rows = (await (limit > 0 ? cursor.limit(limit) : cursor).toArray()) as unknown as T[];
  return rows.reverse();
}

export class MongoOps implements OpsStore {
  private readonly pending = new Set<Promise<unknown>>();

  private constructor(private readonly db: Db) {}

  static async open(db: Db): Promise<MongoOps> {
    const ops = new MongoOps(db);
    await ops.callsCol.createIndex({ atDate: 1 }, { expireAfterSeconds: CALL_TTL_DAYS * 86400 });
    await ops.callsCol.createIndex({ at: 1 });
    await ops.callsCol.createIndex({ ownerId: 1, at: 1 });
    await ops.messagesCol.createIndex({ ownerId: 1, at: 1 });
    await ops.messagesCol.createIndex({ at: 1 });
    await ops.eventsCol.createIndex({ at: 1 });
    return ops;
  }

  private get callsCol(): Collection<CallDoc> {
    return this.db.collection<CallDoc>('ops_calls');
  }
  private get messagesCol(): Collection<Row<MessageRecord>> {
    return this.db.collection<Row<MessageRecord>>('ops_messages');
  }
  private get eventsCol(): Collection<Row<EventRecord>> {
    return this.db.collection<Row<EventRecord>>('ops_events');
  }

  private track(p: Promise<unknown>): void {
    const safe = p.catch((err) => console.error('[ops] запись не удалась', String(err)));
    this.pending.add(safe);
    void safe.finally(() => this.pending.delete(safe));
  }

  call(record: CallRecord): void {
    const { body, id, ...row } = record;
    const doc: CallDoc = { _id: id, id, ...row, atDate: new Date(record.at), ...(body != null ? { body: new Binary(gzipSync(body)) } : {}) };
    this.track(this.callsCol.insertOne(doc));
  }

  message(record: MessageRecord): void {
    this.track(this.messagesCol.insertOne({ ...record, atDate: new Date(record.at) }));
  }

  event(record: EventRecord): void {
    this.track(this.eventsCol.insertOne({ ...record, atDate: new Date(record.at) }));
  }

  calls(q: OpsQuery): Promise<CallRecord[]> {
    return lastRows<CallRecord>(this.callsCol as unknown as Collection<Row<CallRecord>>, q, { body: 0 });
  }

  async getCall(id: string): Promise<CallRecord | null> {
    const doc = await this.callsCol.findOne({ _id: id });
    if (!doc) return null;
    const { _id, atDate, body, ...row } = doc;
    void _id;
    void atDate;
    return body ? { ...row, body: gunzipSync(Buffer.from(body.buffer)).toString('utf8') } : row;
  }

  messages(q: OpsQuery): Promise<MessageRecord[]> {
    return lastRows(this.messagesCol, q);
  }

  events(q: OpsQuery): Promise<EventRecord[]> {
    return lastRows(this.eventsCol, q);
  }

  async getSettings(): Promise<OpsSettings> {
    const doc = await this.db.collection<{ _id: string } & OpsSettings>('ops_settings').findOne({ _id: 'settings' });
    return { allow: doc?.allow ?? [], paused: doc?.paused ?? false };
  }

  async saveSettings(settings: OpsSettings): Promise<void> {
    await this.db.collection<{ _id: string } & OpsSettings>('ops_settings').replaceOne({ _id: 'settings' }, { ...settings }, { upsert: true });
  }

  async flush(): Promise<void> {
    await Promise.all([...this.pending]);
  }
}
