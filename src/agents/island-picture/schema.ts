import { z } from 'zod';

export const CONTENT_MIN = 80;
export const CONTENT_MAX = 1200;

export const islandPictureSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1)
    .describe('120–900 characters, English. Concrete visible things: terrain, roofs, work, plants, color of stone. Not style.'),
});

export type IslandPictureRaw = z.infer<typeof islandPictureSchema>;
