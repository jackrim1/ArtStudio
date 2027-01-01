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
     - **Strict Subtractive-Only & Pixel-Locked Structural Invariance:** Every Phase 0, Phase 1, and Phase 2 prompt (including `Stage 2`) enforces an in-place subtractive edit rule: each peel may **ONLY subtract** elements/strokes/details added in that stage and **simplify ONLY the space left behind by any removed object** into the continuous underlying plane (or quieten internal subdivisions strictly inside a kept mass's exact pixel boundary). Finished `subject_summary` text is framed as context-only and per-stage rules as *in-place subtractive boundaries* (never generative `"visual goal"` or `"big-brush re-composition"` prompts), preventing fabricated/relocated structures in `S2`/`S1` that would draw or paint wrong things requiring fixing in later layers.
     - **Strict Local-Colour & Frozen-Region Colour Lock (`NO UNNECESSARY COLOUR CHANGES`):** Every phase forbids shifting hue, value, saturation, or colour temperature into invented muted underpainting tones, and locks all non-active / already-blocked-in regions `100% PIXEL- AND COLOUR-IDENTICAL` so simplifying one region (e.g. `S3 → S2` Background) never re-tints untouched land, water, or figures.
- **Consequences:** `Stage N` is always the exact original artwork, and every earlier stage inherits authentic brushwork and continuous background planes underneath removed foreground strokes. Single-stage `re-peel` (`POST .../stages/{idx}/repeel`) lets the user refine one step (optionally cascading downward) without regenerating the entire plan.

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
