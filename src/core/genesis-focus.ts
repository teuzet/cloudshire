/**
 * Фокусы генезиса: стороны жизни, вокруг которых складываются заботы нового города.
 * Список лежит рядом с агентом (city-genesis/focus.yaml); здесь форма и жребий.
 */

import { z } from 'zod';
import type { Rng } from './random.js';

const focusSchema = z.object({
  count: z.number().int().min(1).max(6),
  focus: z.array(z.string().min(1)).min(1),
});

export type GenesisFocusBook = z.infer<typeof focusSchema>;

export function parseFocusBook(raw: unknown): GenesisFocusBook {
  const book = focusSchema.parse(raw);
  if (new Set(book.focus).size !== book.focus.length) throw new Error('фокусы генезиса повторяются');
  if (book.focus.length < book.count) throw new Error(`фокусов ${book.focus.length}, а брать нужно ${book.count}`);
  return book;
}

/** count разных фокусов по жребию. */
export function drawFocus(book: GenesisFocusBook, rng: Rng): string[] {
  const pool = [...book.focus];
  const out: string[] = [];
  while (out.length < book.count && pool.length) out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]!);
  return out;
}
