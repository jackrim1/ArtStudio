# Art Studio *(Colour Eye)*

A visual colour & value training studio for painters learning to translate drab, murky real-life photographs into a luminous, restrained plein-air oil style.

Built around a **vanilla ES-module HTML Canvas frontend** and a **FastAPI + SQLAlchemy 2.0 + Alembic + Pydantic v2 + Google OAuth** backend (`artstudio.cloud`).

---

## The Problem This Solves

Most colour-theory advice and LLM art critiques rely on abstract colour names (*"paint the grass celadon and the wall periwinkle"*), which is difficult for visual thinkers to internalise — and easily leads to chalky shadows or candy-coloured paintings.

Measuring real British impressionistic plein-air paintings (the bundled London street references) against real photographs shows why photos look drab and paintings feel airy:

1. **Cameras crush shadows to black:** Real photos often have `30–50%` dark shadow pixels, whereas the target London street paintings sit at only `~6–14%` dark and `~75–85%` luminous mid-tones.
2. **Quiet chromatic greys do the heavy lifting:** Roughly **~50%** of those paintings are very low-chroma greys that only *lean* subtly warm or cool — giving the main warm/cool light chord and tiny red-orange "sparks" something calm to sing against.
3. **Massing beats detail:** Simplifying noisy twigs, grass blades, and mottled stonework into clean shapes matters just as much as hue choices.

Rather than generating finished AI paintings *for* you, **Art Studio** trains **your own colour eye** by letting you simplify any photo into big painterly forms over a warm ground, colour them from a restrained style-derived palette, nudge values/chroma/temperature live in perceptual **OKLCH**, and check your work against both the photo and your reference paintings.

---

## Key Features

- **Style Anchor Extraction ([src/styleEngine.js](src/styleEngine.js)):** Reads real perceptual OKLab/OKLCH value splits, warm ground undertone, quiet-grey ratios, and chroma ceilings directly from your loaded reference paintings (bundled with two London street scenes; upload your own anytime).
- **Painterly Main-Form Simplification ([src/forms.js](src/forms.js), [src/semantics.js](src/semantics.js)):**
  - Edge-preserving OKLab smoothing + SLIC superpixels + Ward-weighted hierarchical merging (`6–40` forms via instant replay).
  - **In-browser semantic segmentation (`SegFormer` ADE20K via Transformers.js):** Keeps walls, grass, trees, and sky separated even when camera shadows are crushed pitch-black (runs locally in the browser, zero API keys).
  - **1-click `Merge` & 1-stroke `Split`** tools for manual shape adjustments.
- **Perceptual OKLCH Colour & Value Workbench ([src/color.js](src/color.js)):**
  - Starts **blank on a warm ground**, with a **Photo Fade** slider (`0–100%`, or hold **`Space`** to peek).
  - Safe **Area-first Select Mode** (clicking a form never accidentally paints it) + explicit **Colour-first Paint Mode** with an active banner and `Esc` deselect.
  - **18-hexagon Base Palette** driven by **Time of Year**, **Colour of Light**, and **Sky / Overcast**, plus **18+ interlocking `Your Mixes` honeycomb wells** (auto-captures adjusted colours in-place per form) and a **2D OKLCH Picker & A↔B Perceptual Swatch Blender**.
  - **1–9 Artist Value Ruler** comparing each form's original photo value (flagging crushed darks) against your chosen value, live **Value / Chroma / Cool↔Warm / Hue** sliders, **Side-by-Side** view, and true perceptual **Squint B&W (`G`)**.
- **Live Local Studio Guide & 5-Check Critique ([src/studioGuide.js](src/studioGuide.js)):**
  - Zero-API, area-weighted real-time coaching (`Shadow Lift`, `Quiet Grey Balance`, `Edge Separation` via shared-border adjacency, `Warm / Cool Split`, `Dark Anchor & Spark`).
  - Hovering any cue or critique item spotlights the exact shape(s) directly on your canvas and shows inline swatch comparisons.
- **Artworks 3-Step Painting Breakdown (`1. Line Drawing` → `2. Paint-by-Numbers` → `3. Layer Simulator`):**
  - **1. Line Drawing ([backend/line_drawing_engine.py](backend/line_drawing_engine.py), [src/lineDrawing.js](src/lineDrawing.js)):** Local ONNX Runtime CPU line extractor with edge sensitivity, shape focus, thin lines, optional subject isolation, compare/overlay modes, and artwork saving.
  - **2. Paint-by-Numbers ([backend/pbn_engine.py](backend/pbn_engine.py), [src/paintByNumbers.js](src/paintByNumbers.js)):** Borderless perceptual OKLab colour masses (`4–30` colours) using a 3-ring Painter's Colour Wheel + Ward RAG, cross-hover inspection, colour isolation stepper, client-side swatch merge/hide, and printable PNG sheets.
  - **3. Layer Simulator ([backend/layer_simulator_engine.py](backend/layer_simulator_engine.py), [src/layerSimulator.js](src/layerSimulator.js)):** Two-Phase Gemini Vision master-painter strategist (`gemini-3.1-pro-preview`) + geometry-locked reverse image-editing peel chain (`Standard`: `gemini-3.1-flash-image` / `Studio Pro`: `gemini-3-pro-image-preview`, aspect-ratio padding + OpenCV `findTransformECC` `< 0.5 px` lock + automatic `404` model fallback), live SSE progress, editable Stage Plan checkpoint, filmstrip with drying dividers, 4 canvas modes (`Stage View`, `Split Wipe`, OKLab `ΔE` `New Paint` spotlight, `0–80%` `Line Overlay`), 1-click **`Mix in Shed →`** handoff into Paint Mixer, and a bundled **`$0` `London · Sunset Terrace` pre-rendered demo** (`assets/demos/layer_sim/`).
- **Automated Oil Paint Mixer *(Beta)* ([backend/mixer_engine.py](backend/mixer_engine.py), [src/paintMixer.js](src/paintMixer.js), [src/mixerIsometric.js](src/mixerIsometric.js)):**
  - Vectorized 31-band (400–700 nm) **Kubelka-Munk + Saunderson** + **CIEDE2000** + **SciPy SLSQP** pigment recipe solver with reference photo sampling, OKLCH sliders, and gravimetric / tinting / spectral calibration with 1-click rollback.
  - **Virtual Shed Bench (3D):** Offline-vendored **Three.js** orthographic CAD model of the full 6-channel syringe dispenser (`2020` frame, `TR8×2` leadscrews, `F8-16M` thrust bearings, `BIGTREETECH Manta M8P + CB1 + TMC2209`, `24 V` brick, `0.01 g` pocket scale, `STOP6` arm switch) with live step-through dispensing, 7-step exploded **Assembly Helper**, **Troubleshooting Spotlight**, and click-to-inspect **Part Inspector**.
  - **Zero-Port-Forwarding Shed Hardware Bridge ([hardware/shed_agent.py](hardware/shed_agent.py)):** Outbound HTTPS shed daemon (`--simulate` or `--moonraker`) plus starter Klipper config ([hardware/klipper/printer.cfg.example](hardware/klipper/printer.cfg.example)).
- **Google Sign-In, Autosave & `My Works` Gallery ([backend/](backend/), [src/api.js](src/api.js)):**
  - Google OAuth 2.0 login with signed `HttpOnly` cookie sessions.
  - Debounced autosave (`1.1s`) storing study state, custom mixes, merges/splits, uploaded photos, and clean canvas PNG thumbnails.
  - Visual **My Works** gallery to reopen, **Duplicate** (great for trying Winter vs. Autumn on the same photo), or delete studies.

---

## Architecture & Folder Layout

FastAPI serves both the JSON/OAuth API (`/api/*`, `/auth/*`) and the vanilla JS frontend on a single origin (`http://localhost:8000`) — no JS build step or CORS configuration needed.

```text
├── pyproject.toml           # Python dependencies & pytest config (Gemfile equivalent)
├── .env.example             # OAuth & DB environment template
├── alembic.ini              # Migration config
├── alembic/                 # Versioned SQLAlchemy migrations (db/migrate equivalent)
├── backend/
│   ├── main.py              # FastAPI app, SessionMiddleware, routers, JS cache-bust & static mount
│   ├── config.py            # Typed pydantic-settings config + relative SQLite resolver
│   ├── db.py                # SQLAlchemy 2.0 engine & per-request get_db dependency
│   ├── models.py            # User, Study, Artwork, LineDrawing, PaintingLayerPlan & Mixer ORM models
│   ├── schemas.py           # Pydantic v2 request/response DTOs
│   ├── auth.py              # Google OAuth 2.0 (Authlib) + get_current_user dependency
│   ├── line_drawing_engine.py   # Local ONNX Runtime CPU line extractor
│   ├── pbn_engine.py            # 3-ring OKLab gamut-wheel + Ward RAG Paint-by-Numbers engine
│   ├── layer_simulator_engine.py # Gemini VLM strategist + ECC-locked reverse-peel engine
│   ├── mixer_engine.py      # 31-band Kubelka-Munk + Saunderson + CIEDE2000 SLSQP solver
│   ├── mixer_hardware.py    # Virtual Shed Simulator, Moonraker & Shed Agent adapters
│   └── routes/
│       ├── studies.py       # Studies CRUD + Duplicate + thumbnail lifecycle
│       ├── artworks.py      # Artworks CRUD + nested Line Drawing / Layer Plan cleanup
│       ├── line_drawings.py # Line drawing generation endpoint
│       ├── paint_by_numbers.py # Paint-by-Numbers generation endpoint
│       ├── layer_plans.py   # Layer Simulator demo, analyze, edit, SSE render, re-peel & delete
│       ├── mixer.py         # Paint Mixer recipes, calibrations, simulator & agent API
│       └── uploads.py       # Magic-byte image uploads, custom styles & owner-only media
├── hardware/
│   ├── shed_agent.py        # Outbound HTTPS shed bridge (--simulate / --moonraker)
│   └── klipper/             # Starter Manta M8P V2.0 + TMC2209 printer.cfg.example
├── tests/                   # pytest suite + desktop/mobile Playwright E2E scripts
├── docs/
│   ├── DESIGN_DECISIONS.md  # Artistic problem, trade-offs & studio history
│   ├── layer_simulator/     # Layer Simulator ADRs, POC measurements & Gemini ops notes
│   └── paint_mixer/         # Paint Mixer design history + v1 hardware/software specs
├── AGENTS.md                # Quick-start guide & guardrails for future LLMs / AI agents
├── index.html               # Single-page studio shell
├── styles.css               # Studio-neutral dark-mid grey theme & honeycomb hex palette
├── assets/                  # Bundled samples, paintings, layer demo & vendored Three.js module
└── src/
    ├── app.js               # Studio state, canvas rendering, mixer, autosave & UI wiring
    ├── api.js               # Thin Fetch wrapper for FastAPI routes
    ├── color.js             # OKLab/OKLCH math, gamut mapping & Warm↔Cool axis
    ├── styleEngine.js       # Reference painting extractor & Season/Light/Overcast palette
    ├── forms.js             # Bilateral smooth, SLIC, Ward RAG, adjacency & 1-stroke split
    ├── semantics.js         # Lazy in-browser SegFormer (ADE20K) semantic class mapper
    ├── studioGuide.js       # Local dynamic guide & 5-check painter critique engine
    ├── lineDrawing.js       # Step 1 Line Drawing controller + artwork step switcher
    ├── paintByNumbers.js    # Step 2 Paint-by-Numbers interactive controller
    ├── layerSimulator.js    # Step 3 Layered Painting Simulator easel controller
    ├── paintMixer.js        # Paint Mixer (Beta) & Virtual Shed Bench controller
    └── mixerIsometric.js    # Three.js orthographic CAD 3D machine, assembly & fault view
```

---

## Quick Start

### 1. Install & Migrate
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
alembic upgrade head
```

### 2. Configure Google OAuth *(optional — the studio works unsigned-in without cloud save)*
```bash
cp .env.example .env
```
In [Google Cloud Console → Auth Platform](https://console.cloud.google.com/auth/overview):
1. Configure **Branding & Audience** (`External`; add your Gmail under **Test users** while in Testing mode).
2. Create an **OAuth 2.0 Client ID** (`Web application`):
   - **Authorised JavaScript origins:** `http://localhost:8000` (and `https://artstudio.cloud` for production)
   - **Authorised redirect URIs:** `http://localhost:8000/auth/google/callback` (and `https://artstudio.cloud/auth/google/callback`)
3. Paste `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and a random `SESSION_SECRET` (`python3 -c "import secrets; print(secrets.token_urlsafe(32))"`) into `.env`.

### 2b. Configure `GEMINI_API_KEY` *(optional — required only for live Step 3 Layer Simulator generation)*
- Without a key, signed-out and signed-in users can still scrub the bundled **`$0` `London · Sunset Terrace`** demo in **Artworks → London · Sunset Terrace → 3. Layers**.
- For live generation on your own paintings, create a **Paid Tier 1** key in Google AI Studio (`https://aistudio.google.com/apikey`), ensure the project has a positive prepayment credit balance (`https://aistudio.google.com/projects`, otherwise image calls return `HTTP 402`), and set `GEMINI_API_KEY=...` in `.env` (both newer `AQ.` authorization keys and legacy `AIza...` keys are supported).
- Optional overrides: `GEMINI_PLANNER_MODEL` (default `gemini-3.1-pro-preview`), `GEMINI_IMAGE_FAST_MODEL` (default `gemini-3.1-flash-image`), `GEMINI_IMAGE_PRO_MODEL` (default `gemini-3-pro-image-preview`), and `LAYER_SIM_DAILY_LIMIT` (default `15`).

### 3. Run Locally
```bash
source .venv/bin/activate
uvicorn backend.main:app --reload --reload-dir backend --port 8000
```
- Studio UI: **http://localhost:8000** *(use `localhost`, not `127.0.0.1`, so OAuth session cookies match)*
- Interactive OpenAPI docs: **http://localhost:8000/docs**

### 4. Run Tests
```bash
source .venv/bin/activate
pytest -v
```

---

## Deployment (Fly.io)

Hosted on **Fly.io** (`artstudio-cloud` in `lhr` / London) with a persistent 1 GB volume at `/app/data` for SQLite + uploaded media and scale-to-zero (`min_machines_running = 0`).

- **Deploy updates:**
  ```bash
  fly deploy --ha=false --remote-only
  ```
  > Always pass `--ha=false` so Fly keeps **1 machine** attached to the single SQLite volume (`artstudio_data`).
- **Configured Fly secrets** (`fly secrets set`): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET`, and `GEMINI_API_KEY` *(optional model overrides: `GEMINI_PLANNER_MODEL`, `GEMINI_IMAGE_FAST_MODEL`, `GEMINI_IMAGE_PRO_MODEL`)*.
- **Startup script ([start.sh](start.sh)):** Ensures `/app/data/uploads`, `/app/data/thumbnails`, `/app/data/line_drawings`, and `/app/data/layer_plans` exist, runs `alembic upgrade head`, and starts `uvicorn` with `--proxy-headers --forwarded-allow-ips="*"` behind Fly's TLS proxy.

---

## Further Reading

- **[docs/DESIGN_DECISIONS.md](docs/DESIGN_DECISIONS.md)** — Detailed record of the artistic origin, deliberate non-goals, colour science, segmentation evolution, UX lessons, and backend decisions.
- **[docs/layer_simulator/DESIGN_DECISIONS.md](docs/layer_simulator/DESIGN_DECISIONS.md)** — Layered Painting Simulator ADRs (reverse-peel chain vs. forward gen, aspect-ratio padding + OpenCV ECC lock, OKLab `ΔE` diff, `AQ.` key / `402` prepayment / `404` model-retirement fallback notes).
- **[docs/paint_mixer/DESIGN_DECISIONS.md](docs/paint_mixer/DESIGN_DECISIONS.md)** — Paint Mixer (Beta) project history, zero-solder hardware trade-offs, Kubelka-Munk solver, and 3D Virtual Shed Bench engineering notes (alongside the v1 [requirements](docs/paint_mixer/v1_requirements.md), [build & sourcing guide](docs/paint_mixer/v1_build_and_sourcing_guide.md), and [control interface spec](docs/paint_mixer/v1_control_interface_spec.md)).
- **[AGENTS.md](AGENTS.md)** — Concise codebase contract and invariants for future LLM sessions.
