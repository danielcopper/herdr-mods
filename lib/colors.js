// copper's colors for mods and tints of a theme's own, which every mod draws
// with beside the theme's names.

// copper's hues by its names, each as the theme name a mod draws it in on a
// theme without copper's colors (lasso's ui/tones.js says who takes orange's
// ansi11).
export const COPPER_HUES = { red: "ansi1", green: "ansi2", yellow: "ansi3", blue: "ansi4", violet: "ansi5", teal: "ansi6", orange: "ansi11" };

// A theme color: #rrggbb, or #rrggbbaa (herdr's translucent surfaces); OPAQUE
// only the first.
export const HEX = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
export const OPAQUE = /^#[0-9a-f]{6}$/i;
export const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// `hex` with `alpha`: its first six digits, so a color with alpha of its own
// takes this one instead; anything else gives `fallback` (by default `hex`
// as it is).
export const tint = (hex, alpha, fallback = hex) => (HEX.test(hex ?? "") ? `${hex.slice(0, 7)}${alpha}` : fallback);

// `top` (its first six digits) at `alpha` laid over the opaque `ground`, as
// an opaque #rrggbb: the same color whatever lies under it. `fallback` where
// `top` is no color or `ground` no opaque one.
export function layered(top, alpha, ground, fallback) {
  if (!HEX.test(top ?? "") || !OPAQUE.test(ground ?? "")) return fallback;
  const a = parseInt(alpha, 16) / 255;
  const under = channels(ground);
  return `#${channels(top).map((c, i) => Math.round(c * a + under[i] * (1 - a)).toString(16).padStart(2, "0")).join("")}`;
}

// copper's colors for mods (copper-design's herdr port carries them as
// copper-<color>-<key> since v0.4.0): of each base color, its tinted
// backgrounds, step 3 at rest and step 4 beside it, and its text color
// (copper-<color>-text), which reads at 4.5:1 or more on both and on the
// theme's background. ANSI_COPPER names the copper color of each slot of
// COPPER_HUES.
export const ANSI_COPPER = Object.fromEntries(Object.entries(COPPER_HUES).map(([color, tone]) => [tone, color]));
const COPPER_COLORS = [...Object.values(ANSI_COPPER), "neutral"];
const COPPER_KEYS = [3, 4, "text"];
export const copperKey = (color, key) => (key === undefined ? `copper-${color}` : `copper-${color}-${key}`);

// Whether the theme `t` carries every copper step and text color the mods take, each an
// opaque #rrggbb. One answer for the whole theme: a theme that misses one (a
// copper theme before v0.4.0, without text colors) draws in its own colors
// and their tints throughout.
export const copperColors = (t) => COPPER_COLORS.every((color) => COPPER_KEYS.every((key) => OPAQUE.test(t[copperKey(color, key)] ?? "")));

// Asked once per theme object: herdr's theme() gives a new one each render.
const copperThemes = new WeakMap();
export function copperOr(t, key, own) {
  if (!copperThemes.has(t)) copperThemes.set(t, copperColors(t));
  return copperThemes.get(t) ? (t[key] ?? own) : own;
}
