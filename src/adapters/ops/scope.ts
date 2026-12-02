/**
 * Рамка игрока или города для журнала: живёт в AsyncLocalStorage, поэтому
 * вызовы моделей глубоко внутри потоков знают, чьи они, без протаскивания параметров.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { OpsScope, RunScoped } from '../../ports/ops.js';

const storage = new AsyncLocalStorage<OpsScope>();

export const runScoped: RunScoped = (scope, work) => storage.run({ ...storage.getStore(), ...scope }, work);

export function currentScope(): OpsScope {
  return storage.getStore() ?? {};
}
