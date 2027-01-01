"""Vectorized NumPy + SciPy Kubelka-Munk spectral oil-paint mixing & calibration engine."""

from __future__ import annotations

import csv
import io
import json
import math
from typing import Any

import numpy as np
from scipy.optimize import minimize

STANDARD_WAVELENGTHS: list[int] = list(range(400, 701, 10))
BAND_COUNT = 31
DEFAULT_K1 = 0.04
DEFAULT_K2 = 0.60
OUT_OF_GAMUT_THRESHOLD = 3.0

# CIE 1931 2-degree observer (400..700 nm, 10 nm step)
CIE_X_BAR = np.array([
    0.014310, 0.043510, 0.134380, 0.283900, 0.348280, 0.336200, 0.290800, 0.195360,
    0.095640, 0.032010, 0.004900, 0.009300, 0.063270, 0.165500, 0.290400, 0.433450,
    0.594500, 0.762100, 0.916300, 1.026300, 1.062200, 1.002600, 0.854450, 0.642400,
    0.447900, 0.283500, 0.164900, 0.087400, 0.046770, 0.022700, 0.011359,
], dtype=np.float64)

CIE_Y_BAR = np.array([
    0.000396, 0.001210, 0.004000, 0.011600, 0.023000, 0.038000, 0.060000, 0.090980,
    0.139020, 0.208020, 0.323000, 0.503000, 0.710000, 0.862000, 0.954000, 0.994950,
    0.995000, 0.952000, 0.870000, 0.757000, 0.631000, 0.503000, 0.381000, 0.265000,
    0.175000, 0.107000, 0.061000, 0.032000, 0.017000, 0.008210, 0.004102,
], dtype=np.float64)

CIE_Z_BAR = np.array([
    0.067850, 0.207400, 0.645600, 1.385600, 1.747060, 1.772110, 1.669200, 1.287640,
    0.812950, 0.465180, 0.272000, 0.158200, 0.078250, 0.042160, 0.020300, 0.008750,
    0.003900, 0.002100, 0.001650, 0.001100, 0.000800, 0.000340, 0.000190, 0.000050,
    0.000020, 0.000000, 0.000000, 0.000000, 0.000000, 0.000000, 0.000000,
], dtype=np.float64)

SPD_D65 = np.array([
    82.7549, 91.4860, 93.4318, 86.6823, 104.8650, 117.0080, 117.8120, 114.8610,
    115.9230, 108.8110, 109.3540, 107.8020, 104.7900, 107.6890, 104.4050, 104.0460,
    100.0000, 96.3342, 95.7880, 88.6856, 90.0062, 89.5991, 87.6987, 83.2886,
    83.6992, 80.0268, 80.2146, 82.2778, 78.2842, 69.7213, 71.6091,
], dtype=np.float64)

SPD_D50 = np.array([
    49.85, 58.65, 63.38, 64.35, 81.97, 94.82, 96.99, 96.26,
    98.40, 95.14, 98.47, 100.53, 98.76, 102.31, 100.78, 102.32,
    100.00, 97.74, 98.92, 93.50, 97.69, 99.27, 99.04, 95.72,
    98.86, 95.67, 98.19, 103.00, 99.13, 87.38, 91.60,
], dtype=np.float64)

WHITEPOINT_D65 = np.array([0.95047, 1.00000, 1.08883], dtype=np.float64)
WHITEPOINT_D50 = np.array([0.96422, 1.00000, 0.82521], dtype=np.float64)

D50_TO_D65 = np.array([
    [0.9555766, -0.0230393, 0.0631636],
    [-0.0282895, 1.0099416, 0.0210077],
    [0.0122982, -0.0204830, 1.3299098],
], dtype=np.float64)

D65_TO_D50 = np.array([
    [1.0478112, 0.0228866, -0.0501270],
    [0.0295424, 0.9904844, -0.0170491],
    [-0.0092345, 0.0150436, 0.7521316],
], dtype=np.float64)

SRGB_TO_XYZ_M = np.array([
    [0.4124564, 0.3575761, 0.1804375],
    [0.2126729, 0.7151522, 0.0721750],
    [0.0193339, 0.1191920, 0.9503041],
], dtype=np.float64)

XYZ_TO_SRGB_M = np.array([
    [3.2404542, -1.5371385, -0.4985314],
    [-0.9692660, 1.8760108, 0.0415560],
    [0.0556434, -0.2040259, 1.0572252],
], dtype=np.float64)

# Precomputed spectral-to-XYZ matrices for instant dot products
_W_D65 = np.vstack([
    SPD_D65 * CIE_X_BAR,
    SPD_D65 * CIE_Y_BAR,
    SPD_D65 * CIE_Z_BAR,
]) / float(np.sum(SPD_D65 * CIE_Y_BAR))

_W_D50 = np.vstack([
    SPD_D50 * CIE_X_BAR,
    SPD_D50 * CIE_Y_BAR,
    SPD_D50 * CIE_Z_BAR,
]) / float(np.sum(SPD_D50 * CIE_Y_BAR))


def normalize_hex(raw: str) -> str:
    clean = (raw or "").strip().lstrip("#")
    if len(clean) == 3:
        clean = "".join(c * 2 for c in clean)
    if len(clean) != 6 or any(c not in "0123456789abcdefABCDEF" for c in clean):
        raise ValueError(f"Invalid hex colour: {raw!r}")
    return f"#{clean.upper()}"


def hex_to_rgb(hex_str: str) -> tuple[int, int, int]:
    h = normalize_hex(hex_str)[1:]
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def rgb_to_hex(r: float, g: float, b: float) -> str:
    rv = max(0, min(255, int(round(r))))
    gv = max(0, min(255, int(round(g))))
    bv = max(0, min(255, int(round(b))))
    return f"#{rv:02X}{gv:02X}{bv:02X}"


def _srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _linear_to_srgb(c: float) -> float:
    clamped = max(0.0, min(1.0, float(c)))
    return 12.92 * clamped if clamped <= 0.0031308 else (1.055 * (clamped ** (1.0 / 2.4))) - 0.055


def _lab_f(t: float) -> float:
    d = 6.0 / 29.0
    return math.copysign(abs(t) ** (1.0 / 3.0), t) if t > d**3 else (t / (3.0 * d * d)) + (4.0 / 29.0)


def _lab_f_inv(t: float) -> float:
    d = 6.0 / 29.0
    return t**3 if t > d else 3.0 * d * d * (t - (4.0 / 29.0))


def xyz_to_lab(xyz: np.ndarray, illuminant: str = "D65") -> tuple[float, float, float]:
    wp = WHITEPOINT_D50 if illuminant.upper() == "D50" else WHITEPOINT_D65
    fx = _lab_f(float(xyz[0] / wp[0]))
    fy = _lab_f(float(xyz[1] / wp[1]))
    fz = _lab_f(float(xyz[2] / wp[2]))
    return (116.0 * fy) - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)


def xyz_to_hex(xyz: np.ndarray, illuminant: str = "D65") -> str:
    d65_xyz = D50_TO_D65 @ xyz if illuminant.upper() == "D50" else xyz
    lin = XYZ_TO_SRGB_M @ d65_xyz
    return rgb_to_hex(_linear_to_srgb(lin[0]) * 255.0, _linear_to_srgb(lin[1]) * 255.0, _linear_to_srgb(lin[2]) * 255.0)


def hex_to_lab(hex_str: str, illuminant: str = "D65") -> tuple[float, float, float]:
    r, g, b = hex_to_rgb(hex_str)
    lin = np.array([_srgb_to_linear(r / 255.0), _srgb_to_linear(g / 255.0), _srgb_to_linear(b / 255.0)])
    xyz = SRGB_TO_XYZ_M @ lin
    if illuminant.upper() == "D50":
        xyz = D65_TO_D50 @ xyz
    return xyz_to_lab(xyz, illuminant=illuminant)


def lab_to_hex(l_val: float, a_val: float, b_val: float, illuminant: str = "D65") -> str:
    wp = WHITEPOINT_D50 if illuminant.upper() == "D50" else WHITEPOINT_D65
    fy = (l_val + 16.0) / 116.0
    fx = (a_val / 500.0) + fy
    fz = fy - (b_val / 200.0)
    xyz = np.array([wp[0] * _lab_f_inv(fx), wp[1] * _lab_f_inv(fy), wp[2] * _lab_f_inv(fz)])
    return xyz_to_hex(xyz, illuminant=illuminant)


def spectrum_to_xyz(reflectance: np.ndarray, illuminant: str = "D65") -> np.ndarray:
    mat = _W_D50 if illuminant.upper() == "D50" else _W_D65
    return mat @ np.clip(reflectance, 0.0, 1.0)


def spectrum_to_lab_and_hex(reflectance: np.ndarray, illuminant: str = "D65") -> tuple[tuple[float, float, float], str]:
    xyz = spectrum_to_xyz(reflectance, illuminant=illuminant)
    return xyz_to_lab(xyz, illuminant=illuminant), xyz_to_hex(xyz, illuminant=illuminant)


def delta_e2000(lab1: tuple[float, float, float], lab2: tuple[float, float, float]) -> float:
    """Exact CIEDE2000 perceptual colour difference (Sharma, Wu, Dalal 2005)."""
    l1, a1, b1 = float(lab1[0]), float(lab1[1]), float(lab1[2])
    l2, a2, b2 = float(lab2[0]), float(lab2[1]), float(lab2[2])

    c1 = math.hypot(a1, b1)
    c2 = math.hypot(a2, b2)
    c_bar = 0.5 * (c1 + c2)
    c_bar7 = c_bar**7
    g = 0.5 * (1.0 - math.sqrt(c_bar7 / (c_bar7 + (25.0**7))))

    a1p = (1.0 + g) * a1
    a2p = (1.0 + g) * a2
    c1p = math.hypot(a1p, b1)
    c2p = math.hypot(a2p, b2)

    h1p = 0.0 if (b1 == 0.0 and a1p == 0.0) else (math.degrees(math.atan2(b1, a1p)) % 360.0)
    h2p = 0.0 if (b2 == 0.0 and a2p == 0.0) else (math.degrees(math.atan2(b2, a2p)) % 360.0)

    dlp = l2 - l1
    dcp = c2p - c1p

    if c1p * c2p == 0.0:
        dhp_deg = 0.0
    elif abs(h2p - h1p) <= 180.0:
        dhp_deg = h2p - h1p
    elif (h2p - h1p) > 180.0:
        dhp_deg = (h2p - h1p) - 360.0
    else:
        dhp_deg = (h2p - h1p) + 360.0

    dhp = 2.0 * math.sqrt(c1p * c2p) * math.sin(math.radians(dhp_deg * 0.5))

    l_bar_p = 0.5 * (l1 + l2)
    c_bar_p = 0.5 * (c1p + c2p)

    if c1p * c2p == 0.0:
        h_bar_p = h1p + h2p
    elif abs(h1p - h2p) <= 180.0:
        h_bar_p = 0.5 * (h1p + h2p)
    elif (h1p + h2p) < 360.0:
        h_bar_p = 0.5 * (h1p + h2p + 360.0)
    else:
        h_bar_p = 0.5 * (h1p + h2p - 360.0)

    t = (
        1.0
        - 0.17 * math.cos(math.radians(h_bar_p - 30.0))
        + 0.24 * math.cos(math.radians(2.0 * h_bar_p))
        + 0.32 * math.cos(math.radians((3.0 * h_bar_p) + 6.0))
        - 0.20 * math.cos(math.radians((4.0 * h_bar_p) - 63.0))
    )

    d_theta = 30.0 * math.exp(-(((h_bar_p - 275.0) / 25.0) ** 2))
    c_bar_p7 = c_bar_p**7
    rc = 2.0 * math.sqrt(c_bar_p7 / (c_bar_p7 + (25.0**7)))

    lm50_sq = (l_bar_p - 50.0) ** 2
    sl = 1.0 + ((0.015 * lm50_sq) / math.sqrt(20.0 + lm50_sq))
    sc = 1.0 + (0.045 * c_bar_p)
    sh = 1.0 + (0.015 * c_bar_p * t)
    rt = -math.sin(math.radians(2.0 * d_theta)) * rc

    return math.sqrt(
        (dlp / sl) ** 2 + (dcp / sc) ** 2 + (dhp / sh) ** 2 + (rt * (dcp / sc) * (dhp / sh))
    )


def saunderson_forward(r_inf: np.ndarray, k1: float = DEFAULT_K1, k2: float = DEFAULT_K2) -> np.ndarray:
    return k1 + (((1.0 - k1) * (1.0 - k2) * r_inf) / (1.0 - (k2 * r_inf)))


def saunderson_inverse(r_meas: np.ndarray, k1: float = DEFAULT_K1, k2: float = DEFAULT_K2) -> np.ndarray:
    denom = (1.0 - k1 - k2) + (k2 * r_meas)
    return np.clip((r_meas - k1) / np.where(np.abs(denom) < 1e-9, 1e-9, denom), 0.002, 0.995)


def ks_from_reflectance(
    r_meas: list[float] | np.ndarray,
    s_spectrum: list[float] | np.ndarray | None = None,
    k1: float = DEFAULT_K1,
    k2: float = DEFAULT_K2,
) -> tuple[list[float], list[float]]:
    r_arr = np.asarray(r_meas, dtype=np.float64)
    s_arr = np.full(BAND_COUNT, 0.25, dtype=np.float64) if s_spectrum is None else np.asarray(s_spectrum, dtype=np.float64)
    r_inf = saunderson_inverse(r_arr, k1=k1, k2=k2)
    ks = ((1.0 - r_inf) ** 2) / (2.0 * r_inf)
    k_arr = ks * s_arr
    return [round(float(v), 6) for v in k_arr], [round(float(v), 6) for v in s_arr]


def predict_reflectance_matrix(
    weights: np.ndarray,
    k_mat: np.ndarray,
    s_mat: np.ndarray,
    tinting: np.ndarray,
    k1: float = DEFAULT_K1,
    k2: float = DEFAULT_K2,
) -> np.ndarray:
    eff = np.maximum(weights, 0.0) * tinting
    k_mix = eff @ k_mat
    s_mix = np.maximum(eff @ s_mat, 1e-9)
    ks = k_mix / s_mix
    r_inf = np.clip(1.0 + ks - np.sqrt((ks * ks) + (2.0 * ks)), 0.0, 1.0)
    return np.clip(saunderson_forward(r_inf, k1=k1, k2=k2), 0.0, 1.0)


def predict_colour(
    components: list[dict[str, Any]],
    illuminant: str = "D65",
    k1: float = DEFAULT_K1,
    k2: float = DEFAULT_K2,
) -> dict[str, Any]:
    weights = np.array([float(c["weight"]) for c in components], dtype=np.float64)
    k_mat = np.array([c["k_spectrum"] for c in components], dtype=np.float64)
    s_mat = np.array([c["s_spectrum"] for c in components], dtype=np.float64)
    tinting = np.array([float(c.get("tinting_strength", 1.0)) for c in components], dtype=np.float64)
    refl = predict_reflectance_matrix(weights, k_mat, s_mat, tinting, k1=k1, k2=k2)
    lab, hex_str = spectrum_to_lab_and_hex(refl, illuminant=illuminant)
    return {
        "reflectance": [round(float(v), 5) for v in refl],
        "lab": {"l": round(lab[0], 2), "a": round(lab[1], 2), "b": round(lab[2], 2)},
        "hex": hex_str,
    }


def _solve_simplex_slsqp(
    target_lab: tuple[float, float, float],
    k_mat: np.ndarray,
    s_mat: np.ndarray,
    tinting: np.ndarray,
    illuminant: str,
    k1: float,
    k2: float,
    sparsity_weight: float,
    white_idx: int | None = None,
) -> tuple[np.ndarray, float, tuple[float, float, float], str]:
    n = len(tinting)
    if n == 1:
        w = np.array([1.0])
        refl = predict_reflectance_matrix(w, k_mat, s_mat, tinting, k1=k1, k2=k2)
        lab, hex_str = spectrum_to_lab_and_hex(refl, illuminant=illuminant)
        return w, delta_e2000(target_lab, lab), lab, hex_str

    def eval_de(w: np.ndarray) -> float:
        refl = predict_reflectance_matrix(w, k_mat, s_mat, tinting, k1=k1, k2=k2)
        xyz = spectrum_to_xyz(refl, illuminant=illuminant)
        lab = xyz_to_lab(xyz, illuminant=illuminant)
        return delta_e2000(target_lab, lab)

    def objective(w: np.ndarray) -> float:
        de = eval_de(w)
        # Smooth L0.5 sparsity proxy preferring clean 2-4 pigment studio mixes
        eff_active = float(np.sum(np.sqrt(np.maximum(w, 0.0) + 1e-6)))
        return de + (sparsity_weight * max(0.0, eff_active - 1.5))

    # Smart multi-start seeds
    seeds: list[np.ndarray] = [np.full(n, 1.0 / n)]
    single_scores = []
    for i in range(n):
        w = np.zeros(n)
        w[i] = 1.0
        single_scores.append((eval_de(w), i))
        seeds.append(w)

    single_scores.sort()
    top = [idx for _, idx in single_scores[:3]]
    for i in top:
        for j in range(n):
            if i != j:
                w = np.zeros(n)
                w[i], w[j] = 0.65, 0.35
                seeds.append(w)

    if white_idx is not None:
        for j in range(n):
            if j != white_idx:
                w = np.zeros(n)
                w[white_idx], w[j] = 0.78, 0.22
                seeds.append(w)

    seeds.sort(key=eval_de)
    bounds = [(0.0, 1.0)] * n
    constraints = [{"type": "eq", "fun": lambda w: float(np.sum(w)) - 1.0}]

    best_w = seeds[0]
    best_obj = objective(best_w)

    for seed in seeds[:4]:
        res = minimize(
            objective,
            seed,
            method="SLSQP",
            bounds=bounds,
            constraints=constraints,
            options={"maxiter": 60, "ftol": 1e-5},
        )
        cand = np.maximum(res.x, 0.0)
        s = float(np.sum(cand))
        if s > 0:
            cand /= s
            cand[cand < 0.002] = 0.0
            s2 = float(np.sum(cand))
            if s2 > 0:
                cand /= s2
                val = objective(cand)
                if val < best_obj:
                    best_obj = val
                    best_w = cand

    refl = predict_reflectance_matrix(best_w, k_mat, s_mat, tinting, k1=k1, k2=k2)
    lab, hex_str = spectrum_to_lab_and_hex(refl, illuminant=illuminant)
    return best_w, delta_e2000(target_lab, lab), lab, hex_str


def solve_recipe(
    channels: list[dict[str, Any]],
    target_hex: str,
    volume_ml: float = 1.0,
    illuminant: str = "D65",
    min_dispensable_ml: float = 0.010,
    sparsity_weight: float = 0.12,
    k1: float = DEFAULT_K1,
    k2: float = DEFAULT_K2,
) -> dict[str, Any]:
    norm_hex = normalize_hex(target_hex)
    vol_ml = max(0.05, min(50.0, float(volume_ml)))
    illum = "D50" if str(illuminant).upper() == "D50" else "D65"
    target_lab = hex_to_lab(norm_hex, illuminant=illum)

    active = [c for c in channels if c.get("enabled") and c.get("pigment")]
    if not active:
        return {
            "target_hex": norm_hex,
            "target_lab": {"l": round(target_lab[0], 2), "a": round(target_lab[1], 2), "b": round(target_lab[2], 2)},
            "predicted_hex": "#777777",
            "predicted_lab": {"l": 50.0, "a": 0.0, "b": 0.0},
            "predicted_delta_e00": 99.9,
            "illuminant": illum,
            "requested_volume_ml": round(vol_ml, 3),
            "out_of_gamut": True,
            "gamut_note": "No enabled syringes with assigned pigments.",
            "quantum_warning": None,
            "recommended_min_batch_ml": None,
            "items": [],
        }

    k_mat = np.array([c["pigment"]["k_spectrum"] for c in active], dtype=np.float64)
    s_mat = np.array([c["pigment"]["s_spectrum"] for c in active], dtype=np.float64)
    tinting = np.array([float(c["pigment"]["tinting_strength"]) for c in active], dtype=np.float64)
    white_idx = next((i for i, c in enumerate(active) if c["pigment"].get("colour_index") == "PW6"), None)

    raw_w, raw_de, raw_lab, raw_hex = _solve_simplex_slsqp(
        target_lab, k_mat, s_mat, tinting, illum, k1, k2, sparsity_weight, white_idx=white_idx
    )

    final_w, final_de, final_lab, final_hex = raw_w, raw_de, raw_lab, raw_hex
    quantum_warning = None
    recommended_min_batch_ml = None

    sub_indices = [i for i, w in enumerate(raw_w) if 0.0001 < (w * vol_ml) < min_dispensable_ml]
    if sub_indices:
        smallest_w = min(float(raw_w[i]) for i in sub_indices)
        needed_batch = round(math.ceil((min_dispensable_ml / smallest_w) * 100.0) / 100.0, 2)
        keep_indices = [i for i, w in enumerate(raw_w) if (w * vol_ml) >= min_dispensable_ml]
        if keep_indices:
            sub_k = k_mat[keep_indices]
            sub_s = s_mat[keep_indices]
            sub_t = tinting[keep_indices]
            sub_white = keep_indices.index(white_idx) if white_idx in keep_indices else None
            pruned_sub_w, pruned_de, pruned_lab, pruned_hex = _solve_simplex_slsqp(
                target_lab, sub_k, sub_s, sub_t, illum, k1, k2, sparsity_weight, white_idx=sub_white
            )
            pruned_w = np.zeros(len(active))
            for sub_i, orig_i in enumerate(keep_indices):
                pruned_w[orig_i] = pruned_sub_w[sub_i]

            if (pruned_de - raw_de) >= 0.5:
                skipped = ", ".join(active[i]["label"] for i in sub_indices)
                recommended_min_batch_ml = needed_batch
                quantum_warning = (
                    f"Trace tint on {skipped} is below {min_dispensable_ml:.3f} mL. "
                    f"Scale batch to ~{needed_batch} mL for accurate dosing."
                )
            final_w, final_de, final_lab, final_hex = pruned_w, pruned_de, pruned_lab, pruned_hex
        else:
            recommended_min_batch_ml = needed_batch
            quantum_warning = f"Batch too small for reliable dosing; scale to ~{needed_batch} mL."

    out_of_gamut = final_de > OUT_OF_GAMUT_THRESHOLD
    gamut_note = None
    if out_of_gamut:
        tc = math.hypot(target_lab[1], target_lab[2])
        pc = math.hypot(final_lab[1], final_lab[2])
        reasons = []
        if tc > pc + 4.0:
            reasons.append(f"target chroma exceeds loaded pigments by ~{tc - pc:.1f} units")
        if target_lab[0] > final_lab[0] + 4.0:
            reasons.append("target is lighter than loaded pigments")
        if target_lab[0] < final_lab[0] - 4.0:
            reasons.append("target is darker than loaded pigments")
        gamut_note = (
            f"Outside loaded gamut: {'; '.join(reasons)}."
            if reasons
            else "Outside loaded 6-pigment gamut — showing closest achievable oil mix."
        )

    items = []
    for i, ch in enumerate(active):
        w = float(final_w[i])
        if w <= 0.0:
            continue
        vol = round(w * vol_ml, 4)
        if vol <= 0.0:
            continue
        pig = ch["pigment"]
        ml_per_mm = max(float(ch.get("ml_per_mm", 0.1948)), 0.001)
        items.append({
            "channel_id": ch["id"],
            "channel_position": ch["position"],
            "channel_label": ch["label"],
            "driver_axis_key": ch["driver_axis_key"],
            "pigment_id": pig["id"],
            "pigment_name": pig["name"],
            "colour_index": pig.get("colour_index"),
            "display_hex": pig["display_hex"],
            "percentage": round(w * 100.0, 1),
            "volume_ml": vol,
            "mass_g": round(vol * float(pig["density_g_per_ml"]), 3),
            "stroke_mm": round(vol / ml_per_mm, 3),
            "dispense_status": "pending",
        })

    return {
        "target_hex": norm_hex,
        "target_lab": {"l": round(target_lab[0], 2), "a": round(target_lab[1], 2), "b": round(target_lab[2], 2)},
        "predicted_hex": final_hex,
        "predicted_lab": {"l": round(final_lab[0], 2), "a": round(final_lab[1], 2), "b": round(final_lab[2], 2)},
        "predicted_delta_e00": round(final_de, 2),
        "illuminant": illum,
        "requested_volume_ml": round(vol_ml, 3),
        "out_of_gamut": out_of_gamut,
        "gamut_note": gamut_note,
        "quantum_warning": quantum_warning,
        "recommended_min_batch_ml": recommended_min_batch_ml,
        "items": items,
    }


def fit_gravimetric(
    shots: list[dict[str, float]],
    current_density: float,
    current_retract_mm: float,
    ooze_observed: bool = False,
) -> dict[str, float]:
    valid = [
        (float(s["requested_ml"]), float(s["stroke_mm"]), float(s["measured_g"]))
        for s in shots
        if float(s.get("requested_ml", 0)) > 0 and float(s.get("stroke_mm", 0)) > 0 and float(s.get("measured_g", 0)) > 0
    ]
    if not valid:
        raise ValueError("Enter at least one valid weighed shot (> 0 g).")

    sum_xy = sum(stroke * mass for _, stroke, mass in valid)
    sum_xx = sum(stroke * stroke for _, stroke, _ in valid)
    grams_per_mm = sum_xy / sum_xx
    mean_density = sum(mass / req for req, _, mass in valid) / len(valid)
    new_density = round(max(0.8, min(4.0, (0.6 * mean_density) + (0.4 * current_density))), 3)
    new_ml_per_mm = round(max(0.05, min(0.80, grams_per_mm / new_density)), 4)
    new_retract = round(min(2.5, current_retract_mm + 0.25), 2) if ooze_observed else current_retract_mm
    return {
        "ml_per_mm": new_ml_per_mm,
        "density_g_per_ml": new_density,
        "retract_mm": new_retract,
    }


def fit_tinting_from_feedback(
    components: list[dict[str, Any]],
    target_pigment_idx: int,
    observed_hex: str,
    illuminant: str = "D65",
    k1: float = DEFAULT_K1,
    k2: float = DEFAULT_K2,
) -> tuple[float, float]:
    obs_lab = hex_to_lab(normalize_hex(observed_hex), illuminant=illuminant)
    base_t = float(components[target_pigment_idx]["tinting_strength"])
    best_t = base_t
    best_de = float("inf")

    for step in range(40, 205, 5):
        cand_t = max(0.05, min(15.0, base_t * (step / 100.0)))
        trial = [dict(c) for c in components]
        trial[target_pigment_idx]["tinting_strength"] = cand_t
        pred = predict_colour(trial, illuminant=illuminant, k1=k1, k2=k2)
        pred_lab = (pred["lab"]["l"], pred["lab"]["a"], pred["lab"]["b"])
        de = delta_e2000(obs_lab, pred_lab)
        if de < best_de:
            best_de = de
            best_t = round(cand_t, 3)

    return best_t, round(best_de, 2)


def parse_spectral_payload(raw_data: str, fmt: str = "auto") -> dict[str, Any]:
    text = (raw_data or "").strip()
    if not text:
        raise ValueError("Spectral data cannot be empty.")

    if fmt == "json" or (fmt == "auto" and text.startswith("{")):
        parsed = json.loads(text)
        vals = [float(v) for v in (parsed.get("reflectance") or parsed.get("r_spectrum") or parsed.get("values") or [])]
        mode = str(parsed.get("specular_mode") or "SCE")
    else:
        by_wl: dict[int, float] = {}
        reader = csv.reader(io.StringIO(text))
        for row in reader:
            if len(row) < 2:
                continue
            try:
                wl = int(round(float(row[0].strip())))
                val = float(row[1].strip())
                by_wl[wl] = val
            except ValueError:
                continue
        missing = [wl for wl in STANDARD_WAVELENGTHS if wl not in by_wl]
        if missing:
            raise ValueError(f"Missing wavelength bands in CSV: {missing[:5]}")
        vals = [by_wl[wl] for wl in STANDARD_WAVELENGTHS]
        mode = "CSV"

    if len(vals) != BAND_COUNT:
        raise ValueError(f"Expected {BAND_COUNT} reflectance bands (400–700 nm, 10 nm step); got {len(vals)}.")
    if max(vals) > 1.5:
        vals = [v / 100.0 for v in vals]
    return {"reflectance": [round(max(0.0, min(1.0, v)), 5) for v in vals], "specular_mode": mode}


def _gauss(x: float, center: float, width: float) -> float:
    return math.exp(-0.5 * (((x - center) / width) ** 2))


def _sigmoid(x: float, mid: float, slope: float) -> float:
    return 1.0 / (1.0 + math.exp(-(x - mid) / slope))


def default_pigment_definitions() -> list[dict[str, Any]]:
    specs = [
        ("Titanium White", "PW6", "Michael Harding", 2.05, 1.0, {"opacity": "opaque", "drying": "slow"},
         lambda wl: 0.89 + (0.04 * _sigmoid(wl, 435, 18)), lambda _wl: 1.0),
        ("Cadmium Yellow Light", "PY35", "Michael Harding", 1.65, 1.3, {"opacity": "opaque", "drying": "moderate"},
         lambda wl: 0.045 + (0.76 * _sigmoid(wl, 505, 14)), lambda wl: 0.25 + (0.45 * _sigmoid(wl, 515, 22))),
        ("Yellow Ochre", "PY42", "Winsor & Newton", 1.55, 0.85, {"opacity": "semi-opaque", "drying": "moderate"},
         lambda wl: 0.065 + (0.43 * _sigmoid(wl, 535, 28)), lambda _wl: 0.38),
        ("Cadmium Red", "PR108", "Michael Harding", 1.75, 1.4, {"opacity": "opaque", "drying": "moderate"},
         lambda wl: 0.048 + (0.64 * _sigmoid(wl, 600, 14)), lambda wl: 0.20 + (0.35 * _sigmoid(wl, 595, 20))),
        ("Quinacridone Magenta", "PR122", "Gamblin", 1.28, 2.1, {"opacity": "transparent", "drying": "moderate"},
         lambda wl: 0.045 + (0.28 * _gauss(wl, 425, 26)) + (0.50 * _sigmoid(wl, 615, 18)), lambda _wl: 0.14),
        ("French Ultramarine", "PB29", "Michael Harding", 1.42, 1.5, {"opacity": "transparent", "drying": "moderate"},
         lambda wl: 0.048 + (0.44 * _gauss(wl, 455, 32)) + (0.04 * _sigmoid(wl, 665, 15)), lambda _wl: 0.15),
        ("Phthalo Blue (GS)", "PB15:3", "Gamblin", 1.25, 4.2, {"opacity": "transparent", "drying": "moderate"},
         lambda wl: 0.042 + (0.40 * _gauss(wl, 472, 28)), lambda _wl: 0.10),
        ("Burnt Umber", "PBr7", "Winsor & Newton", 1.52, 1.2, {"opacity": "semi-transparent", "drying": "fast"},
         lambda wl: 0.048 + (0.14 * _sigmoid(wl, 585, 35)), lambda _wl: 0.18),
        ("Ivory Black", "PBk9", "Michael Harding", 1.35, 1.9, {"opacity": "opaque", "drying": "slow"},
         lambda _wl: 0.052, lambda _wl: 0.14),
    ]
    out = []
    for name, ci, brand, density, tint, meta, r_fn, s_fn in specs:
        r_vals = [max(0.015, min(0.985, r_fn(wl))) for wl in STANDARD_WAVELENGTHS]
        s_vals = [max(0.04, min(1.5, s_fn(wl))) for wl in STANDARD_WAVELENGTHS]
        k_spec, s_spec = ks_from_reflectance(r_vals, s_spectrum=s_vals)
        _, computed_hex = spectrum_to_lab_and_hex(np.array(r_vals))
        out.append({
            "name": name,
            "colour_index": ci,
            "brand": brand,
            "display_hex": computed_hex,
            "density_g_per_ml": density,
            "tinting_strength": tint,
            "wavelengths_nm": STANDARD_WAVELENGTHS,
            "k_spectrum": k_spec,
            "s_spectrum": s_spec,
            "metadata": meta,
        })
    return out


DEFAULT_CHANNEL_LAYOUT: list[dict[str, Any]] = [
    {"position": 1, "colour_index": "PW6", "capacity_ml": 30.0, "id_mm": 22.48, "max_stroke_mm": 75.6, "tip_gauge": "12G (2.1 mm)"},
    {"position": 2, "colour_index": "PY35", "capacity_ml": 10.0, "id_mm": 15.75, "max_stroke_mm": 51.5, "tip_gauge": "14G (1.6 mm)"},
    {"position": 3, "colour_index": "PY42", "capacity_ml": 10.0, "id_mm": 15.75, "max_stroke_mm": 51.5, "tip_gauge": "14G (1.6 mm)"},
    {"position": 4, "colour_index": "PR108", "capacity_ml": 10.0, "id_mm": 15.75, "max_stroke_mm": 51.5, "tip_gauge": "14G (1.6 mm)"},
    {"position": 5, "colour_index": "PB29", "capacity_ml": 10.0, "id_mm": 15.75, "max_stroke_mm": 51.5, "tip_gauge": "14G (1.6 mm)"},
    {"position": 6, "colour_index": "PBk9", "capacity_ml": 10.0, "id_mm": 15.75, "max_stroke_mm": 51.5, "tip_gauge": "14G (1.6 mm)"},
]


def default_guest_channels() -> list[dict[str, Any]]:
    pigs = default_pigment_definitions()
    by_ci = {p["colour_index"]: {**p, "id": idx + 1} for idx, p in enumerate(pigs)}
    out = []
    for spec in DEFAULT_CHANNEL_LAYOUT:
        pos = spec["position"]
        ml_per_mm = round((math.pi * ((spec["id_mm"] / 2.0) ** 2)) / 1000.0, 4)
        out.append({
            "id": pos,
            "position": pos,
            "label": f"CH{pos}",
            "driver_axis_key": f"ch{pos}",
            "enabled": True,
            "syringe_capacity_ml": spec["capacity_ml"],
            "barrel_inner_diameter_mm": spec["id_mm"],
            "tip_gauge": spec["tip_gauge"],
            "max_stroke_mm": spec["max_stroke_mm"],
            "ml_per_mm": ml_per_mm,
            "current_position_mm": 2.0,
            "primed_origin_mm": 2.0,
            "prime_mm": 0.45,
            "extrude_mm_s": 1.2,
            "dwell_ms": 450,
            "retract_mm": 0.45,
            "retract_mm_s": 4.0,
            "pigment": by_ci[spec["colour_index"]],
        })
    return out
