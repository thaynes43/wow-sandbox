// Names an upload may give an item or a suffix (ADR-008). Anyone who can sign
// in can upload, so a name is checked before it can appear on the site: short,
// one line, letters and the punctuation item names use, no markup and nothing
// that reads as a link.

export const MAX_NAME = 80;

const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} '’":,.()!?&-]*$/u;
const LINKISH = /(?:www\.|https?:|\.(?:com|net|org|gg|io|ru|cn)\b)/i;

/** The name as it may be stored, or null. */
export function cleanName(raw: string): string | null {
  const name = raw.normalize("NFC");
  if (name.length < 2 || name.length > MAX_NAME) return null;
  if (name !== name.trim() || /\s{2,}/.test(name)) return null;
  if (!NAME.test(name) || LINKISH.test(name)) return null;
  // At least two letters: "12", "((" and the like are not names.
  if ((name.match(/\p{L}/gu)?.length ?? 0) < 2) return null;
  return name;
}

/** "Bard's Boots of Strength" with a bonus id is "Bard's Boots" plus "of Strength". */
export function splitSuffix(name: string): { base: string; suffix: string } | null {
  const at = name.lastIndexOf(" of ");
  if (at < 2) return null;
  const suffix = name.slice(at + 1);
  if (suffix.length < 5 || suffix.length > 40) return null;
  return { base: name.slice(0, at), suffix };
}
