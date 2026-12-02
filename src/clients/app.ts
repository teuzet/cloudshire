/**
 * Сборка приложения для клиентов: конфиг с диска, адаптеры по окружению, мир.
 * Ключи берутся только из окружения и никуда не пишутся.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { systemClock } from '../adapters/clock/system.js';
import { AnthropicLlm } from '../adapters/llm/anthropic.js';
import { LoggingLlm } from '../adapters/llm/logging.js';
import { OpenAiLlm } from '../adapters/llm/openai.js';
import { RoutingLlm } from '../adapters/llm/router.js';
import { systemRandom } from '../adapters/random/system.js';
import { FilePictureStore } from '../adapters/images/file.js';
import { MongoPictureStore } from '../adapters/images/mongo.js';
import { OpenAiPainter } from '../adapters/images/openai.js';
import { FileStorage } from '../adapters/storage/file.js';
import { OpsLlm } from '../adapters/ops/llm.js';
import { MemoryOps } from '../adapters/ops/memory.js';
import { MongoOps } from '../adapters/ops/mongo.js';
import { OpsPainter } from '../adapters/ops/painter.js';
import { parsePrices, type PriceTable } from '../adapters/ops/prices.js';
import { currentScope, runScoped } from '../adapters/ops/scope.js';
import { MongoStorage } from '../adapters/storage/mongo.js';
import { parseAgentSettings, parsePictureSettings } from '../agents/_shared/settings.js';
import { parseRules } from '../core/rules.js';
import { parseScenario } from '../core/world/scenario.js';
import { CityLocks } from '../flows/city-lock.js';
import type { FlowDeps, FlowLog } from '../flows/context.js';
import { ensureWorld, type NamesFile } from '../flows/world.js';
import type { Llm } from '../ports/llm.js';
import type { PictureStore } from '../ports/images.js';
import type { Notifier } from '../ports/notifier.js';
import type { OpsLog, OpsStore } from '../ports/ops.js';
import type { Storage } from '../ports/storage.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Локально ключи удобно держать в .env (он в .gitignore). В облаке они приходят из секретов окружения. */
export function loadDotEnv(): void {
  const file = path.join(ROOT, '.env');
  if (fs.existsSync(file) && typeof process.loadEnvFile === 'function') process.loadEnvFile(file);
}

export function readYaml(file: string): unknown {
  return yaml.load(fs.readFileSync(path.join(ROOT, file), 'utf8'));
}

export function loadScenarios() {
  const dir = path.join(ROOT, 'scenarios');
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => parseScenario(readYaml(`scenarios/${f}`)));
}

export const consoleLog: FlowLog = {
  warn(event, data) {
    console.warn(JSON.stringify({ at: new Date().toISOString(), event, ...data }));
  },
};

/** Предупреждения потоков: в консоль и в журнал эксплуатации с рамкой игрока. */
export function opsFlowLog(ops: OpsLog): FlowLog {
  return {
    warn(event, data) {
      consoleLog.warn(event, data);
      // Сбой агента с запасным путём и сбой дня города — ошибки: их надо видеть в сводке.
      const level = event.endsWith('_failed') ? 'error' : 'warn';
      ops.event({ at: new Date().toISOString(), level, event, ...currentScope(), data });
    },
  };
}

export function loadPrices(): PriceTable {
  return parsePrices(readYaml('config/prices.yaml'));
}

export function buildLlm(env: NodeJS.ProcessEnv): Llm {
  const providers: Record<string, Llm> = {};
  if (env.OPENAI_API_KEY) providers.openai = new OpenAiLlm({ apiKey: env.OPENAI_API_KEY, cacheKey: env.LLM_CACHE_KEY !== '0', explicitCache: env.LLM_CACHE_EXPLICIT !== '0', ...(env.LLM_PREFIX_FILE ? { prefixFile: env.LLM_PREFIX_FILE } : {}) });
  if (env.ANTHROPIC_API_KEY) providers.anthropic = new AnthropicLlm({ apiKey: env.ANTHROPIC_API_KEY });
  // В облачной сессии Claude Code переменную ANTHROPIC_API_KEY не видно, а ANTHROPIC_BASE_URL ведёт в прокси сессии:
  // ключ под другим именем идёт прямо в API Anthropic.
  else if (env.CLOUDSHIRE_ANTHROPIC_KEY) providers.anthropic = new AnthropicLlm({ apiKey: env.CLOUDSHIRE_ANTHROPIC_KEY, baseURL: 'https://api.anthropic.com' });
  if (!Object.keys(providers).length) throw new Error('нет ключей моделей: задай OPENAI_API_KEY и/или ANTHROPIC_API_KEY');
  const router = new RoutingLlm(providers);
  // Журнал вызовов агентов: каждый вызов отдельным файлом, см. adapters/llm/logging.ts.
  return env.AGENT_LOG_DIR ? new LoggingLlm(router, path.resolve(env.AGENT_LOG_DIR)) : router;
}

export async function buildStorage(env: NodeJS.ProcessEnv): Promise<{ storage: Storage; pictures: PictureStore; ops: OpsStore; close: () => Promise<void> }> {
  if (env.MONGODB_URI) {
    const mongo = await MongoStorage.connect(env.MONGODB_URI, env.MONGODB_DB ?? 'cloudshire');
    const ops = await MongoOps.open(mongo.database);
    return { storage: mongo, pictures: new MongoPictureStore(mongo.database), ops, close: async () => (await ops.flush(), await mongo.close()) };
  }
  const dir = path.resolve(env.DATA_DIR ?? path.join(ROOT, 'data'));
  return { storage: new FileStorage(dir), pictures: new FilePictureStore(path.join(dir, 'pictures')), ops: new MemoryOps(path.join(dir, 'ops')), close: async () => undefined };
}

/** Картины рисует OpenAI. Нет ключа, нет раздела pictures или PICTURES=0 — город живёт без картин. */
function buildPictures(env: NodeJS.ProcessEnv, store: PictureStore, ops: OpsLog, prices: PriceTable): FlowDeps['pictures'] {
  const settings = parsePictureSettings(readYaml('config/agents.yaml'));
  if (!settings || !env.OPENAI_API_KEY || env.PICTURES === '0') return undefined;
  return { painter: new OpsPainter(new OpenAiPainter({ apiKey: env.OPENAI_API_KEY }), ops, prices), store, settings };
}

export interface App {
  deps: FlowDeps;
  /** Где лежат картины: клиенты отдают их мини-аппке, даже когда рисовать нечем. */
  pictures: PictureStore;
  /** Журнал эксплуатации: вызовы с ценой, переписка, ошибки; настройки админа. */
  ops: OpsStore;
  locks: CityLocks;
  close: () => Promise<void>;
}

export async function buildApp(env: NodeJS.ProcessEnv, notifier: Notifier, overrides: { llm?: Llm } = {}): Promise<App> {
  const rules = parseRules(readYaml('config/game.yaml'));
  const settings = parseAgentSettings(readYaml('config/agents.yaml'));
  const { storage, pictures, ops, close } = await buildStorage(env);
  const prices = loadPrices();
  const deps: FlowDeps = {
    rules,
    agents: { llm: new OpsLlm(overrides.llm ?? buildLlm(env), ops, prices), settings },
    storage,
    clock: systemClock,
    random: systemRandom,
    notifier,
    scenarios: loadScenarios(),
    log: opsFlowLog(ops),
    scoped: runScoped,
  };
  // Подменённая модель (тесты, кассеты) — и без настоящих картин.
  const painting = overrides.llm ? undefined : buildPictures(env, pictures, ops, prices);
  if (painting) deps.pictures = painting;
  await ensureWorld(deps, { names: readYaml('config/names.yaml') as NamesFile });
  return { deps, pictures, ops, locks: new CityLocks(), close };
}
