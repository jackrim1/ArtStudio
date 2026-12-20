/**
 * Live local "over-the-shoulder" oil-painting studio guide & critique engine.
 *
 * Compares the user's current study against BOTH:
 *  1. The original reference photo (underlying values, crushed darks, touching edges)
 *  2. The extracted target painting style (mid-tone compression, quiet chromatic greys,
 *     temperature contrast, anchor/spark balance)
 *
 * Produces:
 *  - One calm, stage-aware "next step" cue pointing directly to live canvas shapes
 *    (never hardcoded form numbers) + matching Base Palette row or slider.
 *  - 5 live painter critique checks with inline visual swatch comparisons and
 *    canvas highlight targets.
 */

import {
  clamp,
  hexToOklch,
  oklchToOklab,
  oklchToHex,
  oklabDistance,
  nudgeOklch,
  valueStep,
} from './color.js';
import { SEM } from './semantics.js';

const WARM_RAD = (55 * Math.PI) / 180;
const COS_W = Math.cos(WARM_RAD);
const SIN_W = Math.sin(WARM_RAD);

function warmthOfHex(hex) {
  const lab = oklchToOklab(hexToOklch(hex));
  return lab.a * COS_W + lab.b * SIN_W;
}

function isSkyForm(f) {
  return f.semClass === SEM.SKY || f.autoName.toLowerCase().includes('sky');
}

function isLitArchOrWarmPlane(f) {
  if (isSkyForm(f)) return false;
  if (f.semClass === SEM.ARCH && f.photoL >= 0.48) return true;
  return f.photoL >= 0.62 && f.areaPct >= 1.0;
}

function isShadowForm(f) {
  return f.isCrushedDark || f.photoL < 0.36;
}

/**
 * Evaluates the current study and returns:
 *  {
 *    filledAreaPct,
 *    goodCount,
 *    nudgeCount,
 *    nextCue: { stage, badge, text, formKeys, paletteGroup, sliderHint, actionLabel, swatches },
 *    checks: [ { id, title, status, summary, formKeys, sliderHint, swatches } ]
 *  }
 */
export function analyzeStudy({
  formsData,
  formFills,
  groundHex,
  styleProfile,
  mood,
  showOutlines,
  squintBW,
}) {
  if (!formsData || !formsData.forms.length) {
    return {
      filledAreaPct: 0,
      goodCount: 0,
      nudgeCount: 0,
      nextCue: null,
      checks: [],
    };
  }

  const forms = formsData.forms;
  const totalPixels = forms.reduce((acc, f) => acc + f.count, 0) || 1;
  const sp = styleProfile || {
    valueSplit: { darkPct: 8, midPct: 80, lightPct: 12 },
    chromaSplit: { greyPct: 50, midPct: 45, sparkPct: 5 },
    typicalChromaCap: 0.11,
  };

  // Annotate each form with its painted state & OKLCH metrics
  const items = forms.map((f) => {
    const fill = formFills.get(f.key);
    const hex = fill ? fill.hex : groundHex;
    const oklch = hexToOklch(hex);
    const lab = oklchToOklab(oklch);
    const warmth = lab.a * COS_W + lab.b * SIN_W;
    return {
      form: f,
      filled: Boolean(fill),
      hex,
      oklch,
      lab,
      warmth,
    };
  });

  const itemByIndex = items;
  const filledItems = items.filter((it) => it.filled);
  const filledPixels = filledItems.reduce((acc, it) => acc + it.form.count, 0);
  const filledAreaPct = Math.round((filledPixels / totalPixels) * 100);

  // Compute live study value & chroma distributions across coloured forms
  let studyDarkPx = 0;
  let studyGreyPx = 0;
  let studyHighChromaPx = 0;
  for (const it of filledItems) {
    if (it.oklch.L < 0.36) studyDarkPx += it.form.count;
    if (it.oklch.C < 0.044) studyGreyPx += it.form.count;
    if (it.oklch.C > 0.105) studyHighChromaPx += it.form.count;
  }
  const studyDarkPct = filledPixels > 0 ? Math.round((studyDarkPx / filledPixels) * 100) : 0;
  const studyGreyPct = filledPixels > 0 ? Math.round((studyGreyPx / filledPixels) * 100) : 0;
  const studyLoudPct = filledPixels > 0 ? Math.round((studyHighChromaPx / filledPixels) * 100) : 0;

  // ==================== 5 LIVE PAINTER CRITIQUE CHECKS ====================
  const checks = [];

  // --- CHECK 1: Shadow Lift & Value Compression ---
  const filledCrushed = filledItems.filter((it) => it.form.isCrushedDark);
  const stillCrushed = filledCrushed
    .filter((it) => it.oklch.L < 0.31 && it.form.areaPct >= 1.0)
    .sort((a, b) => b.form.count - a.form.count);
  const darkExcess = filledAreaPct >= 30 && studyDarkPct > sp.valueSplit.darkPct + 13;

  if (filledCrushed.length === 0 && filledAreaPct < 30) {
    checks.push({
      id: 'shadow-lift',
      title: 'Shadow Lift',
      status: 'waiting',
      summary: `Colour a dark shadow area to check if it's lifted out of black (style target: ~${sp.valueSplit.darkPct}% dark).`,
      formKeys: [],
    });
  } else if (stillCrushed.length > 0 || darkExcess) {
    const worst =
      stillCrushed[0] ||
      filledItems
        .filter((it) => it.oklch.L < 0.36)
        .sort((a, b) => b.form.count - a.form.count)[0];
    const liftedHex = oklchToHex(
      clamp(worst.oklch.L + 0.18, 0.38, 0.56),
      Math.max(worst.oklch.C, 0.032),
      worst.oklch.H || 245
    );
    checks.push({
      id: 'shadow-lift',
      title: 'Shadow Lift',
      status: 'nudge',
      summary:
        stillCrushed.length > 0
          ? `${worst.form.autoName} is still very dark (Val ${valueStep(worst.oklch.L).toFixed(1)}). Try lifting its Value slider up 1–2 steps so the shadow breathes.`
          : `Your study is ${studyDarkPct}% dark (reference style is ~${sp.valueSplit.darkPct}%). Try lifting ${worst.form.autoName} into a lighter mid-dark.`,
      formKeys: [worst.form.key],
      sliderHint: 'L',
      swatches: [
        { hex: worst.hex, label: 'Now' },
        { hex: liftedHex, label: 'Lifted' },
      ],
    });
  } else {
    checks.push({
      id: 'shadow-lift',
      title: 'Shadow Lift',
      status: 'good',
      summary: `Shadows feel airy and coloured (${studyDarkPct}% dark, close to the reference style's ~${sp.valueSplit.darkPct}%).`,
      formKeys: filledCrushed.map((it) => it.form.key),
    });
  }

  // --- CHECK 2: Quiet Chromatic Grey Balance (Anti-Candy Check) ---
  if (filledAreaPct < 35) {
    checks.push({
      id: 'quiet-greys',
      title: 'Quiet Grey Balance',
      status: 'waiting',
      summary: `Reference paintings are ~${sp.chromaSplit.greyPct}% quiet greys. Fill a few big shapes to check your balance.`,
      formKeys: [],
    });
  } else if (studyGreyPct < 24 || studyLoudPct > 28) {
    // Pick the biggest overly vivid supporting shape (prefer sky/grass/foliage)
    const loudCandidate = [...filledItems]
      .filter((it) => it.oklch.C > 0.055 && it.form.areaPct >= 1.5)
      .sort((a, b) => {
        const bgA = isSkyForm(a.form) || a.form.semClass === SEM.GRASS ? 2 : 1;
        const bgB = isSkyForm(b.form) || b.form.semClass === SEM.GRASS ? 2 : 1;
        return b.form.count * b.oklch.C * bgB - a.form.count * a.oklch.C * bgA;
      })[0];

    if (loudCandidate) {
      const quieterHex = oklchToHex(
        loudCandidate.oklch.L,
        clamp(loudCandidate.oklch.C * 0.42, 0.014, 0.036),
        loudCandidate.oklch.H
      );
      checks.push({
        id: 'quiet-greys',
        title: 'Quiet Grey Balance',
        status: 'nudge',
        summary: `Only ${studyGreyPct}% of your coloured area is quiet grey (style is ~${sp.chromaSplit.greyPct}%). Pull Chroma left on ${loudCandidate.form.autoName} so your focal light stands out.`,
        formKeys: [loudCandidate.form.key],
        sliderHint: 'C',
        swatches: [
          { hex: loudCandidate.hex, label: 'Now' },
          { hex: quieterHex, label: 'Quieter' },
        ],
      });
    } else {
      checks.push({
        id: 'quiet-greys',
        title: 'Quiet Grey Balance',
        status: 'good',
        summary: `Restrained saturation overall (${studyGreyPct}% quiet greys).`,
        formKeys: [],
      });
    }
  } else {
    checks.push({
      id: 'quiet-greys',
      title: 'Quiet Grey Balance',
      status: 'good',
      summary: `Calm, painterly restraint — ${studyGreyPct}% quiet chromatic greys gives your main colours room to glow.`,
      formKeys: [],
    });
  }

  // --- CHECK 3: Touching-Edge Readability (Merging / Lost Values) ---
  let coloredPairsCount = 0;
  let worstMergePair = null;
  let worstMergeScore = 0;

  for (const it of filledItems) {
    for (const nb of it.form.neighbors || []) {
      if (nb.index <= it.form.index || nb.borderPx < 10) continue;
      const other = itemByIndex[nb.index];
      if (!other || !other.filled) continue;
      coloredPairsCount++;

      const photoValDiff = Math.abs(it.form.photoL - other.form.photoL);
      const paintedValDiff = Math.abs(it.oklch.L - other.oklch.L);
      const paintedColorDist = oklabDistance(it.lab, other.lab);

      // Flag when the photo had a genuine separation, yet painted colours merged too close
      if (photoValDiff >= 0.13 && paintedValDiff < 0.065 && paintedColorDist < 0.095) {
        const severity = nb.borderPx * (photoValDiff - paintedValDiff);
        if (severity > worstMergeScore) {
          worstMergeScore = severity;
          worstMergePair = [it, other];
        }
      }
    }
  }

  if (coloredPairsCount < 2) {
    checks.push({
      id: 'edge-separation',
      title: 'Edge Separation',
      status: 'waiting',
      summary: 'Colour neighbouring shapes to check if important boundaries still separate cleanly.',
      formKeys: [],
    });
  } else if (worstMergePair) {
    const [a, b] = worstMergePair;
    checks.push({
      id: 'edge-separation',
      title: 'Edge Separation',
      status: 'nudge',
      summary: `${a.form.autoName} and ${b.form.autoName} touch and are nearly the same brightness now (Val ${valueStep(a.oklch.L).toFixed(1)} vs ${valueStep(b.oklch.L).toFixed(1)}). Nudge one lighter or darker so the silhouette reads.`,
      formKeys: [a.form.key, b.form.key],
      sliderHint: 'L',
      swatches: [
        { hex: a.hex, label: a.form.autoName.split('·')[0].trim() },
        { hex: b.hex, label: b.form.autoName.split('·')[0].trim(), sep: 'vs' },
      ],
    });
  } else {
    checks.push({
      id: 'edge-separation',
      title: 'Edge Separation',
      status: 'good',
      summary: 'Touching shapes keep clean brightness separation — edges should hold up even with Outlines off.',
      formKeys: [],
    });
  }

  // --- CHECK 4: Warm vs. Cool Light Split ---
  const litFilled = filledItems.filter((it) => isLitArchOrWarmPlane(it.form));
  const shadowFilled = filledItems.filter((it) => isShadowForm(it.form) && !isSkyForm(it.form));
  const expectsStrongSplit =
    mood.overcast !== 'overcast' && (mood.lightColor === 'warm' || mood.lightColor === 'golden');

  if (filledItems.length < 2 || (expectsStrongSplit && (litFilled.length === 0 || shadowFilled.length === 0))) {
    checks.push({
      id: 'temp-split',
      title: 'Warm / Cool Split',
      status: 'waiting',
      summary: expectsStrongSplit
        ? 'Colour both a sunlit plane and a shadow plane to check their warm-vs-cool contrast.'
        : 'Colour a few shapes to check your warm-vs-cool temperature variety.',
      formKeys: [],
    });
  } else if (expectsStrongSplit) {
    const mainLit = [...litFilled].sort((a, b) => b.form.count - a.form.count)[0];
    const mainShd = [...shadowFilled].sort((a, b) => b.form.count - a.form.count)[0];
    const split = mainLit.warmth - mainShd.warmth;
    if (split < 0.032) {
      const coolerShd = nudgeOklch(mainShd.oklch, { temp: -0.45 }).hex;
      checks.push({
        id: 'temp-split',
        title: 'Warm / Cool Split',
        status: 'nudge',
        summary: `Your lit plane (${mainLit.form.autoName}) and shadow (${mainShd.form.autoName}) are too close in temperature. Push the shadow Cooler or the lit plane Warmer to feel sunlight.`,
        formKeys: [mainShd.form.key, mainLit.form.key],
        sliderHint: 'temp',
        swatches: [
          { hex: mainShd.hex, label: 'Shadow now' },
          { hex: coolerShd, label: 'Cooler' },
        ],
      });
    } else {
      checks.push({
        id: 'temp-split',
        title: 'Warm / Cool Split',
        status: 'good',
        summary: `Clear warm sunlit light against cool shadow — that temperature split sells the ${mood.lightColor} light.`,
        formKeys: [mainLit.form.key, mainShd.form.key],
      });
    }
  } else {
    const warmths = filledItems.map((it) => it.warmth);
    const spread = Math.max(...warmths) - Math.min(...warmths);
    if (spread < 0.035) {
      const biggest = [...filledItems].sort((a, b) => b.form.count - a.form.count)[0];
      checks.push({
        id: 'temp-split',
        title: 'Warm / Cool Split',
        status: 'nudge',
        summary: 'Most shapes lean the same temperature. Try warming one architectural mass and cooling foliage or stone so local colours play off each other.',
        formKeys: [biggest.form.key],
        sliderHint: 'temp',
      });
    } else {
      checks.push({
        id: 'temp-split',
        title: 'Warm / Cool Split',
        status: 'good',
        summary: 'Nice warm-vs-cool temperature interplay across the scene.',
        formKeys: [],
      });
    }
  }

  // --- CHECK 5: Anchor & Spark Weight (late stage) ---
  if (filledAreaPct < 65) {
    checks.push({
      id: 'anchor-spark',
      title: 'Dark Anchor & Spark',
      status: 'waiting',
      summary: 'Checks once most of the canvas is blocked in that you have a crisp focal dark or warm accent.',
      formKeys: [],
    });
  } else {
    const hasDarkAnchor = filledItems.some((it) => it.oklch.L < 0.36);
    const hasWarmSpark = filledItems.some(
      (it) => it.oklch.C >= 0.075 && it.warmth > 0.03 && it.form.areaPct <= 22
    );
    if (!hasDarkAnchor) {
      const darkestPhotoForm = [...filledItems].sort((a, b) => a.form.photoL - b.form.photoL)[0];
      checks.push({
        id: 'anchor-spark',
        title: 'Dark Anchor & Spark',
        status: 'nudge',
        summary: `Everything is light mid-tone — try deepening one small form (${darkestPhotoForm.form.autoName}) toward Val 2.5–3.5 so the painting feels anchored.`,
        formKeys: [darkestPhotoForm.form.key],
        sliderHint: 'L',
      });
    } else if (!hasWarmSpark) {
      checks.push({
        id: 'anchor-spark',
        title: 'Dark Anchor & Spark',
        status: 'good',
        summary: 'Grounded value range! Optionally drop one small warm brick/terracotta accent if you want a focal spark.',
        formKeys: [],
      });
    } else {
      checks.push({
        id: 'anchor-spark',
        title: 'Dark Anchor & Spark',
        status: 'good',
        summary: 'Crisp dark weight and restrained warm focal accent without overpowering the mid-tones.',
        formKeys: [],
      });
    }
  }

  const goodCount = checks.filter((c) => c.status === 'good').length;
  const nudgeChecks = checks.filter((c) => c.status === 'nudge');
  const nudgeCount = nudgeChecks.length;

  // ==================== DYNAMIC NEXT-STEP CUE ====================
  const nextCue = pickNextCue({
    items,
    filledAreaPct,
    nudgeChecks,
    showOutlines,
    squintBW,
    mood,
  });

  return {
    filledAreaPct,
    goodCount,
    nudgeCount,
    nextCue,
    checks,
  };
}

function pickNextCue({ items, filledAreaPct, nudgeChecks, showOutlines, squintBW, mood }) {
  // Adaptive area floor so guidance scales cleanly from 6 forms up to 40+ forms (and custom splits)
  const minCueArea = clamp(18 / Math.max(items.length, 6), 0.7, 1.8);
  const uncolored = items.filter((it) => !it.filled && it.form.areaPct >= minCueArea);

  const hasColoredSky = items.some((it) => it.filled && isSkyForm(it.form));
  const hasColoredShadow = items.some((it) => it.filled && isShadowForm(it.form) && !isSkyForm(it.form));
  const hasColoredLit = items.some((it) => it.filled && isLitArchOrWarmPlane(it.form));

  // Step 1: Quiet the main Sky mass first (advances once your main sky area is placed,
  // even if 40 forms split smaller sky gaps between branches)
  const uncoloredSkies = uncolored
    .filter((it) => isSkyForm(it.form))
    .sort((a, b) => b.form.count - a.form.count);
  if (!hasColoredSky && uncoloredSkies.length > 0) {
    const sky = uncoloredSkies[0];
    const more = uncoloredSkies.length > 1 ? ` (tip: colour-first paint mode is great for multiple sky shapes)` : '';
    return {
      stage: 'block-in',
      badge: 'Step 1 · Sky',
      text: `Start by quietening your main ${sky.form.autoName} with a muted swatch from Quiet Chromatic Greys${more}.`,
      formKeys: [sky.form.key],
      paletteGroup: 'greys',
      sliderHint: null,
      actionLabel: 'Select Sky',
    };
  }

  // Step 2: Lift your biggest shadow mass out of black
  const uncoloredShadow = uncolored
    .filter((it) => isShadowForm(it.form) && !isSkyForm(it.form))
    .sort((a, b) => b.form.count - a.form.count)[0];
  if (!hasColoredShadow && uncoloredShadow) {
    return {
      stage: 'block-in',
      badge: 'Step 2 · Lift shadow',
      text: `Next, lift your biggest shadow (${uncoloredShadow.form.autoName}) out of murky dark into a cool shadow from Light & Shadow Chord.`,
      formKeys: [uncoloredShadow.form.key],
      paletteGroup: 'chord',
      sliderHint: null,
      actionLabel: 'Select Shadow',
    };
  }

  // Step 3: Place the warm lit plane right beside your shadow
  const uncoloredLit = uncolored
    .filter((it) => isLitArchOrWarmPlane(it.form))
    .sort((a, b) => b.form.count - a.form.count)[0];
  if (!hasColoredLit && uncoloredLit) {
    return {
      stage: 'block-in',
      badge: 'Step 3 · Lit plane',
      text: `Now place a ${mood.lightColor === 'cool' ? 'clean light' : 'warm sunlit'} tone on ${uncoloredLit.form.autoName} right beside your shadow.`,
      formKeys: [uncoloredLit.form.key],
      paletteGroup: 'chord',
      sliderHint: null,
      actionLabel: 'Select Lit Plane',
    };
  }

  // Step 4: Fill the next largest remaining uncoloured mass until ~75% of canvas area is covered
  const nextBig = [...uncolored].sort((a, b) => b.form.count - a.form.count)[0];
  if (nextBig && filledAreaPct < 75) {
    const isBg = nextBig.form.semClass === SEM.GRASS || nextBig.form.semClass === SEM.FOLIAGE;
    return {
      stage: 'block-in',
      badge: `Block-in · ${filledAreaPct}%`,
      text: `Next big mass: ${nextBig.form.autoName} — keep supporting shapes calm so your main light stays the star.`,
      formKeys: [nextBig.form.key],
      paletteGroup: isBg ? 'chord' : 'greys',
      sliderHint: null,
      actionLabel: 'Select Shape',
    };
  }

  // Step 5: Once mostly blocked in, surface the #1 live painter critique nudge!
  if (nudgeChecks.length > 0) {
    const top = nudgeChecks[0];
    return {
      stage: 'tune',
      badge: `Tune · ${top.title}`,
      text: top.summary,
      formKeys: top.formKeys || [],
      paletteGroup: null,
      sliderHint: top.sliderHint || null,
      actionLabel: top.formKeys?.length ? 'Focus Shape' : null,
      swatches: top.swatches || null,
    };
  }

  // Step 6: Prompt the artist's real easel test (Squint B&W + Outlines Off)
  if (showOutlines || !squintBW) {
    return {
      stage: 'squint',
      badge: 'Final check',
      text: 'All checks look harmonious! Try hiding Outlines (O) and toggling Squint B&W (G) to see if your big shapes hold up on their own.',
      formKeys: [],
      paletteGroup: null,
      sliderHint: null,
      actionLabel: 'Run Squint Test',
    };
  }

  return {
    stage: 'done',
    badge: 'Looking strong',
    text: 'Balanced values, restrained greys, and clean edges. Try switching Light & Season and doing a quick 2-minute variation!',
    formKeys: [],
    paletteGroup: null,
    sliderHint: null,
    actionLabel: null,
  };
}
