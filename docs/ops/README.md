# Эксплуатация: хостинг, журнал, админка

Бот — один процесс (`npm run bot`): long polling Telegram, таймер дней и, если задан `OPS_TOKEN`,
HTTP на `PORT` с журналом `/ops` и админкой `/admin`. Один токен бота слушает только один процесс:
локальный бот и бот на хостинге должны быть разными ботами у @BotFather.

## Окружение

| переменная | зачем |
|---|---|
| `TELEGRAM_BOT_TOKEN` | токен бота |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | модели (см. config/agents.yaml) |
| `MONGODB_URI`, `MONGODB_DB` | живая база (Atlas); без неё — файлы в `DATA_DIR` |
| `ADMIN_IDS` | telegram id админов через запятую: команды и тревоги об ошибках. С админом игра закрыта по умолчанию |
| `TELEGRAM_ALLOW_IDS` | кому можно играть всегда; остальных админ пускает `/allow <id>` |
| `OPS_TOKEN` | длинный случайный токен: включает `/ops` и `/admin` |
| `PORT` | порт HTTP (хостинг задаёт сам) |

## Журнал

Пишется в ту же базу (Mongo: `ops_calls`, `ops_messages`, `ops_events`, `ops_settings`; без Mongo — `DATA_DIR/ops/*.jsonl`):

- вызовы моделей и картин: агент, игрок и город, токены, цена по `config/prices.yaml`, время, ошибка, полное тело (в Mongo сжато, живёт 30 дней);
- переписка: слово игрока (с именем в Telegram), ответы, вести, служебное;
- события: ошибки и предупреждения потоков (`*_failed` — ошибки), генезис, сброс, допуск, пауза, стук незнакомца.

Ошибка игры приходит админам в Telegram (не чаще раза в 10 минут, с числом пропущенных).

## Как читать журнал

- **HTTP** (основной путь для Claude): `curl -H "Authorization: Bearer $OPS_TOKEN" https://<хост>/ops/summary`.
  Список адресов — `/ops`. Чтобы облачная сессия Claude достучалась, хост бота добавляют в Allowed domains облачной среды,
  а `OPS_TOKEN` — в её секреты.
- **CLI** (запасной путь, на компьютере с `.env`): `npm run ops -- summary 24`, `messages <id>`, `calls <id>`, `call <callId>`, `events`.
- **Админка**: `https://<хост>/admin`, браузер спросит пароль — это `OPS_TOKEN` (имя любое).
- **Команды бота для админа**: `/stats [часы]`, `/pause`, `/resume`, `/allow <id>`, `/deny <id>`, `/admin`.

## Деплой (Railway + Atlas)

1. Atlas: кластер M0, пользователь базы, Network Access `0.0.0.0/0` (у Railway нет постоянного IP), строка подключения → `MONGODB_URI`.
2. Railway: новый проект из репозитория, ветка `main`, старт по `Procfile` (`web: npm run bot`), переменные из таблицы выше.
   Settings → Networking → Generate Domain: это адрес `/admin` и `/ops` (и мини-аппки).
3. Один экземпляр (replicas 1): два процесса с одним токеном мешают друг другу.
