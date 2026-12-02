/**
 * Цена вызова модели по таблице config/prices.yaml (доллары за миллион токенов).
 * Модель ищется по подстроке имени; не нашлась — берётся default.
 */

import { z } from 'zod';
import type { LlmUsage } from '../../ports/llm.js';

const Price = z.object({ input: z.number(), cached: z.number(), output: z.number(), cacheWrite: z.number().default(1.25) });
export type Price = z.infer<typeof Price>;

const PriceFile = z.object({ default: Price, models: z.record(Price).default({}), pictures: z.record(z.number()).default({}) });
export type PriceTable = z.infer<typeof PriceFile>;

export function parsePrices(raw: unknown): PriceTable {
  return PriceFile.parse(raw);
}

export function priceOf(table: PriceTable, model: string): Price {
  const bare = model.includes(':') ? model.slice(model.indexOf(':') + 1) : model;
  const hit = Object.entries(table.models).find(([name]) => bare.includes(name));
  return hit ? hit[1] : table.default;
}

/** Вход без кэша по полной цене, записанное в кэш — с наценкой cacheWrite, прочитанное из кэша — по цене кэша. */
export function callUsd(table: PriceTable, model: string, usage: LlmUsage): number {
  const p = priceOf(table, model);
  const cached = usage.cachedInputTokens;
  const written = usage.cacheWriteTokens ?? 0;
  const fresh = Math.max(0, usage.inputTokens - cached - written);
  const usd = (fresh * p.input + written * p.input * p.cacheWrite + cached * p.cached + usage.outputTokens * p.output) / 1e6;
  return Math.round(usd * 1e6) / 1e6;
}
