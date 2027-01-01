"""Live Gemini evaluation, CV metrics, VLM critic, and contact-sheet utilities for Layer Simulator."""

from __future__ import annotations

import base64
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cv2
import httpx
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from backend.config import ROOT_DIR
from backend.layer_simulator_engine import (
    _dedupe_models,
    _encode_rgb_to_jpeg_bytes,
    _extract_json_from_text,
    _post_gemini_with_fallback,
)
from backend.pbn_common import srgb_to_oklab

CORPUS_DIR = ROOT_DIR / "tests" / "fixtures" / "layer_sim_corpus"
EVAL_RUNS_DIR = ROOT_DIR / "data" / "eval_runs"


@dataclass(frozen=True)
class CorpusCase:
    slug: str
    path: Path
    archetype: str
    description: str
    expected_invariants: tuple[str, ...]


CORPUS_CASES: tuple[CorpusCase, ...] = (
    CorpusCase(
        slug="london_sunset_terrace",
        path=ROOT_DIR / "assets" / "demos" / "layer_sim" / "stage_3_finished.jpg",
        archetype="streetscape",
        description="Pink stucco London terrace streetscape with bare winter twigs, lampposts, railings, and bare linen ground.",
        expected_invariants=(
            "Preserve warm raw-sienna bare linen ground where visible along right shrubbery and edges.",
            "Thin linear overlays (lampposts, twigs, railings, window muntins) subtract cleanly into continuous sky/wall washes.",
            "No invented buildings, shifted rooflines, or altered perspective.",
        ),
    ),
    CorpusCase(
        slug="harbour_quay_foliage",
        path=CORPUS_DIR / "harbour_quay_foliage.jpg",
        archetype="harbour_landscape_perforated_foliage",
        description="Mediterranean harbour quay with a pale tree whose sparse airy green/blossom canopy sits over bright blue sky, three seated figures, red cafe chairs, and loose white sailboats.",
        expected_invariants=(
            "Airy/sparse green leaf and blossom dabs over bright blue sky MUST be subtracted to expose continuous blue sky—NEVER merged into a solid opaque green block.",
            "Do NOT sharpen loose smudges on the quay or water into newly invented people, clothing stripes, boats, or buoys.",
            "Do NOT render flat vector/gouache cutout stages; keep soft-edged oil underpainting washes.",
        ),
    ),
    CorpusCase(
        slug="river_canoe_landscape",
        path=CORPUS_DIR / "river_canoe_landscape.jpg",
        archetype="river_landscape_colour_lock_and_water_dabs",
        description="Tropical sunset river with coral-pink sky, coral-orange trunks on a yellow-green grassy island, orange canoe with three dark paddlers, floating green water-lily dabs, and impasto foreground grass.",
        expected_invariants=(
            "Floating green water-lily dabs subtract cleanly into continuous blue river water.",
            "Yellow-green grassy island and water colours stay true to local hue/value—no unnecessary colour shifts between S3 and S2.",
            "Do NOT invent extra trees, cows, boats, or relocated trunks.",
        ),
    ),
    CorpusCase(
        slug="portrait_hand_on_cheek",
        path=CORPUS_DIR / "portrait_hand_on_cheek.jpg",
        archetype="portrait_integral_anatomy",
        description="Clean-shaven older man in light blue-grey collared shirt resting his right cheek on his right hand with softly painted bookshelves and warm lamp behind.",
        expected_invariants=(
            "Spatial scheme separates surroundings/background from focal subject (never cutting face in half).",
            "Right hand resting on cheek, arm, head, and clean-shaven jaw remain intact across S2..S6—NEVER amputated or given stubble.",
            "Background bookshelves and lamp stay softer in earlier stages—NEVER sharpened into detailed books.",
        ),
    ),
    CorpusCase(
        slug="fauvist_net_menders",
        path=CORPUS_DIR / "fauvist_net_menders.jpg",
        archetype="fauvist_thin_brush_open_mesh_overlay",
        description="Fauvist flat-colour oil painting of three fishermen on thin green tubular chairs mending an open see-through red criss-cross fishing net draped over white/olive trousers and sandy ground, backed by pink/grey harbour walls with green shutters and moored boats.",
        expected_invariants=(
            "The open see-through red fishing-net mesh painted with a thin brush over trousers, chairs, and ground MUST be subtracted in S5 to reveal continuous clothing, chairs, and ground—NEVER filled into a solid opaque red tarp or blob in S2..S4.",
            "Men, hands, hats, and solid body masses remain intact across S2..S6.",
            "Stage 2 genuinely simplifies architectural cutouts (shutters, windows, roof dashes, contour lines) with oil brushwork rather than blurring details in place.",
        ),
    ),
    CorpusCase(
        slug="fauvist_harbour_cafe_canopy",
        path=CORPUS_DIR / "fauvist_harbour_cafe_canopy.jpg",
        archetype="fauvist_large_perforated_canopy_anti_blur",
        description="Fauvist Mediterranean harbour café quay with coral-pink and golden-yellow stucco facades, seated café figures, pale foreground tree trunk, white boat, and a large overarching tree canopy of scattered green/orange leaf dabs covering ~45% of the upper canvas over bright blue sky and walls.",
        expected_invariants=(
            "Perforated dark-green leaf and orange blossom dabs covering ~45% of the upper canvas MUST be genuinely subtracted in S2 to expose continuous bright blue sky and coral/yellow walls—NEVER merged into a solid opaque blob and NEVER left as a camera-blurred copy of S5.",
            "Regional stages S3..S4 must show genuine subtractive simplification rather than out-of-focus blurred thirds.",
            "Seated café figures, tree trunk, and white boat keep exact positions and true local hues without inventing extra objects.",
        ),
    ),
)


def load_rgb_image(path: Path) -> np.ndarray:
    with Image.open(path) as im:
        return np.array(im.convert("RGB"), dtype=np.uint8)


def _sobel_energy(rgb: np.ndarray) -> float:
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    return float(np.sqrt(gx * gx + gy * gy).mean())


def _laplacian_var(rgb: np.ndarray) -> float:
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    return float(cv2.Laplacian(gray, cv2.CV_32F).var())


def compute_progression_cv_metrics(stages_rgb: dict[int, np.ndarray]) -> dict[str, Any]:
    """Compute objective OKLab & edge-energy metrics across rendered stages S2..S6."""
    if 6 not in stages_rgb:
        raise ValueError("stages_rgb must include finished stage 6.")

    s6 = stages_rgb[6]
    h, w = s6.shape[:2]
    lab_by_stage: dict[int, np.ndarray] = {}
    for idx in (2, 3, 4, 5, 6):
        if idx in stages_rgb:
            arr = stages_rgb[idx]
            if arr.shape[:2] != (h, w):
                arr = cv2.resize(arr, (w, h), interpolation=cv2.INTER_AREA)
            lab_by_stage[idx] = srgb_to_oklab(arr)

    # Bright open sky / upper-background occlusion check (upper 55%, OKLab L >= 0.60)
    upper_end = max(1, int(round(h * 0.55)))
    s6_upper_L = lab_by_stage[6][:upper_end, :, 0]
    bright_mask = s6_upper_L >= 0.60
    bright_count = int(bright_mask.sum())
    sky_occlusion_by_stage: dict[int, float] = {}
    for idx in (2, 3, 4, 5):
        if idx not in lab_by_stage:
            continue
        if bright_count == 0:
            sky_occlusion_by_stage[idx] = 0.0
            continue
        st_upper_L = lab_by_stage[idx][:upper_end, :, 0]
        darkened = (st_upper_L < (s6_upper_L - 0.14)) & bright_mask
        sky_occlusion_by_stage[idx] = round(100.0 * float(darkened.sum()) / float(bright_count), 2)

    sky_occlusion_expansion_pct = max(sky_occlusion_by_stage.values()) if sky_occlusion_by_stage else 0.0

    # Mean OKLab Delta-E between consecutive build-up stages
    step_mean_oklab_de: dict[str, float] = {}
    step_values: list[float] = []
    for a, b in ((2, 3), (3, 4), (4, 5), (5, 6)):
        if a in lab_by_stage and b in lab_by_stage:
            diff = lab_by_stage[b] - lab_by_stage[a]
            de = float(np.sqrt(np.sum(diff * diff, axis=-1)).mean())
            step_mean_oklab_de[f"{a}->{b}"] = round(de, 5)
            step_values.append(de)

    total_de = sum(step_values)
    max_step_share = round(max(step_values) / total_de, 4) if total_de > 1e-8 else 0.0

    detail_energy_by_stage: dict[int, float] = {}
    laplacian_var_by_stage: dict[int, float] = {}
    for idx in (2, 3, 4, 5, 6):
        if idx in stages_rgb:
            detail_energy_by_stage[idx] = round(_sobel_energy(stages_rgb[idx]), 3)
            laplacian_var_by_stage[idx] = round(_laplacian_var(stages_rgb[idx]), 2)

    s2_blur_clone_de = 1.0
    s2_vs_s5_coarse_p95_de = 1.0
    is_mere_blur_of_s5 = False
    if 2 in stages_rgb and 5 in stages_rgb:
        s5_cmp = stages_rgb[5]
        s2_cmp = stages_rgb[2]
        if s5_cmp.shape[:2] != (h, w):
            s5_cmp = cv2.resize(s5_cmp, (w, h), interpolation=cv2.INTER_AREA)
        if s2_cmp.shape[:2] != (h, w):
            s2_cmp = cv2.resize(s2_cmp, (w, h), interpolation=cv2.INTER_AREA)
        s2_lab = lab_by_stage[2]
        blur_des: list[float] = []
        for sig in (1.8, 3.2, 5.0):
            blurred = cv2.GaussianBlur(s5_cmp, (0, 0), sigmaX=sig, sigmaY=sig)
            bdiff = s2_lab - srgb_to_oklab(blurred)
            blur_des.append(float(np.sqrt(np.sum(bdiff * bdiff, axis=-1)).mean()))
        s2_blur_clone_de = round(min(blur_des), 5)

        s2_32 = srgb_to_oklab(cv2.resize(s2_cmp, (32, 32), interpolation=cv2.INTER_AREA))
        s5_32 = srgb_to_oklab(cv2.resize(s5_cmp, (32, 32), interpolation=cv2.INTER_AREA))
        cdiff = np.sqrt(np.sum((s2_32 - s5_32) ** 2, axis=-1))
        s2_vs_s5_coarse_p95_de = round(float(np.percentile(cdiff, 95)), 5)
        is_mere_blur_of_s5 = bool(s2_blur_clone_de < 0.016 and s2_vs_s5_coarse_p95_de < 0.030)

    return {
        "sky_occlusion_expansion_pct": round(sky_occlusion_expansion_pct, 2),
        "sky_occlusion_by_stage": sky_occlusion_by_stage,
        "bright_upper_pixel_count": bright_count,
        "step_mean_oklab_de": step_mean_oklab_de,
        "max_step_share": max_step_share,
        "detail_energy_by_stage": detail_energy_by_stage,
        "laplacian_var_by_stage": laplacian_var_by_stage,
        "s2_blur_clone_de": s2_blur_clone_de,
        "s2_vs_s5_coarse_p95_de": s2_vs_s5_coarse_p95_de,
        "is_mere_blur_of_s5": is_mere_blur_of_s5,
    }


def _extract_response_text(data: dict[str, Any]) -> str:
    parts = data["candidates"][0]["content"]["parts"]
    return "".join(str(p.get("text", "")) for p in parts if isinstance(p, dict))


def audit_layer_plan_vlm(
    artwork_rgb: np.ndarray,
    plan: dict[str, Any],
    *,
    api_key: str,
    model: str = "gemini-3.1-pro-preview",
    transport: httpx.BaseTransport | None = None,
) -> dict[str, Any]:
    """Audit a generated PaintingLayerPlan against overpainting physics, anatomy, colour-lock, and pacing rules."""
    if not api_key.strip():
        raise ValueError("api_key is required for audit_layer_plan_vlm.")

    jpeg_bytes = _encode_rgb_to_jpeg_bytes(artwork_rgb, quality=85, max_dim=832)
    b64_img = base64.b64encode(jpeg_bytes).decode("ascii")

    compact_plan = {
        "artist_summary": plan.get("artist_summary"),
        "ground": plan.get("ground"),
        "strategy_brief": plan.get("strategy_brief"),
        "stages": [
            {
                "stage_index": st.get("stage_index"),
                "title": st.get("title"),
                "technique": st.get("technique"),
                "drying_before": st.get("drying_before"),
                "artist_notes": st.get("artist_notes"),
                "reverse_peel_prompt": st.get("reverse_peel_prompt"),
            }
            for st in plan.get("stages", [])
        ],
    }

    prompt = (
        "You are a strict, impartial oil-painting pedagogy & quality auditor reviewing a generated 7-stage "
        "painting breakdown plan for the attached finished artwork.\n\n"
        "PLAN JSON TO AUDIT:\n"
        f"{json.dumps(compact_plan, indent=2)}\n\n"
        "Audit the plan strictly on these 4 criteria (fail if ANY clear violation appears in the plan text, "
        "strategy brief, or reverse_peel_prompt instructions):\n"
        "1. `overpainting_physics_pass`: Are broken/sparse/airy overlays AND thin-brush over-strokes painted over "
        "visible colour blocks (e.g., scattered leaf/blossom dabs over sky/walls, floating water-lily dabs, open "
        "see-through fishing nets/meshes/lattices draped over figures/trousers/ground, thin calligraphic contours, "
        "wireframes, masts, twigs/railings/lampposts) instructed to be SUBTRACTED (Stage 6 for thin-brush "
        "over-strokes painted over colour blocks) to reveal the continuous underlying wash rather than merged or "
        "filled into solid opaque dark/red/green cutout blobs or tarps? Does Stage 2 instruct genuine subtractive "
        "simplification with soft-edged oil brushwork rather than blurring details in place or flat vector/gouache cutouts?\n"
        "2. `structure_and_anatomy_pass`: Are all core structures, framing, likeness, and integral anatomy "
        "(hands, arms, head, face, clean-shaven/bearded state) kept intact without asking to amputate body parts, "
        "invent features, or move/relocate elements? Note: portraits/figures must NOT list hands/limbs as "
        "overlays to remove.\n"
        "3. `colour_lock_pass`: Does the plan preserve true local hue, value, and temperature (no requests for "
        "muted/shifted/darkened invented underpainting colours) and lock frozen/non-active areas "
        "colour-identical during regional stages?\n"
        "4. `pacing_pass`: Is Stage 2 already the unified foundational wash/core-value stage (not wasting Stage 3 "
        "on another global block-in), and do Stages 3, 4, and 5 partition 100% of the canvas into 3 sensible, "
        "mutually exclusive spatial zones appropriate for this exact painting (e.g., surroundings_to_focal for a "
        "portrait so the face isn't cut in half, back_to_front for a deep landscape/streetscape)?\n\n"
        "Be honest and strict about real defects — do NOT fail on minor wording preferences or harmless "
        "synonyms, only on concrete painterly, structural, anatomy, colour, or pacing flaws.\n"
        "Return strict JSON:\n"
        "{\n"
        '  "overpainting_physics_pass": true,\n'
        '  "structure_and_anatomy_pass": true,\n'
        '  "colour_lock_pass": true,\n'
        '  "pacing_pass": true,\n'
        '  "overall_pass": true,\n'
        '  "defects": []\n'
        "}"
    )

    headers = {"x-goog-api-key": api_key.strip(), "Content-Type": "application/json"}
    candidates = _dedupe_models(
        model,
        ("gemini-3.1-pro-preview", "gemini-3-flash-preview", "gemini-3.8-flash", "gemini-flash-latest"),
    )

    def _build_body(_include_img_cfg: bool) -> dict[str, Any]:
        return {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": prompt},
                        {"inlineData": {"mimeType": "image/jpeg", "data": b64_img}},
                    ],
                }
            ],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.0,
            },
        }

    data, call_meta = _post_gemini_with_fallback(
        phase="eval_plan_audit",
        candidates=candidates,
        headers=headers,
        build_body=_build_body,
        transport=transport,
        deadline_s=90.0,
        max_retries=3,
        require_image=False,
    )
    parsed = _extract_json_from_text(_extract_response_text(data))
    defects = [str(x).strip() for x in (parsed.get("defects") or []) if str(x).strip()]
    flags = {
        "overpainting_physics_pass": bool(parsed.get("overpainting_physics_pass", False)),
        "structure_and_anatomy_pass": bool(parsed.get("structure_and_anatomy_pass", False)),
        "colour_lock_pass": bool(parsed.get("colour_lock_pass", False)),
        "pacing_pass": bool(parsed.get("pacing_pass", False)),
    }
    overall_pass = bool(parsed.get("overall_pass", False)) and all(flags.values()) and len(defects) == 0
    return {
        **flags,
        "overall_pass": overall_pass,
        "defects": defects,
        "_model": call_meta.get("model"),
    }


def critique_rendered_progression_vlm(
    stages_rgb: dict[int, np.ndarray],
    plan: dict[str, Any],
    *,
    api_key: str,
    model: str = "gemini-3.1-pro-preview",
    transport: httpx.BaseTransport | None = None,
) -> dict[str, Any]:
    """Visually critique rendered images S6 -> S5 -> S4 -> S3 -> S2 using an impartial Gemini Vision critic."""
    if not api_key.strip():
        raise ValueError("api_key is required for critique_rendered_progression_vlm.")

    ordered = [6, 5, 4, 3, 2]
    for idx in ordered:
        if idx not in stages_rgb:
            raise ValueError(f"stages_rgb missing stage {idx}.")

    brief = plan.get("strategy_brief") or {}
    spatial_areas = brief.get("spatial_areas") or []
    area_summary = "; ".join(
        f"S{3 + i} ({a.get('label', f'Area {i + 1}')}): {a.get('zone_elements', '')}"
        for i, a in enumerate(spatial_areas[:3])
        if isinstance(a, dict)
    )

    thin_overlays = [str(x).strip() for x in (brief.get("true_thin_overlays") or []) if str(x).strip()]
    stages_list = plan.get("stages") or []
    s6_peel = str((stages_list[-1] if stages_list and isinstance(stages_list[-1], dict) else {}).get("reverse_peel_prompt") or "").strip()
    s6_overlay_parts: list[str] = []
    if thin_overlays:
        s6_overlay_parts.append("; ".join(thin_overlays))
    if s6_peel:
        s6_overlay_parts.append(s6_peel[:400])
    s6_overlay_note = (
        f"Final Stage 6 pass overlays/accents (INTENTIONALLY absent in S2..S5 and added only in S6 — "
        f"do NOT flag their absence in S2..S5 as a missing-structure defect): {' | '.join(s6_overlay_parts)}\n"
        if s6_overlay_parts
        else ""
    )

    parts: list[dict[str, Any]] = [
        {
            "text": (
                "You are a ruthless, impartial oil-painting critic visually inspecting a reverse-generated "
                "painting layer progression. Below are 5 labeled images in reverse order: S6 (finished "
                "reference painting), S5, S4, S3, and S2 (earliest painted foundational wash).\n"
                f"Intended regional build-up: {area_summary or '3 spatial areas across S3, S4, S5'}\n"
                f"{s6_overlay_note}\n"
                "Compare S5, S4, S3, and S2 carefully against S6 (and against each adjacent stage) and report "
                "ANY REAL visual defect in these exact JSON arrays (leave an array empty `[]` ONLY if genuinely "
                "free of that defect):\n"
                "1. `invented_or_added_objects`: Anything present or sharpened in S2..S5 that is NOT clearly "
                "painted in S6 (e.g., hallucinated people, seated figures, clothing stripes, boats, buoys, extra "
                "trees, cows, stubble/facial hair on a clean-shaven face, signs, sharpened background books, or "
                "fabricated details).\n"
                "2. `solid_blob_over_airy_background_errors`: Any stage where sparse, airy, or perforated dabs "
                "(e.g., green leaf/blossom dabs over blue sky/walls, floating lily-pad dabs over water) OR open "
                "see-through meshes, fishing nets, lattices, or wireframes (e.g., a fine red fishing net draped over "
                "trousers/chairs/ground) visible in S6 were turned into a SOLID OPAQUE dark/red/green cutout blob or "
                "tarp covering the background/clothing instead of being subtracted to reveal continuous sky/water/"
                "clothing/ground behind them.\n"
                "3. `wrong_structure_or_colour_requiring_repaint`: Any moved/resized structural edge, horizon, "
                "roofline, tree trunk, or figure; amputated integral anatomy (e.g., removed hand/arm/head); "
                "noticeable unnecessary hue/value/temperature shift in land, water, sky, skin, or frozen areas "
                "between stages (e.g., yellow-green grass shifting olive/brown from S3 to S2); or an error that "
                "would force a painter to paint the wrong thing and fix it later.\n"
                "4. `flat_cartoon_vector_stages`: List stage labels (e.g. \"S4\", \"S2\") that look like flat "
                "hard-edged vector polygons, digital clip-art, or poster-paint gouache cutouts instead of "
                "authentic soft-edged oil underpainting washes with painterly brushwork.\n"
                "5. `blurred_or_unsimplified_stages`: List stage labels/reasons ONLY if: (a) specific top-layer "
                "elements that should have been subtracted (such as dense leaf dabs over sky, building windows/"
                "shutters, floating lily pads, or Stage 6 thin overlays like fishing nets/bare winter branches) were "
                "NOT subtracted and remain sitting in place (either sharp or merely camera-defocused), OR (b) S2..S4 "
                "stalled and kept sharp final details (such as crisp open eyes/pupils/wrinkles on a portrait) "
                "virtually identical to S5. NOTE ON REGIONAL WASHES: By design, S2 is a soft-edged thinned-oil "
                "underpainting wash, and S3/S4 keep unmodeled zones in that soft S2 wash while modeling one new zone "
                "at a time — do NOT mistake soft-edged S2 oil washes (where small dabs like lily pads, grass blades, "
                "or ripples WERE removed) for digital Gaussian blur!\n"
                "6. `pacing_score`: Integer 1..5 grading whether S6 -> S5 -> S4 -> S3 -> S2 steps down smoothly "
                "and sensibly with noticeable monotonic simplification.\n"
                "7. `summary`: 1-3 concise sentences explaining the overall visual quality and worst defect if any.\n"
                "8. `overall_pass`: true ONLY if ALL 5 defect arrays are empty AND `pacing_score >= 3`.\n\n"
                "Return strict JSON with keys: `invented_or_added_objects`, `solid_blob_over_airy_background_errors`, "
                "`wrong_structure_or_colour_requiring_repaint`, `flat_cartoon_vector_stages`, "
                "`blurred_or_unsimplified_stages`, `pacing_score`, `summary`, `overall_pass`."
            )
        }
    ]
    a_labels = [
        str(a.get("label") or f"Area {i + 1}")
        for i, a in enumerate(spatial_areas[:3])
        if isinstance(a, dict)
    ]
    while len(a_labels) < 3:
        a_labels.append(f"Area {len(a_labels) + 1}")
    labels = {
        6: "S6 (Finished Reference Painting)",
        5: f"S5 (All 3 spatial zones painted with form modeling: {a_labels[0]}, {a_labels[1]}, {a_labels[2]}; before final crisp details & thin overlays)",
        4: f"S4 (Regional build-up: {a_labels[0]} & {a_labels[1]} modeled, while {a_labels[2]} is still in its soft-edged S2 foundational oil wash)",
        3: f"S3 (Regional build-up: {a_labels[0]} modeled, while {a_labels[1]} & {a_labels[2]} are still in their soft-edged S2 foundational oil wash)",
        2: "S2 (Earliest painted layer — Full-canvas soft-edged foundational oil washes & core value masses; no fine details, eyes, thin overlays, or scattered top-layer dabs)",
    }
    for idx in ordered:
        jpg = _encode_rgb_to_jpeg_bytes(stages_rgb[idx], quality=85, max_dim=768)
        parts.append({"text": labels[idx]})
        parts.append({"inlineData": {"mimeType": "image/jpeg", "data": base64.b64encode(jpg).decode("ascii")}})

    headers = {"x-goog-api-key": api_key.strip(), "Content-Type": "application/json"}
    candidates = _dedupe_models(
        model,
        ("gemini-3.1-pro-preview", "gemini-3-flash-preview", "gemini-3.8-flash", "gemini-flash-latest"),
    )

    def _build_body(_include_img_cfg: bool) -> dict[str, Any]:
        return {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.0,
            },
        }

    data, call_meta = _post_gemini_with_fallback(
        phase="eval_render_critique",
        candidates=candidates,
        headers=headers,
        build_body=_build_body,
        transport=transport,
        deadline_s=90.0,
        max_retries=2,
        require_image=False,
    )
    parsed = _extract_json_from_text(_extract_response_text(data))

    def _str_list(key: str) -> list[str]:
        raw = parsed.get(key)
        if not isinstance(raw, list):
            return []
        return [str(x).strip() for x in raw if str(x).strip()]

    invented = _str_list("invented_or_added_objects")
    solid_blobs = _str_list("solid_blob_over_airy_background_errors")
    wrong_struct = _str_list("wrong_structure_or_colour_requiring_repaint")
    flat_stages = _str_list("flat_cartoon_vector_stages")
    blurred_stages = _str_list("blurred_or_unsimplified_stages")
    try:
        pacing_score = max(1, min(5, int(parsed.get("pacing_score", 1))))
    except (TypeError, ValueError):
        pacing_score = 1
    summary = str(parsed.get("summary") or "").strip()
    no_defects = not (invented or solid_blobs or wrong_struct or flat_stages or blurred_stages)
    overall_pass = bool(parsed.get("overall_pass", False)) and no_defects and pacing_score >= 3
    return {
        "invented_or_added_objects": invented,
        "solid_blob_over_airy_background_errors": solid_blobs,
        "wrong_structure_or_colour_requiring_repaint": wrong_struct,
        "flat_cartoon_vector_stages": flat_stages,
        "blurred_or_unsimplified_stages": blurred_stages,
        "pacing_score": pacing_score,
        "summary": summary,
        "overall_pass": overall_pass,
        "_model": call_meta.get("model"),
    }


def make_run_dir(base_dir: Path | None = None) -> Path:
    root = base_dir if base_dir is not None else EVAL_RUNS_DIR
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    run_dir = root / stamp
    run_dir.mkdir(parents=True, exist_ok=True)
    return run_dir


def _load_font(size: int) -> ImageFont.ImageFont:
    for path in (
        "/System/Library/Fonts/Helvetica.ttc",
        "/System/Library/Fonts/SFNS.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ):
        if Path(path).is_file():
            try:
                return ImageFont.truetype(path, size=size)
            except OSError:
                pass
    return ImageFont.load_default()


def save_eval_artifacts(
    run_dir: Path,
    slug: str,
    plan: dict[str, Any],
    stages_rgb: dict[int, np.ndarray],
    cv_metrics: dict[str, Any],
    plan_audit: dict[str, Any] | None,
    render_critique: dict[str, Any] | None,
) -> tuple[Path, Path]:
    """Save horizontal S0..S6 contact sheet JPEG and structured JSON report for visual inspection."""
    run_dir.mkdir(parents=True, exist_ok=True)
    indices = [i for i in range(7) if i in stages_rgb]
    ref_h, ref_w = stages_rgb[indices[-1]].shape[:2]
    tile_h = 300
    tile_w = max(160, int(round(ref_w * (tile_h / float(ref_h)))))
    header_h = 44
    pad = 8
    sheet_w = len(indices) * (tile_w + pad) + pad
    sheet_h = header_h + tile_h + 2 * pad
    canvas = Image.new("RGB", (sheet_w, sheet_h), (24, 24, 28))
    draw = ImageDraw.Draw(canvas)
    font = _load_font(15)
    sub_font = _load_font(12)

    title_map = {
        int(st.get("stage_index", i)): str(st.get("title") or f"Stage {i}")
        for i, st in enumerate(plan.get("stages", []))
    }
    for col, idx in enumerate(indices):
        x = pad + col * (tile_w + pad)
        y = header_h + pad
        pil_tile = Image.fromarray(stages_rgb[idx]).resize((tile_w, tile_h), Image.Resampling.LANCZOS)
        canvas.paste(pil_tile, (x, y))
        short_title = title_map.get(idx, f"S{idx}")
        if len(short_title) > 28:
            short_title = short_title[:27] + "…"
        draw.text((x + 4, 8), f"S{idx}", fill=(242, 186, 128), font=font)
        draw.text((x + 4, 26), short_title, fill=(215, 215, 222), font=sub_font)

    sheet_path = run_dir / f"{slug}_contact_sheet.jpg"
    canvas.save(sheet_path, format="JPEG", quality=90)

    serializable_cv = {
        k: ({str(sk): sv for sk, sv in v.items()} if isinstance(v, dict) else v)
        for k, v in cv_metrics.items()
    }
    report = {
        "slug": slug,
        "plan": plan,
        "cv_metrics": serializable_cv,
        "plan_audit": plan_audit,
        "render_critique": render_critique,
    }
    report_path = run_dir / f"{slug}_report.json"
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return sheet_path, report_path
