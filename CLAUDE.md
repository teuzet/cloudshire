# Cloudshire v2 — инструкции для Claude

Текстовый мультиплеерный годсим в Telegram: игрок — бог-покровитель летающего
города, говорит с верховным жрецом. TypeScript strict, Node 20+, ESM.
Общение с Ником по-русски. Принципы разработки: docs/v2/DEV_PRINCIPLES.md (в ветке v2). Механика мира: docs/design/fronts.md.

## Карта

- `src/core/` — чистая логика мира: правила, время, объекты, фронты, статы, очередь, мана. Без IO, LLM и `process.env`.
- `src/ports/` — интерфейсы Llm, Storage, Clock, Random, Notifier, Painter и PictureStore (картины), OpsStore (журнал эксплуатации).
- `src/adapters/` — реализации портов. Только здесь импортируются SDK, Mongo и Telegram. LLM: openai, anthropic, router, fake (тесты), cassette. Картины: openai (рисовальщик), file/mongo (хранилище).
- `src/agents/<name>/` — LLM-агенты: prompt.md, schema.ts, run.ts, README.md. Список и правила — src/agents/README.md.
- `src/flows/` — игровые потоки: онбординг, генезис, ход жреца, воля игрока, день города, осложнения, посев. Список — src/flows/README.md.
- `src/clients/` — точки входа: `telegram/main.ts` (бот), `dev/main.ts` (игра в браузере), `bench/main.ts` (стенд агентов), `miniapp/` (грейбокс мини-аппки, `npm run miniapp`, см. docs/miniapp/README.md), `paint/main.ts` (дорисовать остров старому городу, `npm run paint`, ходит в модели), `ops/` (журнал эксплуатации: отчёты, HTTP `/ops` и `/admin`, `npm run ops`; см. docs/ops/README.md), `app.ts` (сборка из окружения).
- `bench/` — стенд тюнинга агентов по этапам: кейсы, снимки состояния, прогоны с отчётами. Как пользоваться — bench/README.md.
- `config/agents.yaml` — модели агентов (`провайдер:модель`) и раздел `pictures` (чем рисовать остров).
- `config/prices.yaml` — цены моделей для журнала (`/ops`, админка).
- `config/game.yaml` — все игровые числа. Проверяется `parseRules`, отсутствие ключа — ошибка.
- `scenarios/*.yaml` — заготовки историй, схема в `src/core/world/scenario.ts`.

## Жёсткие правила

- Импорт только вниз: clients → flows → agents → core. Проверяет `npm run lint:deps`.
- Агенты не импортируют и не вызывают друг друга; общий код — `src/agents/_shared`.
- Время и рандом берутся из портов, не из `Date.now()` и `Math.random()`.
- LLM решает смысл, код решает количество: числа считает только core.
- Не запускай настоящие модели, пока Ник явно не попросил.
- Ключи только в секретах окружения, никогда в логах и коммитах.

## Команды

- `npm run check` — typecheck + lint:deps + тесты. Гоняй перед каждым коммитом.
- `npm test`, `npm run test:watch`.
- `npm run dev` / `npm run bot` — ходят в настоящие модели: только по просьбе Ника.
- `npm run bench -- run <этап> <кейс>` — прогон этапа с отчётом по каждому агенту; живой прогон — только по просьбе Ника,
  `--replay <прогон>` без правок промптов — бесплатно. Разбирая прогон, читай `report.md`, потом `agents/<агент>.md`.
