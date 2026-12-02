import { z } from 'zod';
import { BEARINGS, MAP_ZONES } from '../../core/city.js';

export const placesSchema = z.object({
  places: z.array(
    z.object({
      id: z.string().trim().min(1),
      zone: z.enum([...MAP_ZONES, 'nowhere']),
      bearing: z.enum([...BEARINGS, 'any']).default('any'),
      near: z.string().trim().nullable().default(null),
    }),
  ),
});

export type PlacesRaw = z.infer<typeof placesSchema>;
