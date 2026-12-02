/**
 * Грейбокс мини-аппки без бота и без моделей: страница и вид города с диска.
 *
 *   npm run miniapp                       — пример из src/clients/miniapp/sample-view.json
 *   npm run miniapp -- <city.json>        — город из файла хранилища (data/cities/*.json)
 *   npm run miniapp -- <city.json> --dump <out.json>  — записать вид в файл и выйти
 *   npm run miniapp -- <city.json> --place            — пробно: разместить город на карте моделью
 *                                                      (map-placer, настоящая модель) и записать в файл
 *
 *   PORT (по умолчанию 3100)
 */

import fs from 'node:fs';
import http from 'node:http';
import type { City } from '../../core/city.js';
import { parseRules } from '../../core/rules.js';
import { buildLlm, loadDotEnv, readYaml } from '../app.js';
import { parseAgentSettings } from '../../agents/_shared/settings.js';
import type { AgentEvent } from '../../agents/_shared/runtime.js';
import { placeCity } from '../../flows/map.js';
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

async function place(file: string): Promise<void> {
  loadDotEnv();
  const city = JSON.parse(fs.readFileSync(file, 'utf8')) as City;
  let usage = { input: 0, output: 0 };
  const agents = {
    llm: buildLlm(process.env),
    settings: parseAgentSettings(readYaml('config/agents.yaml')),
    onCall: (e: AgentEvent) => {
      usage = { input: usage.input + (e.response?.usage.inputTokens ?? 0), output: usage.output + (e.response?.usage.outputTokens ?? 0) };
    },
  };
  const done = await placeCity(agents, city);
  fs.writeFileSync(file, JSON.stringify(city, null, 2));
  console.log(`размещено: ${done}; токены: вход ${usage.input}, выход ${usage.output}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--place')) return place(args.find((a) => !a.startsWith('--'))!);
  const dump = args.indexOf('--dump');
  const file = args.find((a, i) => !a.startsWith('--') && i !== dump + 1);
  if (dump >= 0) {
    fs.writeFileSync(args[dump + 1] ?? 'view.json', `${JSON.stringify(viewFrom(file), null, 2)}\n`);
    return;
  }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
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

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
