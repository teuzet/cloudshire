/**
 * Дорисовать картину острова городу, поднятому до картин. Ходит в настоящие модели
 * (бриф картины и рисовальщик, ≈5¢ на medium): только по просьбе Ника.
 *
 *   npm run paint -- <cityId> ["что покровитель хотел увидеть"]
 *
 * Хранилище то же, что у бота и dev-клиента: MONGODB_URI или DATA_DIR (по умолчанию data/).
 */

import { MemoryNotifier } from '../../adapters/notifier/memory.js';
import { repaintIsland } from '../../flows/pictures.js';
import { buildApp, loadDotEnv } from '../app.js';

async function main(): Promise<void> {
  loadDotEnv();
  const [cityId, pitch = ''] = process.argv.slice(2);
  if (!cityId) throw new Error('укажи id города');
  const app = await buildApp(process.env, new MemoryNotifier());
  try {
    if (!app.deps.pictures) throw new Error('рисовать нечем: нужен OPENAI_API_KEY и раздел pictures в config/agents.yaml');
    const city = await repaintIsland(app.deps, cityId, pitch);
    console.log(city?.picture ? `картина: ${city.picture}` : 'картина не вышла, см. лог');
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(String(err));
  process.exit(1);
});
