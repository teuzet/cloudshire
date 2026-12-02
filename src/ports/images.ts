/**
 * Картинки: рисовальщик (модель изображений) и хранилище готовых картинок.
 * Картинка в игре — украшение: поток, у которого их нет, идёт дальше без картинки.
 */

export interface PaintRequest {
  /** Кто рисует: для логов и учёта. */
  purpose: string;
  model: string;
  prompt: string;
  size: '1536x1024' | '1024x1024' | '1024x1536';
  quality: 'low' | 'medium' | 'high';
}

export interface Picture {
  bytes: Uint8Array;
  /** image/webp, image/png… */
  mime: string;
}

export interface Painter {
  paint(request: PaintRequest): Promise<Picture>;
}

/** Готовые картинки по ключу вида `islands/<cityId>`. */
export interface PictureStore {
  save(key: string, picture: Picture): Promise<void>;
  load(key: string): Promise<Picture | null>;
}
