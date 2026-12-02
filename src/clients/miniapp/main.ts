/**
 * Грейбокс мини-аппки без бота и без моделей: страница и вид города с диска.
 *
 *   npm run miniapp                       — пример из src/clients/miniapp/sample-view.json
 *   npm run miniapp -- <city.json>        — город из файла хранилища (data/cities/*.json)
 *   npm run miniapp -- <city.json> --dump <out.json>  — записать вид в файл и выйти
 *
 *   Картины берутся рядом с городом: <data>/pictures для <data>/cities/<id>.json.
 *   PORT (по умолчанию 3100)
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { FilePictureStore } from '../../adapters/images/file.js';
import type { City } from '../../core/city.js';
import { parseRules } from '../../core/rules.js';
import { readYaml } from '../app.js';
import { miniappView, type MiniappView } from './view.js';

const PAGE = new URL('./page.html', import.meta.url);
const SAMPLE = new URL('./sample-view.json', import.meta.url);

/** День, на котором город сохранён: последнее, что с ним случилось. */
function savedDay(city: City): number {
  return Math.max(city.createdDay, city.mana.day, ...city.chronicle.map((c) => c.day));
}

function viewFrom(file: string | undefined): MiniappView {
  if (!file) return JSON.parse(fs.readFileSync(SAMPLE, 'utf8')) as MiniappView;
  const city = JSON.parse(fs.readFileSync(file, 'utf8')) as City;
  return miniappView(parseRules(readYaml('config/game.yaml')), city, savedDay(city));
}

function main(): void {
  const args = process.argv.slice(2);
  const dump = args.indexOf('--dump');
  const file = args.find((a, i) => !a.startsWith('--') && i !== dump + 1);
  if (dump >= 0) {
    fs.writeFileSync(args[dump + 1] ?? 'view.json', `${JSON.stringify(viewFrom(file), null, 2)}\n`);
    return;
  }
  const pictures = new FilePictureStore(file ? path.resolve(path.dirname(file), '..', 'pictures') : path.resolve('data', 'pictures'));
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/picture/')) {
      const picture = await pictures.load(url.pathname.slice('/picture/'.length)).catch(() => null);
      if (!picture) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': picture.mime });
      return void res.end(picture.bytes);
    }
    if (url.pathname === '/api/view') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return void res.end(JSON.stringify(viewFrom(file)));
    }
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return void res.end(fs.readFileSync(PAGE, 'utf8'));
    }
    res.writeHead(404).end();
  });
  const port = Number(process.env.PORT ?? 3100);
  server.listen(port, () => console.log(`мини-аппка: http://localhost:${port}`));
}

main();
