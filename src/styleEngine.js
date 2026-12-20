/**
 * Extracts real perceptual style metrics (value curve, chroma budget, warm ground,
 * chromatic greys, sparks) from loaded reference paintings and generates restrained,
 * cohesive base palettes steered by Season, Light Colour, and Overcast Level.
 */

import {
  clamp,
  rgbToOklab,
  oklabToOklch,
  oklchToHex,
  oklchToOklab,
  oklabDistance,
  hexToOklch,
  valueLabel,
  chromaLabel,
} from './color.js';

/**
 * Analyse one or more ImageData buffers from style reference paintings.
 */
export function extractStyleProfile(imageDataList) {
  if (!imageDataList || imageDataList.length === 0) {
    return getDefaultLondonProfile();
  }

  const samples = [];
  const edgeSamples = [];

  for (const img of imageDataList) {
    const { data, width, height } = img;
    const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 14000)));
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const idx = (y * width + x) * 4;
        if (data[idx + 3] < 200) continue;
        const lab = rgbToOklab(data[idx], data[idx + 1], data[idx + 2]);
        const lch = oklabToOklch(lab);
        const pt = { ...lab, ...lch };
        samples.push(pt);
        if (x < width * 0.06 || x > width * 0.94 || y > height * 0.92) {
          edgeSamples.push(pt);
        }
      }
    }
  }

  if (samples.length < 50) return getDefaultLondonProfile();

  const n = samples.length;
  const Ls = samples.map((p) => p.L).sort((a, b) => a - b);
  const Cs = samples.map((p) => p.C).sort((a, b) => a - b);

  let darkCount = 0;
  let midCount = 0;
  let lightCount = 0;
  let greyCount = 0;
  let medChromaCount = 0;
  let sparkCount = 0;

  for (const p of samples) {
    if (p.L < 0.36) darkCount++;
    else if (p.L < 0.78) midCount++;
    else lightCount++;

    if (p.C < 0.036) greyCount++;
    else if (p.C < 0.11) medChromaCount++;
    else sparkCount++;
  }

  // Warm ground detection: warm, light-mid tones (especially near edges or peeking under paint)
  const warmCandidates = (edgeSamples.length > 30 ? edgeSamples : samples).filter(
    (p) => p.L >= 0.62 && p.L <= 0.88 && p.C >= 0.025 && p.C <= 0.12 && (p.H <= 80 || p.H >= 345)
  );
  const fallbackWarm = samples.filter(
    (p) => p.L >= 0.64 && p.L <= 0.88 && p.C >= 0.03 && p.C <= 0.12 && (p.H <= 75 || p.H >= 350)
  );
  const groundPool = warmCandidates.length >= 12 ? warmCandidates : fallbackWarm;
  const groundLab = averageLab(groundPool) || oklchToOklab({ L: 0.78, C: 0.055, H: 46 });
  const groundLch = oklabToOklch(groundLab);

  // Extract representative swatches by role directly from the reference paintings
  const greyPool = samples.filter((p) => p.C < 0.048 && p.L >= 0.35 && p.L <= 0.86);
  const midWarmPool = samples.filter(
    (p) => p.C >= 0.045 && p.C <= 0.13 && p.L >= 0.42 && p.L <= 0.84 && (p.H < 95 || p.H > 335)
  );
  const midCoolPool = samples.filter(
    (p) => p.C >= 0.04 && p.C <= 0.14 && p.L >= 0.36 && p.L <= 0.80 && p.H >= 150 && p.H <= 295
  );
  const sparkPool = samples.filter((p) => p.C >= 0.115 && p.L >= 0.40 && p.L <= 0.78);
  const darkPool = samples.filter((p) => p.L < 0.32);

  const pickedGreys = pickDistinctClusters(greyPool, 3);
  const pickedWarm = pickDistinctClusters(midWarmPool, 2);
  const pickedCool = pickDistinctClusters(midCoolPool, 2);
  const pickedSparks = pickDistinctClusters(sparkPool, 2);
  const pickedDark = pickDistinctClusters(darkPool, 1);

  const extractedSwatches = [
    { role: 'ground', hex: oklchToHex(groundLch.L, clamp(groundLch.C, 0.035, 0.08), groundLch.H), label: 'Warm Ground' },
    ...pickedGreys.map((p, i) => ({
      role: 'grey',
      hex: oklchToHex(p.L, p.C, p.H),
      label: `Grey ${i + 1}`,
    })),
    ...pickedWarm.map((p, i) => ({
      role: 'warm',
      hex: oklchToHex(p.L, p.C, p.H),
      label: `Warm ${i + 1}`,
    })),
    ...pickedCool.map((p, i) => ({
      role: 'cool',
      hex: oklchToHex(p.L, p.C, p.H),
      label: `Cool ${i + 1}`,
    })),
    ...pickedSparks.map((p, i) => ({
      role: 'spark',
      hex: oklchToHex(p.L, p.C, p.H),
      label: `Spark ${i + 1}`,
    })),
    ...pickedDark.map((p) => ({
      role: 'dark',
      hex: oklchToHex(p.L, p.C, p.H),
      label: 'Dark Anchor',
    })),
  ];

  return {
    valueSplit: {
      darkPct: Math.round((darkCount / n) * 100),
      midPct: Math.round((midCount / n) * 100),
      lightPct: Math.round((lightCount / n) * 100),
    },
    chromaSplit: {
      greyPct: Math.round((greyCount / n) * 100),
      midPct: Math.round((medChromaCount / n) * 100),
      sparkPct: Math.round((sparkCount / n) * 100),
    },
    shadowFloorL: Ls[Math.floor(n * 0.05)],
    medianL: Ls[Math.floor(n * 0.5)],
    highlightCeilL: Ls[Math.floor(n * 0.96)],
    typicalChromaCap: clamp(Cs[Math.floor(n * 0.90)], 0.085, 0.145),
    sparkChromaCap: clamp(Cs[Math.floor(n * 0.99)], 0.135, 0.21),
    groundOklch: {
      L: clamp(groundLch.L, 0.72, 0.85),
      C: clamp(groundLch.C, 0.04, 0.08),
      H: groundLch.H || 45,
    },
    extractedSwatches,
  };
}

function averageLab(pts) {
  if (!pts || pts.length === 0) return null;
  let L = 0, a = 0, b = 0;
  for (const p of pts) {
    L += p.L;
    a += p.a;
    b += p.b;
  }
  return { L: L / pts.length, a: a / pts.length, b: b / pts.length };
}

/**
 * Simple farthest-point + 3-iteration k-means in OKLab to pull genuinely distinct real swatches.
 */
function pickDistinctClusters(pool, k) {
  if (!pool || pool.length === 0) return [];
  const stride = Math.max(1, Math.floor(pool.length / 800));
  const sub = [];
  for (let i = 0; i < pool.length; i += stride) sub.push(pool[i]);

  const centers = [sub[Math.floor(sub.length / 2)]];
  while (centers.length < k && centers.length < sub.length) {
    let best = null;
    let bestDist = -1;
    for (const p of sub) {
      let minD = Infinity;
      for (const c of centers) {
        const d = oklabDistance(p, c);
        if (d < minD) minD = d;
      }
      if (minD > bestDist) {
        bestDist = minD;
        best = p;
      }
    }
    if (!best || bestDist < 0.03) break;
    centers.push(best);
  }

  let cur = centers.map((c) => ({ L: c.L, a: c.a, b: c.b }));
  for (let iter = 0; iter < 4; iter++) {
    const sums = cur.map(() => ({ L: 0, a: 0, b: 0, n: 0 }));
    for (const p of sub) {
      let bi = 0;
      let bd = Infinity;
      for (let i = 0; i < cur.length; i++) {
        const d = oklabDistance(p, cur[i]);
        if (d < bd) {
          bd = d;
          bi = i;
        }
      }
      sums[bi].L += p.L;
      sums[bi].a += p.a;
      sums[bi].b += p.b;
      sums[bi].n++;
    }
    cur = sums.map((s, i) =>
      s.n > 0 ? { L: s.L / s.n, a: s.a / s.n, b: s.b / s.n } : cur[i]
    );
  }

  return cur
    .map((lab) => ({ ...lab, ...oklabToOklch(lab) }))
    .sort((a, b) => b.L - a.L);
}

export function getDefaultLondonProfile() {
  return {
    valueSplit: { darkPct: 11, midPct: 79, lightPct: 10 },
    chromaSplit: { greyPct: 41, midPct: 47, sparkPct: 12 },
    shadowFloorL: 0.24,
    medianL: 0.56,
    highlightCeilL: 0.85,
    typicalChromaCap: 0.11,
    sparkChromaCap: 0.17,
    groundOklch: { L: 0.78, C: 0.058, H: 46 },
    extractedSwatches: [
      { role: 'ground', hex: '#d8b49b', label: 'Warm Ground' },
      { role: 'grey', hex: '#b9b8af', label: 'Quiet Grey' },
      { role: 'warm', hex: '#d7a189', label: 'Warm Stucco' },
      { role: 'cool', hex: '#7793b4', label: 'Cool Shadow' },
      { role: 'spark', hex: '#cf5e44', label: 'Brick Spark' },
      { role: 'dark', hex: '#28343a', label: 'Dark Anchor' },
    ],
  };
}

/**
 * Generates a cohesive, restrained base palette tailored to:
 *  - extracted style profile (shadow floor, chroma cap, warm ground)
 *  - chosen Season, Light Colour, and Overcast level
 *  - optional holistic photo value summary (e.g., warns when photo has crushed darks)
 */
export function generateBasePalette({
  styleProfile,
  photoStats,
  season = 'winter',
  lightColor = 'warm',
  overcast = 'clear',
}) {
  const sp = styleProfile || getDefaultLondonProfile();
  const cScale = clamp(sp.typicalChromaCap / 0.11, 0.78, 1.18);
  const shadowLift = clamp(sp.shadowFloorL, 0.20, 0.30);

  // Overcast modifiers: clear sun widens warm/cool split & contrast; overcast tightens it
  const overcastCfg = {
    clear: { split: 1.0, shadowL: 0.56, lightL: 0.82, skyC: 0.042, skyL: 0.78, note: 'Strong warm/cool light split; keep shadows luminous and lifted.' },
    hazy: { split: 0.78, shadowL: 0.58, lightL: 0.79, skyC: 0.028, skyL: 0.81, note: 'Veiled atmosphere; soften contrast and let quiet mid-tones dominate.' },
    overcast: { split: 0.52, shadowL: 0.55, lightL: 0.75, skyC: 0.016, skyL: 0.83, note: 'Flat diffused light — lean on warm vs. cool local colour blocks rather than harsh shadows.' },
  }[overcast] || { split: 0.8, shadowL: 0.57, lightL: 0.79, skyC: 0.03, skyL: 0.80, note: '' };

  // Light colour modifiers: shifts sunlit plane hue & complementary shadow hue
  const lightCfg = {
    cool: { lightH: 85, lightC: 0.028, shadowH: 245, shadowC: 0.045, skyH: 220, groundH: 52, desc: 'Cool daylight' },
    neutral: { lightH: 60, lightC: 0.042, shadowH: 255, shadowC: 0.056, skyH: 215, groundH: 48, desc: 'Balanced daylight' },
    warm: { lightH: 42, lightC: 0.064, shadowH: 252, shadowC: 0.072, skyH: 205, groundH: 44, desc: 'Warm low sun' },
    golden: { lightH: 72, lightC: 0.078, shadowH: 292, shadowC: 0.068, skyH: 195, groundH: 58, desc: 'Golden hour' },
  }[lightColor] || { lightH: 42, lightC: 0.064, shadowH: 252, shadowC: 0.072, skyH: 205, groundH: 44, desc: 'Warm low sun' };

  // Season modifiers: governs foliage, earth, secondary cool/warm notes, and spark hue
  const seasonCfg = {
    winter: {
      foliageH: 108, foliageC: 0.050, foliageL: 0.54, foliageLabel: 'Muted olive',
      deepFoliageH: 210, deepFoliageC: 0.045, deepFoliageL: 0.36, deepLabel: 'Slate evergreen',
      hazeH: 35, hazeC: 0.022, hazeL: 0.58, hazeLabel: 'Bare-twig taupe',
      sparkH: 34, sparkC: 0.145, sparkL: 0.58, sparkLabel: 'Terracotta spark',
      groundL: 0.78, groundC: 0.056,
      coolAccentH: 242, coolAccentC: 0.065, coolAccentL: 0.62, coolAccentLabel: 'Cornflower shadow',
    },
    spring: {
      foliageH: 122, foliageC: 0.064, foliageL: 0.70, foliageLabel: 'Soft pistachio',
      deepFoliageH: 162, deepFoliageC: 0.056, deepFoliageL: 0.42, deepLabel: 'Cool blue-green',
      hazeH: 325, hazeC: 0.022, hazeL: 0.63, hazeLabel: 'Dusty lilac grey',
      sparkH: 30, sparkC: 0.145, sparkL: 0.61, sparkLabel: 'Coral-vermilion',
      groundL: 0.80, groundC: 0.062,
      coolAccentH: 272, coolAccentC: 0.048, coolAccentL: 0.63, coolAccentLabel: 'Soft periwinkle',
    },
    summer: {
      foliageH: 125, foliageC: 0.058, foliageL: 0.60, foliageLabel: 'Chalky sage',
      deepFoliageH: 174, deepFoliageC: 0.055, deepFoliageL: 0.37, deepLabel: 'Deep viridian-teal',
      hazeH: 265, hazeC: 0.020, hazeL: 0.62, hazeLabel: 'Warm-cool stone grey',
      sparkH: 34, sparkC: 0.138, sparkL: 0.57, sparkLabel: 'Warm brick spark',
      groundL: 0.79, groundC: 0.052,
      coolAccentH: 256, coolAccentC: 0.052, coolAccentL: 0.59, coolAccentLabel: 'Lavender-slate',
    },
    autumn: {
      foliageH: 52, foliageC: 0.088, foliageL: 0.57, foliageLabel: 'Burnt sienna & rust',
      deepFoliageH: 196, deepFoliageC: 0.050, deepFoliageL: 0.36, deepLabel: 'Damp indigo-teal',
      hazeH: 160, hazeC: 0.018, hazeL: 0.61, hazeLabel: 'Cool lichen grey',
      sparkH: 32, sparkC: 0.155, sparkL: 0.56, sparkLabel: 'Cadmium rust',
      groundL: 0.76, groundC: 0.060,
      coolAccentH: 225, coolAccentC: 0.046, coolAccentL: 0.54, coolAccentLabel: 'Damp slate blue',
    },
  }[season];

  // Blend style's actual extracted ground warmth with mood ground
  const groundH = (sp.groundOklch.H * 0.45 + lightCfg.groundH * 0.55) % 360;
  const groundL = clamp((sp.groundOklch.L + seasonCfg.groundL) * 0.5, 0.72, 0.84);
  const groundC = clamp(seasonCfg.groundC * cScale, 0.038, 0.078);

  const mk = (id, name, role, L, C, H, hint) => {
    const clampedC = role === 'spark'
      ? clamp(C, 0.09, sp.sparkChromaCap)
      : role === 'grey'
      ? clamp(C, 0.008, 0.036)
      : clamp(C, 0.015, sp.typicalChromaCap);
    const hex = oklchToHex(clamp(L, 0.16, 0.94), clampedC, (H + 360) % 360);
    return {
      id,
      name,
      role,
      hex,
      oklch: hexToOklch(hex),
      hint,
    };
  };

  // 1. Warm Ground (3 unifying undertone values)
  const ground = [
    mk('ground-deep', 'Terracotta Buff', 'ground', clamp(groundL - 0.08, 0.62, 0.76), groundC * 1.15, groundH - 5, 'Richer warm earth undertone'),
    mk('ground-main', 'Warm Ground', 'ground', groundL, groundC, groundH, 'Canvas undertone — unifies cool shadows'),
    mk('ground-soft', 'Pale Buff', 'ground', clamp(groundL + 0.08, 0.79, 0.91), groundC * 0.62, groundH + 8, 'Airy highlight / distant bounce light'),
  ];

  // 2. Quiet Chromatic Greys (6 workhorse neutrals across values & warm/cool lean)
  const skyH = overcast === 'overcast' ? (lightColor === 'warm' || lightColor === 'golden' ? 75 : 130) : lightCfg.skyH;
  const greys = [
    mk('grey-pale-warm', 'Pale Warm Mist', 'grey', 0.85, 0.015, 70, 'Soft warm-white haze / sunlit overcast'),
    mk('grey-sky', overcast === 'overcast' ? 'Pale Overcast Air' : 'Soft Sky Grey', 'grey', overcastCfg.skyL, overcastCfg.skyC * 0.8, skyH, 'Softens harsh digital sky'),
    mk('grey-cool', 'Cool Stone / Pavement', 'grey', 0.67, 0.018, 245, 'Quiet cool neutral that lets warm notes sing'),
    mk('grey-warm', seasonCfg.hazeLabel, 'grey', seasonCfg.hazeL, seasonCfg.hazeC, seasonCfg.hazeH, 'Calm warm-neutral for twigs, stonework, or distant masses'),
    mk('grey-mid', 'Muted Shadow Grey', 'grey', 0.49, 0.024, lightCfg.shadowH - 12, 'Mid-dark neutral for recessed planes'),
    mk('grey-deep', 'Deep Slate Grey', 'grey', 0.37, 0.022, 232, 'Quiet dark-mid neutral for wet stone or shaded foliage'),
  ];

  // 3. Light & Shadow Chord (6 main warm/cool & foliage mid-tones)
  const litL = overcastCfg.lightL;
  const litC = lightCfg.lightC * (0.55 + 0.45 * overcastCfg.split) * cScale;
  const shdL = overcastCfg.shadowL;
  const shdC = lightCfg.shadowC * (0.55 + 0.45 * overcastCfg.split) * cScale;
  const chord = [
    mk('chord-lit', `${lightCfg.desc} Plane`, 'chord', litL, litC, lightCfg.lightH, 'Primary sunlit wall, path, or warm plane'),
    mk('chord-warm-mid', 'Warm Ochre / Stone', 'chord', clamp(litL - 0.12, 0.58, 0.74), litC * 0.92, lightCfg.lightH + 14, 'Secondary sunlit masonry or warm earth'),
    mk('chord-shadow', overcast === 'overcast' ? 'Cool Shadow Plane' : seasonCfg.coolAccentLabel, 'chord', shdL, shdC, lightCfg.shadowH, 'Lifted shadow colour — replaces dead black'),
    mk('chord-shadow-deep', 'Deep Mauve-Slate', 'chord', clamp(shdL - 0.13, 0.38, 0.50), shdC * 0.88, (lightCfg.shadowH + 22) % 360, 'Deeper shadow plane or shaded roof'),
    mk('chord-foliage', seasonCfg.foliageLabel, 'chord', seasonCfg.foliageL, seasonCfg.foliageC * cScale, seasonCfg.foliageH, 'Main foliage / grass mass (desaturated, never neon)'),
    mk('chord-deep', seasonCfg.deepLabel, 'chord', seasonCfg.deepFoliageL, seasonCfg.deepFoliageC * cScale, seasonCfg.deepFoliageH, 'Deep shaded foliage, evergreens, or damp ground'),
  ];

  // 4. Graphic Darks & High-Chroma Sparks (3 punctuation notes)
  const darksSparks = [
    mk('dark-graphic', 'Graphic Dark Anchor', 'dark', clamp(shadowLift, 0.20, 0.27), 0.026, 235, 'Save for crisp lines: doorways, railings, dark twigs'),
    mk('spark-main', seasonCfg.sparkLabel, 'spark', seasonCfg.sparkL, seasonCfg.sparkC * cScale, seasonCfg.sparkH, 'Use sparingly (3–5% of canvas) to lead the eye'),
    mk('spark-warm', 'Muted Brick / Ochre', 'spark', 0.56, 0.092 * cScale, seasonCfg.sparkH + 10, 'Supporting warm accent for roofs or brickwork'),
  ];

  // Concise visual-first guidance notes
  const tips = [overcastCfg.note];
  if (photoStats && photoStats.darkPct >= 30) {
    tips.push(
      `Your photo has ${photoStats.darkPct}% crushed darks (vs. ~${sp.valueSplit.darkPct}% in the reference style) — try lifting shadow forms into the mid-tone cool swatches.`
    );
  }
  tips.push(
    `Aim for ~${sp.chromaSplit.greyPct}% quiet chromatic greys so the warm/cool chord and tiny sparks read as luminous rather than candy-bright.`
  );

  return {
    source: 'local',
    groups: [
      { id: 'ground', title: 'Warm Ground', subtitle: 'Unifying undertone', swatches: ground },
      { id: 'greys', title: 'Quiet Chromatic Greys', subtitle: '~40% of the canvas', swatches: greys },
      { id: 'chord', title: 'Light & Shadow Chord', subtitle: 'Main temperature split', swatches: chord },
      { id: 'accents', title: 'Darks & Sparks', subtitle: 'Save for last (5–10%)', swatches: darksSparks },
    ],
    tips,
    allSwatches: [...ground, ...greys, ...chord, ...darksSparks],
  };
}

/**
 * Gently clamps an external (e.g. Gemini) hex colour so it stays within the
 * style's restrained chroma & lifted-dark guardrails unless it is a spark or dark anchor.
 */
export function applyStyleGuardrail(hex, role, styleProfile) {
  const sp = styleProfile || getDefaultLondonProfile();
  const lch = hexToOklch(hex);
  let L = lch.L;
  let C = lch.C;
  if (role === 'grey') {
    C = Math.min(C, 0.042);
  } else if (role === 'chord' || role === 'ground') {
    C = Math.min(C, sp.typicalChromaCap * 1.12);
    L = clamp(L, 0.34, 0.88);
  } else if (role === 'spark') {
    C = Math.min(C, sp.sparkChromaCap * 1.1);
  } else if (role === 'dark') {
    L = clamp(L, 0.16, 0.34);
    C = Math.min(C, 0.055);
  }
  return oklchToHex(L, C, lch.H);
}

export function describeFormValueComparison(photoL, paintedL) {
  const diff = paintedL - photoL;
  const pLabel = valueLabel(photoL);
  const cLabel = valueLabel(paintedL);
  if (Math.abs(diff) < 0.06) {
    return `Matches reference value (${pLabel.toLowerCase()})`;
  }
  if (diff > 0) {
    return photoL < 0.26
      ? `Lifted crushed shadow (${pLabel.toLowerCase()} → ${cLabel.toLowerCase()})`
      : `Lighter than photo (${pLabel.toLowerCase()} → ${cLabel.toLowerCase()})`;
  }
  return `Darker than photo (${pLabel.toLowerCase()} → ${cLabel.toLowerCase()})`;
}

export { valueLabel, chromaLabel };
