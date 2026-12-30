# Design Decisions & Project History

This document records *why* Art Studio (initially prototyped as *Colour Eye*) is designed the way it is — the artistic problem we set out to solve, the experiments that didn't work, the deliberate scope boundaries, and the engineering choices behind each module. It is written for both our future selves and any LLM helping evolve the codebase.

---

## 1. The Origin & Artistic Problem

The project began from a frustration with trying to learn a specific painterly oil style (contemporary British impressionistic plein-air London street paintings) from a text conversation with an LLM:

- **Visual thinkers can't learn colour from prose:** Reading *"paint the grass celadon/mint, the walls buff-apricot, and the shadows cornflower"* doesn't train your eye because you can't see how neighbouring hues and values react on the canvas.
- **LLMs get fooled by simultaneous contrast & over-generalise recipes:** When we measured the actual pixels of the original reference paintings vs. reference photos, several important truths emerged:
  1. **Value compression is the #1 transformation:** The reference park photo had **49% dark pixels (`<30` luminance)** with crushed near-black shadows (`p5 = 7.3`), while the paintings had only **6–15% dark pixels** and **70–89% mid-tones**.
  2. **Neutrals are *not* banished — quiet chromatic greys do ~50% of the work:** Roughly half of the London street paintings sit at very low chroma (subtly leaning warm or cool). Pushing every surface into distinct pastel hues produces "candy soup" instead of luminous atmosphere.
  3. **Simultaneous contrast deceives the eye:** Sunlit park grass looked "cool mint" next to a salmon-pink path, yet pixel analysis showed it was the exact same warm yellow-green hue as the photo — just desaturated and slightly lifted.
  4. **A warm buff/peach ground ("the glue")** physically peeks through around edges and brushwork in all the references, unifying cool blues and greens.
  5. **The looser London street oil paintings** (broken colour, atmospheric dry-brushed canopies, restrained 2–3 hue chords) were the true target aesthetic, rather than flatter graphic/gouache colour-blocking.

---

## 2. Core Product Direction & Deliberate Non-Goals

We evaluated four architectures (Swatch-Pin Coach, AI Paint-Over → Deconstruct, Interactive Colour-Blocking Maquette, and 4-Stage Walkthrough) and deliberately chose **Option 3: an Interactive Main-Forms Colour-Blocking Maquette** as a **training aid for the artist's own colour eye**.

### Explicit Non-Goals (Guard Against Scope Creep)
- **No physical oil-paint tube mixing / Mixbox / paint inventory:** Explicitly ruled out as scope creep; the app trains visual hue/value/chroma/temperature judgement, not pigment-ratio arithmetic.
- **No Midjourney / img2img finished AI paint-overs:** Generating finished paintings makes the user passive; actively placing and adjusting colours on simplified forms builds real intuition.
- **No freehand brush simulation, textures, or layer stacks:** Flat simplified forms + a **Photo Fade** slider (`0–100%`) keep the study fast, clean, and comparable to 5-minute studio gouache/oil value thumbnails.
- **Forms start blank on the warm ground:** Auto-filling forms gives away the exercise; starting blank over the warm ground forces deliberate colour choices from the first click.

---

## 3. Key Technical Decisions & Why We Made Them

### A. Perceptual OKLab / OKLCH Everywhere (`src/color.js`)
- **Decision:** All value checks, grayscale squint views, palette generation, swatch blending, and colour sliders run in Björn Ottosson's **OKLab / OKLCH** space with binary-search hue-preserving sRGB gamut mapping.
- **Why:** RGB and HSL distort perceived brightness (pure yellow and pure blue share `50%` HSL lightness while having vastly different visual values). In OKLCH, `L` maps cleanly to the 1–9 artist value scale, and nudging chroma or temperature never silently corrupts value.
- **Painter's `Cool ↔ Warm` Shift:** Rather than relying solely on a hue wheel (which does nothing on neutral grey), `nudgeOklch` shifts OKLab `(a, b)` along the **55° warm ochre ↔ 235° cool cobalt** axis at constant `L`. Sliding *Warmer* or *Cooler* turns even a pure neutral grey into warm buff or cool slate, mirroring how painters warm or cool a palette pile.

### B. From Pure Pixel Segmentation → Semantic Barriers + 1-Stroke Split (`src/forms.js`, `src/semantics.js`)
- **Iteration 1 (Pure OKLab SLIC + RAG):** Initially, naive size weighting allowed two large regions to merge while 0.1% specks survived. Switching to **Ward's minimum-variance area factor** `(nu * nv) / (nu + nv)` plus strong OKLab chroma weighting (`6.0 * (dA² + dB²)`) fixed speck confetti and separated warm roofs from stone walls.
- **The Real-World Failure:** On `church-winter-sun.jpg`, the camera crushed the shaded tower wall, dark bushes, right yew tree, and foreground shadowed grass into nearly identical near-black pixels (`#1e201b`). Pure colour segmentation inevitably fused the vertical stone wall into the horizontal lawn.
- **Decision — In-Browser Semantic Barriers (`SegFormer` ADE20K via Transformers.js):**
  - Runs `Xenova/segformer-b0-finetuned-ade-512-512` lazily in the browser (cached after first download, zero API key, graceful offline fallback).
  - Maps ADE20K's 150 classes into 8 painterly groups (`sky`, `architecture`, `grass`, `foliage`, `ground`, `stone`, `water`, `figure`).
  - **Hybrid edge sharpness trick:** Raw SegFormer masks are 128×128 upscaled (soft edges). Instead of using raw masks directly, we snap SLIC superpixels to sharp OKLab image edges *while splitting any superpixel that straddles a semantic boundary*, then apply a strong RAG merge penalty (`18×–34×`) across different semantic classes (and a `0.22×` discount between `sky` patches broken by bare winter twigs).
  - Result: crisp architectural silhouettes *plus* guaranteed wall-vs-grass-vs-tree separation and automatic readable labels (`Building · Shaded wall`, `Grass / Lawn`, `Sky`).
- **Escape Hatch (`Merge`, `Split`, `6–40` Main Forms):** The full RAG merge tree is cached once per photo so scrubbing `Main forms` (`6–40`) replays in `< 20ms`. Users can also click-to-**Merge** two shapes or drag a 1-stroke **Split** cut line across any form (rasterised as a BFS connected-components barrier).

### C. Removing the Optional Gemini API Coach → Local Over-the-Shoulder Studio Guide (`src/studioGuide.js`)
- **What happened:** We originally included an optional Gemini REST API "Art Coach" panel. In practice, Google AI Studio free-tier keys hit frequent `503` high-demand errors and misleading `limit: 0` quota errors, creating friction the user didn't want to debug.
- **Decision:** Removed the external LLM API dependency completely and built a **100% deterministic, local Studio Guide & 5-Check Critique** engine in pure OKLab math.
- **Why this actually works better for teaching:**
  - Always instant, zero latency, zero quota issues.
  - Empathises with how a real art teacher works at an easel: gives **one calm stage-aware next step** (`Sky → Lift Shadow → Lit Plane → Supporting Masses → Tuning → Squint Test`) instead of a wall of instructions, and **never relies on fragile form numbers** (hovering any cue or critique check spotlights the exact shape(s) in warm gold directly on the canvas and shows inline visual swatches).
  - Runs **5 real-time area-weighted checks** comparing the user's study against both the photo and the reference style (`Shadow Lift`, `Quiet Grey Balance`, `Edge Separation` using shared-border adjacency `>= 10px`, `Warm / Cool Split`, and `Dark Anchor & Spark`).
  - Explicitly tested and scaled for **6–40+ split forms** (adaptive area cutoffs + advancing Steps 1–3 after blocking in the *main* Sky/Shadow/Lit mass so fragmented shadows don't trap the guide).

### D. Key Studio UX Lessons & Iterations
1. **Studio-neutral dark-mid grey UI (`#1f2023` / `#27282c`):** Pure white or pitch-black chrome distorts colour perception through simultaneous contrast.
2. **Eliminating accidental colouring (Select Mode vs. Paint Mode):** Initially, clicking a palette swatch left it sticky on the cursor, causing users to accidentally paint the next form they clicked just to inspect. We cleanly split the interaction:
   - **Area-first (default):** Clicking a form *only* selects/inspects it; clicking a swatch colours *only* that selected form without sticking.
   - **Colour-first (explicit):** With no form selected (or double-clicking a swatch), an unmistakable blue top banner (`Painting with [■]`) and crosshair cursor engage; clicking the active swatch again or pressing `Esc` disarms it cleanly.
3. **Slim Honeycomb Hexagon Palette + `Your Mixes` + 2D OKLCH Mixer:**
   - Replaced tall labelled swatch rectangles with compact SVG **hexagons** (`18` Base Palette hexes + `18` interlocking spare `Your Mixes` wells expanding up to `36`) + a single hover readout bar, allowing both the full Palette and the full Selected Form inspector (with all 4 sliders) to fit on screen without scrolling.
   - Slider edits auto-capture into `Your Mixes` (updating a shape's own mix well in-place and skipping `< 0.022` OKLab duplicates so tweaking doesn't spam wells).
   - Added a **Mix New Colour** popover combining a **2D Value × Chroma perceptual OKLCH plane** (with a dashed `← quiet grey` zone guide) and an **A ↔ B perceptual OKLab two-swatch blender**.
4. **Collapsible persisted sidebar sections:** All 5 left/right sidebar sections collapse cleanly with state saved per section in `localStorage`.

### E. Backend & Persistence Architecture (`backend/`)
- **Why FastAPI + SQLAlchemy 2.0 + Alembic + Pydantic v2:** Chosen specifically because the author is an experienced Rails developer wanting hands-on, industry-relevant modern Python backend skills without Django's monolithic overhead for a canvas SPA.
- **Single-origin serving:** FastAPI serves both the API/OAuth endpoints and the vanilla JS frontend on port `8000` (eliminating CORS setup and keeping development to a single command).
- **Minimal 3-table schema (`users`, `studies`, `style_references`):**
  - `studies.state_json` stores `formFills`, `customMixes`, `customMerges`, `customSplits`, and `nextMixNum`.
  - When restoring a saved study with `use_semantics = true`, the frontend ensures the semantic map is loaded before building the hierarchy so form keys align 1:1 with the saved fills.
  - Uploaded photos and generated 260px PNG canvas thumbnails live on disk under `data/` (git-ignored) and are served through `/api/media/{bucket}/{filename}` behind `get_current_user` ownership checks + strict filename regex + image magic-byte verification.
- **Relative SQLite path resolution:** `Settings.resolved_database_url` resolves `sqlite:///./...` relative to `ROOT_DIR` rather than process CWD so `uvicorn` works cleanly from any working directory.
- **Autosave:** Debounced `1.1s` autosave (`POST /api/studies` on first edit, `PUT /api/studies/{id}` thereafter) paired with a **`Duplicate`** action in **My Works** so users can safely branch experiments into different seasons/lighting without overwriting an earlier study.

### F. Evolution to a Multi-Tool Studio (Artworks 3-Step Pipeline & Paint Mixer Beta)
The original MVP kept AI generation and physical paint mixing strictly out of scope so the **Photos (Art Tutor)** exercise stayed focused. Once that core loop matured and deployed to `artstudio.cloud`, two separate opt-in workflows were added without altering the manual photo-study experience:
- **Artworks 3-Step Breakdown (`1. Line Drawing` → `2. Paint-by-Numbers` → `3. Layer Simulator`):** Helps painters dissect *finished artworks* into construction lines (local ONNX Runtime CPU engine), vibrant perceptual colour masses (3-ring OKLab gamut-wheel + Ward RAG), and realistic oil-painting layer progressions (Two-Phase Gemini Vision strategist + geometry-locked reverse peel chain, saved permanently with a bundled `$0` demo). Full ADRs live in **[docs/layer_simulator/DESIGN_DECISIONS.md](layer_simulator/DESIGN_DECISIONS.md)**.
- **Paint Mixer *(Beta)* (`#/mixer`):** Integrates the automated 6-syringe oil paint dispenser (31-band Kubelka-Munk + Saunderson + CIEDE2000 solver, offline-vendored Three.js Virtual Shed Bench, and outbound Shed Agent) so colour chips from the Layer Simulator link straight to syringe ratios. Full ADRs live in **[docs/paint_mixer/DESIGN_DECISIONS.md](paint_mixer/DESIGN_DECISIONS.md)**.

---

## 4. Deployment Status & Future Considerations

- **Live on Fly.io (`https://artstudio.cloud`):** Deployed single-machine (`--ha=false --remote-only`, `lhr` region) with SQLite + user media on the persistent `artstudio_data` volume (`/app/data`), Google OAuth Sign-In, and Paid Tier 1 `GEMINI_API_KEY` active for Step 3 Layer Simulator.
- **Future considerations:**
  - **UX rationalisation pass:** Revisit panel density once real studio sessions show which controls are used most vs. least.
  - **Multi-node scaling (if ever needed):** Swap `DATABASE_URL` to PostgreSQL and media storage from `/app/data` to Cloudflare R2 / S3 before removing `--ha=false`.
  - **Paint Mixer v2:** Single-blob motorised convergence once the v1 waiting-palette hardware build is proven.
