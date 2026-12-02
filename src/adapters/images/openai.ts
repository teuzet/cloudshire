/**
 * Рисовальщик OpenAI (Images API). Отдаёт jpeg: в несколько раз легче png, и его без оговорок принимают Telegram и браузеры.
 * Один запрос — одна картинка, без ретраев.
 */

import OpenAI from 'openai';
import type { PaintRequest, Painter, Picture } from '../../ports/images.js';

export class OpenAiPainter implements Painter {
  private readonly client: OpenAI;

  constructor(opts: { apiKey: string }) {
    this.client = new OpenAI({ apiKey: opts.apiKey });
  }

  async paint(req: PaintRequest): Promise<Picture> {
    const res = await this.client.images.generate({
      model: req.model,
      prompt: req.prompt,
      size: req.size,
      quality: req.quality,
      output_format: 'jpeg',
      output_compression: 85,
      n: 1,
    });
    const b64 = res.data?.[0]?.b64_json;
    if (!b64) throw new Error('рисовальщик вернул пустой ответ');
    return { bytes: Buffer.from(b64, 'base64'), mime: 'image/jpeg' };
  }
}
