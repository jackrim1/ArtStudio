/**
 * Perceptual OKLab / OKLCH colour utilities for painterly colour & value work.
 * Uses Björn Ottosson's OKLab transform with hue-preserving sRGB gamut mapping.
 */

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(v) {
  const c = clamp(v, 0, 1);
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(clamp(s * 255, 0, 255));
}

export function rgbToOklab(r, g, b) {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  return {
    L: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  };
}

function oklabToLinearRgb(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return {
    lr: +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    lg: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    lb: -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  };
}

function inGamut({ lr, lg, lb }) {
  const eps = 1e-4;
  return lr >= -eps && lr <= 1 + eps && lg >= -eps && lg <= 1 + eps && lb >= -eps && lb <= 1 + eps;
}

/**
 * Hue- and lightness-preserving OKLab -> sRGB conversion via binary-search chroma reduction.
 */
export function oklabToRgb(L, a, b) {
  const Lc = clamp(L, 0, 1);
  let lin = oklabToLinearRgb(Lc, a, b);
  if (!inGamut(lin)) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) * 0.5;
      if (inGamut(oklabToLinearRgb(Lc, a * mid, b * mid))) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    lin = oklabToLinearRgb(Lc, a * lo, b * lo);
  }
  return {
    r: linearToSrgb(lin.lr),
    g: linearToSrgb(lin.lg),
    b: linearToSrgb(lin.lb),
  };
}

export function oklabToOklch({ L, a, b }) {
  const C = Math.hypot(a, b);
  let H = (Math.atan2(b, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { L, C, H };
}

export function oklchToOklab({ L, C, H }) {
  const rad = (H * Math.PI) / 180;
  return {
    L: clamp(L, 0, 1),
    a: Math.max(0, C) * Math.cos(rad),
    b: Math.max(0, C) * Math.sin(rad),
  };
}

export function rgbToOklch(r, g, b) {
  return oklabToOklch(rgbToOklab(r, g, b));
}

export function oklchToRgb(L, C, H) {
  const lab = oklchToOklab({ L, C, H });
  return oklabToRgb(lab.L, lab.a, lab.b);
}

export function rgbToHex(r, g, b) {
  return (
    '#' +
    [r, g, b]
      .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0'))
      .join('')
  );
}

export function hexToRgb(hex) {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 128, g: 128, b: 128 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function hexToOklch(hex) {
  const { r, g, b } = hexToRgb(hex);
  return rgbToOklch(r, g, b);
}

export function oklchToHex(L, C, H) {
  const { r, g, b } = oklchToRgb(L, C, H);
  return rgbToHex(r, g, b);
}

export function hexToGrayscaleHex(hex) {
  const { L } = hexToOklch(hex);
  return oklchToHex(L, 0, 0);
}

/**
 * Shift a colour along a painterly Warm (orange-ochre ~55°) <-> Cool (cerulean-cobalt ~235°)
 * axis in OKLab while preserving perceptual lightness L.
 * Works smoothly even on neutral greys (turns grey into warm buff or cool slate).
 */
export function nudgeOklch(base, { dL = 0, dC = 0, temp = 0, dH = 0 } = {}) {
  const L = clamp(base.L + dL, 0.06, 0.97);
  const C = clamp(base.C + dC, 0, 0.24);
  const H = (base.H + dH + 360) % 360;
  const lab = oklchToOklab({ L, C, H });

  if (temp !== 0) {
    const warmAngle = (55 * Math.PI) / 180;
    const shift = temp * 0.085; // calibrated for smooth painterly control
    lab.a += Math.cos(warmAngle) * shift;
    lab.b += Math.sin(warmAngle) * shift;
  }

  const outLch = oklabToOklch(lab);
  const rgb = oklabToRgb(lab.L, lab.a, lab.b);
  return {
    hex: rgbToHex(rgb.r, rgb.g, rgb.b),
    rgb,
    oklch: outLch,
  };
}

/**
 * Map perceptual lightness L (0..1) to an intuitive 1–9 artist value scale
 * and concise painter's value label.
 */
export function valueStep(L) {
  return clamp(Math.round((L * 8 + 1) * 10) / 10, 1.0, 9.0);
}

export function valueLabel(L) {
  if (L < 0.22) return 'Crushed dark';
  if (L < 0.34) return 'Deep dark';
  if (L < 0.46) return 'Dark mid-tone';
  if (L < 0.62) return 'Mid-tone';
  if (L < 0.76) return 'Light mid-tone';
  if (L < 0.87) return 'Light';
  return 'High light';
}

export function chromaLabel(C) {
  if (C < 0.025) return 'Near-neutral grey';
  if (C < 0.052) return 'Chromatic grey';
  if (C < 0.105) return 'Restrained colour';
  if (C < 0.155) return 'Rich accent';
  return 'High-chroma spark';
}

export function oklabDistance(a, b) {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

export function contrastTextColor(hex) {
  const { L } = hexToOklch(hex);
  return L > 0.64 ? '#1b1c1f' : '#f4f4f6';
}
