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

/**
 * Copper from what a player types: "5g", "1g 50s", "80s", "12c", "2.5g", "5 gold". A bare
 * number is gold. Null when it is not an amount.
 */
export function parseMoney(text: string): number | null {
  const value = text.toLowerCase().replace(/[\s,]+/g, "").replace(/(g)old|(s)ilver|(c)opper/g, "$1$2$3");
  const match = /^(?:(\d{1,7}(?:\.\d{1,4})?)g?)?$/.exec(value) ?? /^(?:(\d{1,7}(?:\.\d{1,4})?)g)?(?:(\d{1,9})s)?(?:(\d{1,9})c)?$/.exec(value);
  if (!value || !match) return null;
  const copper = Math.round(Number(match[1] ?? 0) * 10_000) + Number(match[2] ?? 0) * 100 + Number(match[3] ?? 0);
  return copper <= 99_999_999_999 ? copper : null;
}

/** The shortest text parseMoney reads back as the same amount: 15000 → "1g50s". */
export function moneyInput(totalCopper: number): string {
  const { gold, silver, copper } = toCoins(totalCopper);
  return [gold ? `${gold}g` : "", silver ? `${silver}s` : "", copper ? `${copper}c` : ""].join("") || "0g";
}
