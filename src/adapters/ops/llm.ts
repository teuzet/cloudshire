/**
 * Обёртка модели для журнала эксплуатации: каждый вызов ложится в OpsLog
 * с ценой, рамкой игрока/города и полным телом (промпт, сообщения, ответ).
 */

import { randomUUID } from 'node:crypto';
import type { Llm, LlmRequest, LlmResponse } from '../../ports/llm.js';
import type { OpsLog } from '../../ports/ops.js';
import { renderCall } from '../llm/logging.js';
import { callUsd, type PriceTable } from './prices.js';
import { currentScope } from './scope.js';

export class OpsLlm implements Llm {
  constructor(
    private readonly inner: Llm,
    private readonly log: OpsLog,
    private readonly prices: PriceTable,
  ) {}

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    const scope = currentScope();
    let response: LlmResponse | null = null;
    let error: string | null = null;
    try {
      response = await this.inner.complete(request);
      return response;
    } catch (err) {
      error = String(err);
      throw err;
    } finally {
      const ms = Date.now() - started;
      const usage = response?.usage ?? { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
      try {
        this.log.call({
          id: `${started.toString(36)}-${randomUUID().slice(0, 8)}`,
          at: new Date(started).toISOString(),
          ...scope,
          agent: request.agent,
          model: request.model,
          ms,
          ok: !error,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedInputTokens: usage.cachedInputTokens,
          cacheWriteTokens: usage.cacheWriteTokens ?? 0,
          reasoningTokens: usage.reasoningTokens ?? 0,
          ...(request.effort ? { effort: request.effort } : {}),
          usd: callUsd(this.prices, request.model, usage),
          ...(error ? { error } : {}),
          body: renderCall(request, response, error, ms),
        });
      } catch {
        // Журнал не должен ронять игру.
      }
    }
  }
}
