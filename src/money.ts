// All amounts are integers in minor units (kuruş / cents), never floats.

export function assertMinor(amount: number, name = "amount"): void {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(`${name} must be an integer number of minor units, got ${amount}`);
  }
}

/**
 * Split `total` into `parts` integers that add up to `total`.
 * The remainder goes to the first parts, one unit each.
 *   split(10000, 4) -> [2500, 2500, 2500, 2500]
 *   split(10001, 4) -> [2501, 2500, 2500, 2500]
 */
export function split(total: number, parts: number): number[] {
  assertMinor(total, "total");
  if (total <= 0) throw new RangeError("total must be positive");
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError("parts must be a positive integer");
  const base = Math.floor(total / parts);
  const remainder = total - base * parts;
  return Array.from({ length: parts }, (_, i) => base + (i < remainder ? 1 : 0));
}

// percentage in basis points (1% = 100), rounded half up
export function percent(amount: number, basisPoints: number): number {
  assertMinor(amount);
  return Math.floor((amount * basisPoints + 5000) / 10000);
}

export function format(amount: number, currency: string): string {
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")} ${currency}`;
}
