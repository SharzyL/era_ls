/**
 * Terminal display width of characters, for aligning caret underlines under
 * source that mixes ASCII and full-width Japanese/CJK text. Approximates
 * Unicode East Asian Width: "W" (Wide) and "F" (Fullwidth) code points
 * occupy two terminal cells, everything else one.
 */
export function charDisplayWidth(codePoint: number): number {
  if (isWide(codePoint)) return 2;
  return 1;
}

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) || // Hangul Jamo
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) || // CJK Radicals, Kangxi, CJK Symbols
    (cp >= 0x3041 && cp <= 0x33ff) || // Hiragana, Katakana, CJK punctuation, etc.
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Ext A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0xa000 && cp <= 0xa4cf) || // Yi
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul Syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility Ideographs
    (cp >= 0xfe10 && cp <= 0xfe19) || // Vertical forms
    (cp >= 0xfe30 && cp <= 0xfe6f) || // CJK Compatibility Forms, Small Forms
    (cp >= 0xff00 && cp <= 0xff60) || // Fullwidth Forms
    (cp >= 0xffe0 && cp <= 0xffe6) || // Fullwidth signs
    (cp >= 0x1f300 && cp <= 0x1faff) || // symbols & emoji
    (cp >= 0x20000 && cp <= 0x3fffd) // CJK Ext B and beyond
  );
}

/** Total display width of a string. */
export function stringDisplayWidth(str: string): number {
  let w = 0;
  for (const ch of str) w += charDisplayWidth(ch.codePointAt(0) ?? 0);
  return w;
}
