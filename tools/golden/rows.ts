// Helpers for golden files with many numbers: rows that stay on one line, and rounding.

/** A value written on one line in a golden file, whatever its depth: a row of numbers stays a row. */
export class OneLine {
  constructor(readonly value: unknown) {}
}

export const line = (value: unknown) => new OneLine(value);

/** v rounded to `places` decimal places. JSON then writes it as short as it can. */
export function round(v: number, places: number): number {
  const k = 10 ** places;
  return Math.round(v * k) / k;
}
