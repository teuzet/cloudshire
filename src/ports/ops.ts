/**
 * Журнал эксплуатации: вызовы моделей с ценой, переписка с игроками, ошибки и события.
 * Пишут клиенты и адаптеры, читают админка, отчёты и Claude через /ops.
 * Запись никогда не роняет игру: адаптер глотает свои сбои.
 */

/** Чей это вызов или событие. Ставит клиент вокруг обработки сообщения или дня города. */
export interface OpsScope {
  ownerId?: string;
  cityId?: string;
}

/** Выполнить работу в рамке игрока или города: всё, что случится внутри, ляжет в журнал с этой рамкой. */
export type RunScoped = <T>(scope: OpsScope, work: () => Promise<T>) => Promise<T>;

export interface CallRecord extends OpsScope {
  id: string;
  at: string;
  agent: string;
  model: string;
  ms: number;
  ok: boolean;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  effort?: string;
  /** Цена вызова в долларах по таблице config/prices.yaml. */
  usd: number;
  error?: string;
  /** Промпт, сообщения и ответ целиком (markdown). В списках не отдаётся. */
  body?: string;
}

export interface MessageRecord extends OpsScope {
  at: string;
  ownerId: string;
  /** in — написал игрок; out — ушло игроку. */
  direction: 'in' | 'out';
  /** player — слово игрока; reply — ответ на него; news — весть; system — служебное. */
  kind: 'player' | 'reply' | 'news' | 'system';
  text: string;
  /** Имя игрока в Telegram, если известно (только у входящих). */
  from?: string;
}

export interface EventRecord extends OpsScope {
  at: string;
  level: 'info' | 'warn' | 'error';
  event: string;
  data?: Record<string, unknown>;
}

/** Настройки игры, которые админ меняет на ходу. */
export interface OpsSettings {
  /** Кому можно играть, кроме TELEGRAM_ALLOW_IDS. */
  allow: string[];
  /** Мир на паузе: дни не идут, бот отвечает, что мир спит. */
  paused: boolean;
}

export interface OpsQuery {
  /** ISO-время: не раньше. */
  since?: string;
  until?: string;
  ownerId?: string;
  cityId?: string;
  agent?: string;
  level?: EventRecord['level'];
  /** Только неудачные вызовы. */
  failed?: boolean;
  /** Сколько последних записей вернуть (по умолчанию 200). */
  limit?: number;
}

export interface OpsLog {
  call(record: CallRecord): void;
  message(record: MessageRecord): void;
  event(record: EventRecord): void;
}

export interface OpsReader {
  /** Вызовы без тел, новые в конце. */
  calls(query: OpsQuery): Promise<CallRecord[]>;
  /** Один вызов с телом. */
  getCall(id: string): Promise<CallRecord | null>;
  messages(query: OpsQuery): Promise<MessageRecord[]>;
  events(query: OpsQuery): Promise<EventRecord[]>;
  getSettings(): Promise<OpsSettings>;
  saveSettings(settings: OpsSettings): Promise<void>;
}

export interface OpsStore extends OpsLog, OpsReader {
  /** Дождаться, пока записи дойдут до хранилища (тесты, остановка). */
  flush(): Promise<void>;
}
