/** A usable booking name, or undefined. Letters required; trimmed to 40 characters. */
export function cleanName(raw?: string): string | undefined {
  if (!raw) return undefined;
  const n = Array.from(raw.replace(/\s+/g, ' ').trim()).slice(0, 40).join('');
  if (n.length < 2 || !/\p{L}/u.test(n) || /https?:|www\.|[<>{}]/i.test(n)) return undefined;
  return n;
}
