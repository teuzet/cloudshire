import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { FakeLlm, textReply } from '../../src/adapters/llm/fake.js';
import { OpsLlm } from '../../src/adapters/ops/llm.js';
import { MemoryOps } from '../../src/adapters/ops/memory.js';
import { callUsd, parsePrices } from '../../src/adapters/ops/prices.js';
import { runScoped } from '../../src/adapters/ops/scope.js';
import { MemoryStorage } from '../../src/adapters/storage/memory.js';
import { opsHandler } from '../../src/clients/ops/http.js';
import { summaryReport } from '../../src/clients/ops/report.js';
import { startHttp, watchErrors } from '../../src/clients/ops/wiring.js';

const prices = parsePrices({
  default: { input: 1, cached: 0.1, output: 2 },
  models: { 'claude-sonnet-5-5': { input: 2, cached: 0.1, output: 10 } },
  pictures: { island: 0.05 },
});

describe('цена вызова', () => {
  test('кэш, запись в кэш и выход считаются по своей цене', () => {
    // 1000 входа: 600 из кэша, 100 записано, 300 свежих; 500 выхода.
    const usd = callUsd(prices, 'openai:gpt-5.6-luna', { inputTokens: 1000, cachedInputTokens: 600, cacheWriteTokens: 100, outputTokens: 500 });
    expect(usd).toBeCloseTo((300 * 1 + 100 * 1.25 + 600 * 0.1 + 500 * 2) / 1e6, 9);
  });

  test('модель находится по подстроке, с провайдером в имени', () => {
    expect(callUsd(prices, 'anthropic:claude-sonnet-5-5', { inputTokens: 1e6, cachedInputTokens: 0, outputTokens: 0 })).toBe(2);
  });
});

describe('журнал вызовов', () => {
  test('вызов ложится с рамкой игрока, ценой и телом', async () => {
    const ops = new MemoryOps();
    const llm = new OpsLlm(new FakeLlm().always('priest', textReply('Слушаю.')), ops, prices);
    await runScoped({ ownerId: '42' }, () =>
      runScoped({ cityId: 'c1' }, () => llm.complete({ agent: 'priest', model: 'openai:x', system: 'Ты жрец.', messages: [{ role: 'user', content: 'Привет' }] })),
    );
    const [call] = await ops.calls({});
    expect(call).toMatchObject({ agent: 'priest', ownerId: '42', cityId: 'c1', ok: true });
    expect(call?.body).toBeUndefined();
    const full = await ops.getCall(call!.id);
    expect(full?.body).toContain('Ты жрец.');
    expect(full?.body).toContain('Слушаю.');
  });

  test('неудачный вызов тоже записан и пробрасывает ошибку', async () => {
    const ops = new MemoryOps();
    const llm = new OpsLlm({ complete: async () => Promise.reject(new Error('429')) }, ops, prices);
    await expect(llm.complete({ agent: 'herald', model: 'm', system: '', messages: [] })).rejects.toThrow('429');
    expect(await ops.calls({ failed: true })).toHaveLength(1);
  });

  test('файловый журнал переживает перезапуск', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-'));
    const a = new MemoryOps(dir);
    a.message({ at: '2026-12-01T10:00:00.000Z', ownerId: '7', direction: 'in', kind: 'player', text: 'Строим мост' });
    a.call({ id: 'x1', at: '2026-12-01T10:00:01.000Z', agent: 'priest', model: 'm', ms: 1, ok: true, inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, usd: 0.01, body: 'тело' });
    await a.saveSettings({ allow: ['7'], paused: true });
    const b = new MemoryOps(dir);
    expect(await b.messages({ ownerId: '7' })).toHaveLength(1);
    expect((await b.getCall('x1'))?.body).toBe('тело');
    expect(await b.getSettings()).toEqual({ allow: ['7'], paused: true });
  });

  test('ошибки зовут админа не чаще раза за тишину', () => {
    const ops = new MemoryOps();
    const alerts: string[] = [];
    watchErrors(ops, (t) => alerts.push(t), 60_000);
    for (let i = 0; i < 3; i++) ops.event({ at: new Date().toISOString(), level: 'error', event: 'advance_failed', cityId: 'c1' });
    ops.event({ at: new Date().toISOString(), level: 'warn', event: 'agent_slow' });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('advance_failed');
  });
});

describe('сводка и /ops', () => {
  const ops = new MemoryOps();
  const storage = new MemoryStorage();
  const now = new Date().toISOString();
  ops.message({ at: now, ownerId: '42', direction: 'in', kind: 'player', text: 'Поднимите стены', from: 'Аня @anya' });
  ops.message({ at: now, ownerId: '42', direction: 'out', kind: 'reply', text: 'Будет сделано.' });
  ops.call({ id: 'k1', at: now, ownerId: '42', agent: 'priest', model: 'm', ms: 900, ok: true, inputTokens: 1000, outputTokens: 100, cachedInputTokens: 500, cacheWriteTokens: 0, reasoningTokens: 0, usd: 0.25, body: '# priest' });
  ops.event({ at: now, level: 'error', event: 'advance_failed', ownerId: '42', data: { error: 'boom' } });
  const said: string[] = [];
  const server = startHttp([opsHandler({ token: 'secret', ops, storage, actions: { say: async (id, t) => void said.push(`${id}:${t}`), reset: async () => undefined } })], 0);
  afterAll(() => server.close());
  const base = (): string => `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const request = async (p: string, init: { method?: string; token?: string; body?: unknown } = {}): Promise<{ status: number; text: string }> =>
    new Promise((resolve, reject) => {
      const req = http.request(`${base()}${p}`, { method: init.method ?? 'GET', headers: init.token ? { authorization: `Bearer ${init.token}` } : {} }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on('error', reject);
      if (init.body) req.write(JSON.stringify(init.body));
      req.end();
    });

  test('сводка называет игрока, цену и ошибку', async () => {
    const text = await summaryReport(ops, storage, {});
    expect(text).toContain('Аня @anya');
    expect(text).toContain('$0.250');
    expect(text).toContain('advance_failed');
  });

  test('без токена — 401, с токеном — сводка, переписка и тело вызова', async () => {
    await new Promise((r) => server.listening ? r(null) : server.once('listening', r));
    expect((await request('/ops/summary')).status).toBe(401);
    expect((await request('/ops/summary', { token: 'wrong' })).status).toBe(401);
    expect((await request('/health')).status).toBe(200);
    expect((await request('/ops/summary', { token: 'secret' })).text).toContain('priest');
    expect((await request('/ops/messages?owner=42', { token: 'secret' })).text).toContain('Поднимите стены');
    expect((await request('/ops/call/k1', { token: 'secret' })).text).toBe('# priest');
  });

  test('допуск, пауза и слово игроку', async () => {
    await request('/ops/allow', { method: 'POST', token: 'secret', body: { id: '99' } });
    await request('/ops/pause', { method: 'POST', token: 'secret' });
    expect(await ops.getSettings()).toEqual({ allow: ['99'], paused: true });
    await request('/ops/say', { method: 'POST', token: 'secret', body: { ownerId: '42', text: 'Привет от Ника' } });
    expect(said).toEqual(['42:Привет от Ника']);
    expect((await request('/ops/reset', { method: 'POST', token: 'secret', body: { ownerId: '42' } })).status).toBe(400);
  });
});
