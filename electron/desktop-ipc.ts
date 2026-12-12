import { z } from 'zod';

export type RegisterDesktopHandler = (name: string, fn: (...args: unknown[]) => unknown) => void;

export const text = (v: unknown, max = 32760) => z.string().max(max).parse(v);
export const id = (v: unknown) =>
  z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,150}$/)
    .parse(v);
