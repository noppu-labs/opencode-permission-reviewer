// The zod pieces config-schema.ts is built from. No file in the TUI ship list
// may import this one.
import { z } from "zod";

type Bounds = readonly [min: number, max: number];

/** One schema per field of `T`: a missing or misspelled field does not
 *  compile. */
export type ShapeOf<T> = Readonly<Record<keyof T, z.ZodType>>;

export const bounded = <T extends z.ZodNumber>(
  type: T,
  [min, max]: Bounds,
): T => type.min(min).max(max);

export function knobs<K extends string>(
  type: () => z.ZodNumber,
  bounds: Readonly<Record<K, Bounds>>,
  about: Readonly<Record<K, string>>,
): Record<K, z.ZodOptional<z.ZodNumber>> {
  const out = {} as Record<K, z.ZodOptional<z.ZodNumber>>;
  for (const key of Object.keys(bounds) as K[])
    out[key] = bounded(type(), bounds[key]).optional().describe(about[key]);
  return out;
}

export const oneOf = <const T extends readonly string[]>(
  options: T,
): z.ZodOptional<z.ZodType> => z.enum(options).optional();
export const flag = (about: string): z.ZodOptional<z.ZodBoolean> =>
  z.boolean().optional().describe(about);
export function flags<K extends string>(
  keys: readonly K[],
  type: () => z.ZodType,
): Record<K, z.ZodType> {
  const out = {} as Record<K, z.ZodType>;
  for (const key of keys) out[key] = type().optional();
  return out;
}

export const text = (): z.ZodString => z.string().min(1);
