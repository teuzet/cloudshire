/** Фокусы генезиса с диска: читаются один раз, как prompt.md. */

import yaml from 'js-yaml';
import { parseFocusBook, type GenesisFocusBook } from '../../core/genesis-focus.js';
import { loadPrompt } from '../_shared/canon.js';

let book: GenesisFocusBook | null = null;

export function genesisFocusBook(): GenesisFocusBook {
  book ??= parseFocusBook(yaml.load(loadPrompt(import.meta.url, 'focus.yaml')));
  return book;
}
