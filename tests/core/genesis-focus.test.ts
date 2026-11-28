import { describe, expect, test } from 'vitest';
import { genesisFocusBook } from '../../src/agents/city-genesis/focus.js';
import { drawFocus, parseFocusBook } from '../../src/core/genesis-focus.js';
import { seededRng } from '../../src/core/random.js';

describe('фокусы генезиса', () => {
  test('книга с диска цела: фокусов больше, чем берётся', () => {
    const book = genesisFocusBook();
    expect(book.focus.length).toBeGreaterThan(book.count * 3);
  });

  test('жребий даёт count разных фокусов, и у разных городов они разные', () => {
    const book = genesisFocusBook();
    const a = drawFocus(book, seededRng(1));
    const b = drawFocus(book, seededRng(2));
    expect(new Set(a).size).toBe(book.count);
    expect(a).not.toEqual(b);
  });

  test('повтор в книге — ошибка', () => {
    expect(() => parseFocusBook({ count: 1, focus: ['вера', 'вера'] })).toThrow();
  });
});
