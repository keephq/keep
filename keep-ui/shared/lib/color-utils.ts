export interface LabelColor {
  background: string;
  text: string;
  border: string | null;
}

/**
 * Normalizes a hex color to the "#rrggbb" form, expanding "#rgb".
 * Returns null for anything that is not a 3 or 6 digit hex string.
 */
export function normalizeHex(value: string): string | null {
  const trimmed = value.trim();
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) {
    return null;
  }
  if (trimmed.length === 4) {
    const [hash, r, g, b] = trimmed.toLowerCase();
    return `${hash}${r}${r}${g}${g}${b}${b}`;
  }
  return trimmed.toLowerCase();
}

/**
 * FNV-1a 32-bit hash over the UTF-16 code units, reduced modulo 360.
 */
export function hashHue(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 360;
}

/**
 * Converts a normalized "#rrggbb" color to HSL with h 0..360 and s, l 0..100.
 */
export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) {
      h = (g - b) / d + (g < b ? 6 : 0);
    } else if (max === g) {
      h = (b - r) / d + 2;
    } else {
      h = (r - g) / d + 4;
    }
    h *= 60;
  }

  return {
    h: Math.round(h) % 360,
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

/**
 * Converts HSL (h 0..360, s and l 0..100) to integer rgb channels.
 */
export function hslToRgb(
  h: number,
  s: number,
  l: number
): { r: number; g: number; b: number } {
  const hue = (((h % 360) + 360) % 360) / 360;
  const saturation = s / 100;
  const lightness = l / 100;

  if (saturation === 0) {
    const channel = Math.round(lightness * 255);
    return { r: channel, g: channel, b: channel };
  }

  const hueToRgb = (p: number, q: number, t: number): number => {
    let shifted = t;
    if (shifted < 0) shifted += 1;
    if (shifted > 1) shifted -= 1;
    if (shifted < 1 / 6) return p + (q - p) * 6 * shifted;
    if (shifted < 1 / 2) return q;
    if (shifted < 2 / 3) return p + (q - p) * (2 / 3 - shifted) * 6;
    return p;
  };

  const q =
    lightness < 0.5
      ? lightness * (1 + saturation)
      : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;

  return {
    r: Math.round(hueToRgb(p, q, hue + 1 / 3) * 255),
    g: Math.round(hueToRgb(p, q, hue) * 255),
    b: Math.round(hueToRgb(p, q, hue - 1 / 3) * 255),
  };
}

/**
 * WCAG relative luminance of a normalized "#rrggbb" color: each sRGB
 * channel is linearized with 0.03928 per WCAG 2.0, identical to the 2.1
 * constant 0.04045 for 8-bit channels, then combined with the perceived
 * weights.
 */
function relativeLuminance(hex: string): number {
  const linearize = (channel: number): number => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const r = linearize(parseInt(hex.slice(1, 3), 16));
  const g = linearize(parseInt(hex.slice(3, 5), 16));
  const b = linearize(parseInt(hex.slice(5, 7), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG 2.x contrast ratio (1 to 21) between two normalized "#rrggbb"
 * colors, independent of which one is lighter.
 */
export function getContrastRatio(
  foreground: string,
  background: string
): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Picks the readable text color for a background: the first candidate
 * reaching a 4.5:1 WCAG contrast ratio (AA for normal text). White
 * qualifies up to a background luminance of 0.183 and black from 0.175,
 * so one of the candidates always qualifies.
 */
export function getContrastText(
  hex: string
): "#ffffff" | "#1f2937" | "#000000" {
  const candidates = ["#ffffff", "#1f2937", "#000000"] as const;
  for (const candidate of candidates) {
    if (getContrastRatio(candidate, hex) >= 4.5) {
      return candidate;
    }
  }
  return "#000000";
}
