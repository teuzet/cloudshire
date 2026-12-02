/** Обёртка рисовальщика для журнала: картина — тоже вызов модели со своей ценой. */

import { randomUUID } from 'node:crypto';
import type { Painter, PaintRequest, Picture } from '../../ports/images.js';
import type { OpsLog } from '../../ports/ops.js';
import type { PriceTable } from './prices.js';
import { currentScope } from './scope.js';

export class OpsPainter implements Painter {
  constructor(
    private readonly inner: Painter,
    private readonly log: OpsLog,
    private readonly prices: PriceTable,
  ) {}

  async paint(request: PaintRequest): Promise<Picture> {
    const started = Date.now();
    let error: string | null = null;
    try {
      return await this.inner.paint(request);
    } catch (err) {
      error = String(err);
      throw err;
    } finally {
      try {
        this.log.call({
          id: `${started.toString(36)}-${randomUUID().slice(0, 8)}`,
          at: new Date(started).toISOString(),
          ...currentScope(),
          agent: `painter:${request.purpose}`,
          model: request.model,
          ms: Date.now() - started,
          ok: !error,
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          usd: error ? 0 : (this.prices.pictures[request.purpose] ?? 0),
          ...(error ? { error } : {}),
          body: `# painter:${request.purpose} · ${request.model} · ${request.size} ${request.quality}\n\n${request.prompt}\n`,
        });
      } catch {
        // Журнал не должен ронять игру.
      }
    }
  }
}
