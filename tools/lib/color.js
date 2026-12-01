/**
 * Colour maths for accessibility checks that must run in Node.
 *
 * The page returns *declared* values (`rgb()`, `rgba()`, hex); the decisions are
 * made here so they can be unit-tested without a browser. Chromium serialises
 * computed colours as `rgb()`/`rgba()` (and occasionally `color(srgb …)` for
 * wide-gamut values); anything unparseable is reported as unmeasurable rather
 * than guessed at.
 */

/** Parse a CSS colour string into `{ r, g, b, a }`, or null when unsupported. */
export function parseCssColor(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();

  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  const rgb = text.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const parts = rgb[1]
      .split(/[,\s/]+/)
      .filter(Boolean)
      .map((part) => (part.endsWith('%') ? (Number.parseFloat(part) / 100) * 255 : Number(part)));
    if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
    const alpha = parts.length > 3 ? parts[3] : 1;
    if (!Number.isFinite(alpha)) return null;
    return {
      r: parts[0],
      g: parts[1],
      b: parts[2],
      a: Math.max(0, Math.min(1, alpha)),
    };
  }

  const hex = text.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    const digits = hex[1];
    const expand = (pair) => Number.parseInt(pair.length === 1 ? pair + pair : pair, 16);
    if (digits.length === 3 || digits.length === 4) {
      return {
        r: expand(digits[0]),
        g: expand(digits[1]),
        b: expand(digits[2]),
        a: digits.length === 4 ? expand(digits[3]) / 255 : 1,
      };
    }
    if (digits.length === 6 || digits.length === 8) {
      return {
        r: expand(digits.slice(0, 2)),
        g: expand(digits.slice(2, 4)),
        b: expand(digits.slice(4, 6)),
        a: digits.length === 8 ? expand(digits.slice(6, 8)) / 255 : 1,
      };
    }
  }

  return null;
}

/** Composite `fg` over `bg`, returning an opaque colour. */
export function compositeOver(fg, bg) {
  const alpha = fg.a ?? 1;
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
    a: 1,
  };
}

function channel(value) {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance. */
export function relativeLuminance(color) {
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** WCAG contrast ratio, always >= 1. */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Flatten a stack of background colours (nearest first) into the opaque colour
 * actually painted behind an element. Falls back to white, which is what a
 * browser paints when nothing else covers the canvas.
 *
 * @param {Array<object>} layers parsed colours, nearest first
 */
export function effectiveBackground(layers, fallback = { r: 255, g: 255, b: 255, a: 1 }) {
  let base = fallback;
  for (let i = layers.length - 1; i >= 0; i -= 1) base = compositeOver(layers[i], base);
  return base;
}

/** Format a colour as `#rrggbb`, for readable evidence. */
export function toHex(color) {
  const hex = (value) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, '0');
  return `#${hex(color.r)}${hex(color.g)}${hex(color.b)}`;
}

/** Round a ratio for evidence without implying more precision than exists. */
export function roundRatio(value) {
  return Math.round(value * 100) / 100;
}
