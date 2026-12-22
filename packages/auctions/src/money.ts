// Prices are integers in copper. 100 copper = 1 silver, 100 silver = 1 gold.

export interface Coins {
  gold: number;
  silver: number;
  copper: number;
}

export function toCoins(totalCopper: number): Coins {
  if (!Number.isSafeInteger(totalCopper) || totalCopper < 0) {
    throw new RangeError(`not a copper amount: ${totalCopper}`);
  }
  return {
    gold: Math.floor(totalCopper / 10_000),
    silver: Math.floor(totalCopper / 100) % 100,
    copper: totalCopper % 100,
  };
}

/** "12g 3s 4c", dropping leading zero units: 304 → "3s 4c", 0 → "0c". */
export function formatMoney(totalCopper: number): string {
  const { gold, silver, copper } = toCoins(totalCopper);
  const parts: string[] = [];
  if (gold > 0) parts.push(`${gold.toLocaleString("en-US")}g`);
  if (gold > 0 || silver > 0) parts.push(`${silver}s`);
  parts.push(`${copper}c`);
  return parts.join(" ");
}
