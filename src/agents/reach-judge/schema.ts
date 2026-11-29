import { z } from 'zod';

export const REACH_MODES = ['take', 'know', 'edge'] as const;

export const reachSchema = z.object({
  mode: z.enum(REACH_MODES),
  how: z.string().trim().min(1).max(300),
  barrier: z.string().trim().max(200).nullable().default(null),
});

export type ReachRaw = z.infer<typeof reachSchema>;
