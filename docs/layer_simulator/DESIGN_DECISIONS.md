# Layered Painting Simulator — Design Decisions & ADRs

This document records the architecture decisions (ADRs), empirical proof-of-concept measurements, and live deployment lessons behind **Step 3: Layered Painting Simulator** inside **Art Studio (`artstudio.cloud`)**. It mirrors [docs/DESIGN_DECISIONS.md](../DESIGN_DECISIONS.md) and [docs/paint_mixer/DESIGN_DECISIONS.md](../paint_mixer/DESIGN_DECISIONS.md) for future maintainers and AI sessions.

---

## ADR-01: Pedagogical Scope — Deconstructing Finished Artworks vs. Photo Paint-Overs

- **Status:** Accepted (2026-12-30)
- **Context:** *Photos → Art Tutor* deliberately avoids AI paint-overs so painters train their own eye on value compression and quiet chromatic greys. However, when studying a finished plein-air oil painting (*Artworks*), a flat Paint-by-Numbers map cannot teach **temporal painting order** — e.g., sweeping sky and sunlit pink stucco continuously *behind* bare winter twigs and lampposts, letting Session 2 dry touch-dry before laying dark ironwork, or dragging dry-brushed green shrubbery over bare toned linen.
- **Decision:** Keep *Photos → Art Tutor* 100% manual and local, and add **Step 3: Layered Painting Simulator** inside the *Artworks* stepper (`1. Line Drawing` → `2. Paint-by-Numbers` → `3. Layer Simulator`) solely to reverse-engineer and teach realistic oil-painting build-up sequences.
- **Consequences:** Preserves the original training-wheel discipline on photo studies while giving oil painters concrete layer-order, drying-break, and brush guidance on finished paintings.

---

## ADR-02: Two-Phase VLM Strategist + Reverse Peel Chain vs. Forward Generation & Region Fills

- **Status:** Accepted (2026-12-30)
- **Context:** We considered three ways to generate intermediate oil-painting stages:
  1. **Deterministic region masking / flat fills** (reusing Paint-by-Numbers zones): Leaves blank cutouts or smeared silhouettes wherever thin foreground elements (lampposts, twigs, railings, window muntins) cross background planes.
  2. **Forward blank-to-finished image generation:** Repeatedly drifts in framing, palette, and brushwork so the final stage no longer matches the real artwork.
  3. **Two-Phase VLM Strategist + Geometry-Locked Reverse Peel Chain (chosen):**
     - **Phase 1 (`analyze_painting_layers_vlm`):** A frontier Gemini Vision model analyses the painting + extracted 3-ring OKLab gamut-wheel swatches (`_select_gamut_wheel_palette`) to produce an editable 7-stage `PaintingLayerPlan` (`artist_summary`, detected `ground`, `session`, `drying_before` [`wet_on_wet` | `tacky_lean` | `let_dry`], `technique`, `brush_suggestion`, `line_drawing_aid`, `palette_mixes`, `artist_notes`, and surgical `reverse_peel_prompt` instructions).
     - **Human-in-the-loop review checkpoint:** The **Stage Plan** tab lets the artist edit notes, reorder, add, or remove stages *before* spending Phase 2 image-editing calls.
     - **Phase 2 (`peel_painting_stage_vlm` + deterministic `Stage 1`):** Always peels **backwards** from the exact finished artwork down to the broad block-in (`Stage N → … → Stage 2`), generates `Stage 0` (woven raw-sienna / custom-hex linen imprimatura) procedurally at `$0`, and automatically builds `Stage 1` (`underdrawing_wash`) at `$0` by running the local ONNX TEED line extractor on `Stage 2`'s simplified block-in (`stage_1_lines.png`) and compositing crisp raw-umber lines over a perceptual OKLab turpentine placement wash on top of `Stage 0`.
     - **Consolidated `Stage 2` & Vision-Chosen 3-Area Regional Progression (`Stages 3–5`):** Rather than wasting `S2` on a redundant pre-`S3` wash and overloading `S4` with global modeling, `Stage 2` is directly the **Full-Canvas Major Shapes & Value Block-In**. Phase 0 (`analyze_painting_brief_vlm`) selects the best `spatial_scheme` for the specific image (`back_to_front`, `left_to_right`, `right_to_left`, `top_to_bottom`, or `surroundings_to_focal`) and partitions 100% of the canvas into 3 mutually exclusive `spatial_areas`. Forward stages `S3`, `S4`, and `S5` paint form modeling & brushwork one area at a time (while reverse peels `S5→S4`, `S4→S3`, `S3→S2` each isolate and simplify only their active area back to `S2`'s clean major-value block-in and freeze the other two areas pixel-identical). `Stage 6` finishes with crisp defining details, cross-area thin overlays (if present), colour flashes, and pinpoint impasto accents.
     - **Strict Subtractive-Only & Pixel-Locked Structural Invariance:** Every Phase 0, Phase 1, and Phase 2 prompt (including `Stage 2`) enforces an in-place subtractive edit rule: each peel may **ONLY subtract** elements/strokes/details added in that stage and **simplify ONLY the space left behind by any removed object** into the continuous underlying wash (or quieten internal subdivisions strictly inside a kept mass's exact pixel boundary). Finished `subject_summary` text is never leaked into Phase 2 edit prompts (preventing re-painting of removed boats/lily-pads/eyes), and `"Area 1/2/3"` digits are stripped from global `Stage 2` prompts (after live API testing proved labels caused Gemini Image to literally paint white digits `1`, `2`, `3` on the canvas).
     - **Overpainting Physics & Anti-Vectorization:** Phase 0 detects `perforated_or_dabbed_overlays` (sparse/airy foliage & blossom dabs over sky, floating water-lily dabs, small distant props/boats over continuous water). Going backwards, perforated overlays are subtracted to expose the continuous underlying wash — never solidified into opaque green/dark cutout blobs — while solid forms soften into soft-edged, loose oil underpainting washes (replacing earlier `"broad/flat"` wording that triggered vector/gouache cutouts and pattern-completion hallucinations). People/figures, faces, hands, animals, furniture/chairs, and primary boats remain core masses blocked in at their true local hues.
     - **2-Peel Global Oil Washes + SLIC-Snapped OKLab Regional Compositing (7-stage plans):** Live multi-painting evaluation proved `gemini-3-pro-image-preview` cannot hold 2/3 of a canvas 100% pixel-identical across 4 stacked full-canvas regional edits (it re-painted removed eyes, boats, and lily pads). For 7-stage plans, Phase 2 now runs **2 clean label-free Gemini Image peels** — `S6 -> S5` (crisp accents & thin linear overlays only) and `S5 -> S2` (uniform soft-edged foundational oil washes) — then deterministically synthesizes `S3` and `S4` in perceptual OKLab (`compose_regional_stages_oklab`) via `compute_spatial_zone_weights` (Phase 0 `0..1000` coarse `polygons` with scheme-prior fallback, `distance_transform_edt` gap filling, perceptual OKLab SLIC superpixel snapping, Gaussian feathering). Frozen interior pixels stay byte-identical to `S2`/`S5`, guaranteeing strict monotonicity, zero cross-stage colour drift, and ~2× faster/cheaper renders.
     - **Runtime ECC, OKLab Drift & Chromatic Mass Safety Guards:** `peel_painting_stage_vlm` checks live `S6 -> S5` and `S5 -> S2` outputs against OpenCV ECC alignment correlation, coarse `32×32` OKLab `ΔE`, upper-sky occlusion expansion, and Sobel under-simplification. Following live Fauvist feedback (`IMG_3544` / `IMG_3545`), `should_accept_stage2_peel` widens `coarse_de` tolerance (`<= 0.26` with overlays, `<= 0.34` over fallback) so large perforated canopies removed cleanly aren't thrown away into blurred fallbacks; the old 75% OpenCV blur post-blend and `GaussianBlur` in `_deterministic_stage2_oil_wash_oklab` were removed; and `preserve_coherent_chromatic_masses_oklab` gates restoration with elliptical `MORPH_OPEN` so thin red nets/lattices/dashes are never painted back onto `S2`. `Stage 1` line extraction adapts automatically (`edge_threshold=48, feature_focus=62` + Sobel union fallback) when soft `S2` washes yield sparse lines.
     - **Principle-Based Thin-Brush Over-Stroke Detection & Zoomed Reference Crops:** Phase 0 (`thin_brush_overlays`) replaces streetscape noun checklists with a physical paint-order test—any mark painted LAST with a thin brush over existing colour blocks (open fishing nets/meshes/lattices, tubular wireframes, fine calligraphic contours, masts, twigs, railings, roof dashes), outputting `box_2d` coordinates. On `S6 -> S5`, `extract_thin_overlay_crops` attaches up to 3 zoomed callout `inlineData` crops before the final full-canvas image so `gemini-3-pro-image-preview` subtracts fine nets/lines cleanly without solidifying them or erasing underlying limbs.
     - **Strict Local-Colour & Frozen-Region Colour Lock (`NO UNNECESSARY COLOUR CHANGES`):** Every phase forbids shifting hue, value, saturation, or colour temperature into invented muted underpainting tones, and locks all non-active / already-blocked-in regions `100% PIXEL- AND COLOUR-IDENTICAL` so simplifying one region never re-tints untouched land, water, or figures.
- **Consequences:** `Stage N` is always the exact original artwork, and every earlier stage inherits authentic brushwork and continuous background planes underneath removed foreground strokes. Single-stage `re-peel` (`POST .../stages/{idx}/repeel`) updates `S5`, `S2`, or individual regional stages while re-compositing `S3`/`S4` cleanly.

---

## ADR-06: Live Multi-Archetype Gemini Evaluation Harness & Critic Gate

- **Status:** Accepted (2027-01-01)
- **Context:** Offline mock tests (`httpx.MockTransport` returning `painting.copy()`) only verified prompt substrings and missed real model regressions (solid foliage blobs, invented boats/figures, white `1/2/3` zone digits, reappearing eyes/lily-pads, and stochastic `S6 -> S5` pose swaps).
- **Decision:** Add [backend/layer_sim_eval.py](../../backend/layer_sim_eval.py) and `@pytest.mark.live_gemini` tests in [tests/test_layer_sim_live_eval.py](../../tests/test_layer_sim_live_eval.py) covering 4 oil-painting archetypes (streetscape, harbour quay with airy foliage, tropical river with canoe & water lilies, and clean-shaven portrait with hand on cheek):
  - **Fixtures:** Bundled `assets/demos/layer_sim/stage_3_finished.jpg` plus 5 synthetic benchmark oil paintings under `tests/fixtures/layer_sim_corpus/` (zero private user uploads committed), adding `fauvist_net_menders` (open red fishing-net mesh over seated figures/chairs) and `fauvist_harbour_cafe_canopy` (large ~45% perforated foliage canopy over bright sky/coral walls) alongside `harbour_quay_foliage`, `river_canoe_landscape`, and `portrait_hand_on_cheek`.
  - **Automated metrics & VLM critics:** `compute_progression_cv_metrics` (upper-55% OKLab `sky_occlusion_expansion_pct`, adjacent `step_mean_oklab_de`, `max_step_share`, Sobel/Laplacian energy, plus `s2_blur_clone_de` / `s2_vs_s5_coarse_p95_de` / `is_mere_blur_of_s5`), `audit_layer_plan_vlm` (temperature `0.0`), and `critique_rendered_progression_vlm` (temperature `0.0`, supplied with `S6` thin-overlay context and 5 defect arrays including `blurred_or_unsimplified_stages`), saving horizontal `S0..S6` contact sheets and JSON reports under git-ignored `data/eval_runs/<timestamp>/`.
  - **Observed live runs (before HTTP 402 prepayment depletion):**
    - Run 1 (`20270101T125347Z`, legacy 4-hop regional peels): `0/4` passed (`london` painted white `1/2/3` digits with `41.39%` sky occlusion; `portrait` re-painted eyes in `S2`; boats/lily-pads vanished and reappeared).
    - Run 2 (`20270101T130902Z`, 2-peel + OKLab compositing): `2/4` passed (`london_sunset_terrace` `sky_occ=3.14%`, `harbour_quay_foliage` `pacing=4`).
    - Run 3 (`20270101T131611Z`, early lay-in prompt tweak): `2/4` passed (`harbour_quay_foliage` `pacing=4`, `river_canoe_landscape` `pacing=4`, `sky_occ=7.08%`).
    - Run 4 (`20270101T132533Z`, restored `S3..S5` peel clauses + concise `S2` retry + critic overlay context): `0/4` passed, catching an unguarded `S6 -> S5` pose-swap hallucination on `portrait_hand_on_cheek` (`cc=0.1684, dx=13.14, dy=-21.29`), red-chair olive shift on `harbour_quay_foliage`, `sky_occ=13.42%` on `river_canoe_landscape`, and hazy canopy loss on `london_sunset_terrace`. These findings motivated the runtime ECC/OKLab/chroma guards above.
    - Run 5 (`20270101T134743Z`, after credit top-up + runtime ECC/chroma guards + manual-only opt-in lock): `plan_audit` `4/4` passed; `1/4` render full pass (`london_sunset_terrace`, `pacing=4`, `sky_occ=2.01%`), `0` hallucinations, `0` solid blobs, `0` flat vectors, `0` pose swaps (`portrait` ECC `0.9638`/`0.9457`, live drift retry recovered `london` `S2` from `cc=0.0615` to `0.517`). Caught 3 surgical edge cases: Gaussian chroma blur bleeding orange onto dark canoe paddlers in `river_canoe_landscape`, `pixel_de < 0.032` blocking timid `S2` retry on `portrait_hand_on_cheek`, and white masts taking sailboat hulls in `harbour_quay_foliage`.
    - Run 6 (`20270101T135331Z`, after unblurred pixel-chroma gating + `0.66` Sobel retry gate + hull-preservation rule): `plan_audit` **`4/4` passed**; **`16/16` critic defect arrays empty across all 4 paintings** (`invented=[]`, `solid_blobs=[]`, `wrong_struct_or_colour=[]`, `flat_vector=[]`); `sky_occ <= 7.41%` and strictly monotonic `detail_energy` (`S2 < S3 < S4 < S5 < S6`) on all 4; **`3/4` full pass (`pacing=4` on `london_sunset_terrace`, `harbour_quay_foliage`, and `portrait_hand_on_cheek`)**, with `river_canoe_landscape` defect-free (neutral dark paddlers preserved!) and `pacing=2` only on subtle `S2->S3` upper-sky difference (`step_dE=0.0064`). Deterministic `S2` fallback cleanly saved `london_sunset_terrace` from a drifted Gemini draw.
    - Runs 7–14 (expanded **6-painting** corpus adding `fauvist_net_menders` and `fauvist_harbour_cafe_canopy`, plus `HTTP 429` daily-quota failover when `gemini-3.1-pro` hit Tier 1 `250/day`):
      - Run 7 (`20270101T144949Z`) & Run 8 (`20270101T145728Z`): `fauvist_net_menders` passed both consecutive live runs (`pacing=4`/`3`, 0 defects) via `thin_brush_overlays` + zoomed crops; `fauvist_harbour_cafe_canopy` `S2` eliminated all camera blur (`detail_energy` `116 -> 29.4`, 0 fallbacks).
      - Run 13 (`20270101T152615Z`, automatic failover to `gemini-3-flash-preview` in 435ms) & Run 14 (`20270101T153349Z`, after filtering hair/facial words from portrait overlays, unpacking dict items in `_clean_str_list`, and unconditional `Stage 2` primary-subject protection): `plan_audit` **`6/6` passed**; `fauvist_harbour_cafe_canopy`, `portrait_hand_on_cheek`, and `river_canoe_landscape` all passed **`critic_pass=True`, `pacing=4`, 0 defects**; `london_sunset_terrace` scored `pacing=4` with 0 severe defects; all 6 paintings passed `sky_occ <= 10.79%`, `is_mere_blur_of_s5=False`, strictly monotonic `detail_energy` (`S2 < S3 < S4 < S5 < S6`), and 0 deterministic fallbacks.
      - `_post_gemini_with_fallback` now fails over immediately on `HTTP 429` daily-quota exhaustion (`per_day`/`per_model_per_day`) with a 15-minute per-process cooldown cache to `("gemini-3.1-pro-preview", "gemini-3-flash-preview", "gemini-3.8-flash", "gemini-flash-latest")`, and `_extract_json_from_text` safely strips trailing commas and wraps parse failures as retryable `LayerSimError`.
- **Consequences:** Offline runs exclude live spend via `addopts = "-m 'not live_gemini'"` in `pyproject.toml`, and `tests/test_layer_sim_live_eval.py` is additionally gated behind `--run-live-gemini` (or `RUN_LIVE_GEMINI_EVAL=1`) so it is strictly manual-only and never runs automatically during routine checks or deployments.

---

## ADR-03: Sub-Pixel Anti-Drift Geometry Lock (Aspect-Ratio Reflection Padding + OpenCV `findTransformECC`)

- **Status:** Accepted (2026-12-30)
- **Context:** In our live 2-step proof-of-concept on **`London · Sunset Terrace`**:
  - The original artwork was **`734×528` (`AR = 1.390`)**, while Gemini image editing emitted native **`4:3` (`1152×864`, `AR = 1.333`)**, introducing a **`3.84 px` vertical squash** on the first step.
  - Between Step 1 and Step 2 (both `1152×864`), measured drift was only **`dx = -0.06 px, dy = +0.64 px`**.
- **Decision:** Wrap every Phase 2 image-edit call in a deterministic two-stage lock ([layer_simulator_engine.py](../../backend/layer_simulator_engine.py)):
  1. **Minimal aspect-ratio padding + un-padding:** `pad_to_native_aspect` picks the closest Gemini native ratio (`1:1`, `4:3`, `3:4`, `3:2`, `2:3`, `16:9`, `9:16`) and pads symmetrically along the short axis with `cv2.BORDER_REFLECT_101`. `unpad_to_original` scales back to `(pad_w, pad_h)` and slices to exact `(orig_h, orig_w)`.
  2. **Edge-domain ECC registration:** `align_stage_to_reference` aligns blurred Sobel edge-magnitude maps (`<= 640 px`) using `cv2.findTransformECC` (`MOTION_EUCLIDEAN` during live peels, `MOTION_AFFINE` when baking misaligned POC frames), clamped with safety bounds (`|dx|, |dy| <= 14 px`, `< 4%` affine scale/shear deviation) so sparse early washes cannot trigger wild warps.
- **Measured Demo Result:** Pre-rendered `assets/demos/layer_sim/` locked cleanly at `734×528`:
  - `Stage 2 → 3`: `dx = 0.15 px, dy = 0.61 px` (`cc = 0.6115`)
  - `Stage 1 → 2`: `dx = 0.40 px, dy = -0.17 px` (`cc = 0.4178`)
- **Consequences:** Every stage registers cleanly against the original painting, `Split Wipe`, `New Paint` OKLab `ΔE` diff, and Step 1 `Line Drawing` overlay.

---

## ADR-04: Interactive Easel UX, Perceptual OKLab `ΔE` New-Paint Spotlight & Paint Mixer Handoff

- **Status:** Accepted (2026-12-30)
- **Context:** Painters need to see *what actually changed* in each session without losing sight of the finished painting — on both desktop studios and mobile phones (`390×844`).
- **Decision:** Implement [layerSimulator.js](../../src/layerSimulator.js) on HTML5 Canvas 2D with:
  1. **`Stage View`** (plus `Space` / hold-button `👁 Finished` peek).
  2. **`Split Wipe` (`Prev | Current`)** with mouse/touch draggable vertical curtain.
  3. **`New Paint` (OKLab `ΔE` Highlight):** Computes live per-pixel OKLab distance (`rgbToOklab` from [color.js](../../src/color.js)) between `Stage k` and `Stage k-1`, dimming unchanged paint into calm monochrome so newly added strokes (lampposts, twigs, window muntins, foreground trunks) pop vividly.
  4. **`Line Overlay` (`0–80%`):** Multiplies the auto-extracted `Stage 1` block-in line drawing (or bundled demo `stage_1_lines.png`, Step 1 manual line drawing, or an on-demand Sobel fallback) directly over the active stage, auto-recommended on `Stage 1` and fiddly architectural stages.
  - **Filmstrip with visual drying dividers** (`Wet-on-Wet` | `Tacky Lean` | `Let Touch-Dry`).
  - **1-click `"Mix in Shed →"`** on stage palette mixes (and the detected ground swatch), routing directly to `#/mixer` with `mixerTargetHex` preloaded in the Kubelka-Munk solver.
  - **Mobile layout invariants:** Responsive pill labels (`1. Lines` | `2. Numbers` | `3. Layers`), `#ld-btn-pbn` kept first in `#ld-result-actions`, and `#pbn-btn-layers` placed beneath `#pbn-palette-list` so existing Step 1 & Step 2 above-the-fold checks remain untouched.
- **Consequences:** Seamless `Line Drawing → Paint-by-Numbers → Layer Simulator → Paint Mixer` workflow with zero horizontal overflow at `390×844`.

---

## ADR-05: Gemini REST Integration, `AQ.` Authorization Keys, Retired-Model Fallback & Cost Guardrails

- **Status:** Accepted (2026-12-30)
- **Context:** Earlier Art Studio notes documented bad UX with free-tier Gemini keys (`503` / `limit: 0`). For Step 3 we standardized on **one provider (`GEMINI_API_KEY`)** under a **Paid Tier 1** Google AI Studio project while avoiding heavy new Docker dependencies and keeping API spend safe.
- **Decision & Operational Findings:**
  1. **Direct `httpx` REST (no `google-genai` SDK needed):** Uses `httpx` (already installed) with the **`x-goog-api-key` header** (never putting keys in query URLs). This natively accepts Google AI Studio's newer service-account-bound **`AQ.` authorization keys** as well as legacy `AIza...` keys — do **not** add `AIza`-prefix validation regexes anywhere.
  2. **UK Billing & Prepayment Lessons (`artstudio-518321`):**
     - Importing an existing GCP project linked to an active UK (`GBP`) billing account (`artstudio-518321`) into Google AI Studio bypassed AI Studio's buggy mobile US address form.
     - Even on Tier 1, Google AI Studio requires a positive **prepayment credit balance** (minimum `$5` / `~£4–£5`) at `https://aistudio.google.com/projects` — otherwise image calls return **`HTTP 402` (`Your prepayment credits are depleted`)**.
  3. **Model Selection & Automatic `404` Fallback Chains:**
     - Google retired `models/gemini-2.5-pro` for newly created keys (`HTTP 404`). Live testing on the Paid Tier 1 key confirmed:
       - **Phase 1 Planner default:** **`gemini-3.1-pro-preview`** (`~24.7s`, >2× faster than `gemini-3.8-flash` at `~53.6s`) → automatic `404` fallback chain: `gemini-3.8-flash` → `gemini-pro-latest` → `gemini-flash-latest`.
       - **Phase 2 Standard peel default:** **`gemini-3.1-flash-image`** (`~7.3s`, `cc = 0.7392`, `~$0.20`/5-stage painting) and **Studio Pro peel:** **`gemini-3-pro-image-preview`** (`~11.0s`, `~$0.65`/painting) → automatic `404` fallback chain: `gemini-3-pro-image` → `gemini-3.1-flash-image` → `gemini-2.5-flash-image`.
  4. **Persistence, Auth, Quotas & `$0` Demo:**
     - Plans persist in SQLite (`painting_layer_plans`, Alembic revision `c8e2b41a9f04`) and aligned JPEGs live under `/app/data/layer_plans/{user_id}/` served strictly behind `get_current_user` + `SAFE_FILENAME_RE` (`404` cross-user isolation) with disk cleanup on plan or artwork delete.
     - Daily guardrail: `LAYER_SIM_DAILY_LIMIT=15` (`analyze` enforces `count >= limit`; rendering an already-created plan checks `count > limit` so the artist's Nth plan can still render).
     - Live progress streams over SSE (`POST /api/layer-plans/{id}/render-stream`).
     - Bundled pre-rendered **`London · Sunset Terrace`** demo (`GET /api/layer-plans/demo`, `assets/demos/layer_sim/`) works signed out at **`$0` API cost**.
- **Consequences:** Zero repeat API cost when revisiting saved paintings, resilience against Google preview-model slug retirements, and safe public demo access on `https://artstudio.cloud`.

---

## Related Files

- **Engine:** [backend/layer_simulator_engine.py](../../backend/layer_simulator_engine.py)
- **Routes:** [backend/routes/layer_plans.py](../../backend/routes/layer_plans.py)
- **Frontend:** [src/layerSimulator.js](../../src/layerSimulator.js)
- **Migration:** [alembic/versions/c8e2b41a9f04_add_painting_layer_plans.py](../../alembic/versions/c8e2b41a9f04_add_painting_layer_plans.py)
- **Tests:** [tests/test_layer_simulator.py](../../tests/test_layer_simulator.py), [tests/e2e_browser.mjs](../../tests/e2e_browser.mjs), [tests/e2e_mobile.mjs](../../tests/e2e_mobile.mjs)
