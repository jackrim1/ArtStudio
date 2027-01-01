# AGENTS.md — Guide for AI Assistants & Future Contributors

Read **[docs/DESIGN_DECISIONS.md](docs/DESIGN_DECISIONS.md)** before making architectural changes. This file captures the codebase contract, commands, and guardrails so you can work quickly without breaking core invariants.

## Project Summary
**Art Studio** (originally prototyped as *Colour Eye*, domain `artstudio.cloud`) is a visual colour-eye training app for oil painters:
- **Frontend:** Zero-build vanilla ES modules (`index.html`, `styles.css`, `src/*.js`) rendered on HTML Canvas 2D. Keep it build-free unless explicitly asked to migrate to a framework.
- **Backend:** FastAPI + SQLAlchemy 2.0 + Alembic + Pydantic v2 + Authlib (Google OAuth 2.0) + SQLite (`backend/`).

## Commands
Run from the repo root (`/Users/j/code/colour-eye`):
- **Start app (dev):** `.venv/bin/uvicorn backend.main:app --reload --reload-dir backend --port 8000`
- **Run backend tests:** `.venv/bin/pytest -v` *(automatically excludes `live_gemini` via `pyproject.toml`)*
- **Manual-only live Gemini Layer Simulator eval (NEVER run on deployments or routine checks unless explicitly asked by the user; saves contact sheets to `data/eval_runs/`):** `.venv/bin/pytest tests/test_layer_sim_live_eval.py -m live_gemini --run-live-gemini -v -s --tb=short`
- **Run migrations:** `.venv/bin/alembic upgrade head`
- **Create migration after changing `backend/models.py`:** `.venv/bin/alembic revision --autogenerate -m "describe change"`
- **JS syntax check:** `node --check src/color.js src/styleEngine.js src/semantics.js src/forms.js src/studioGuide.js src/api.js src/lineDrawing.js src/paintByNumbers.js src/layerSimulator.js src/mixerIsometric.js src/mixerOption3Carousel.js src/paintMixer.js src/app.js`
- **Desktop / mobile E2E (Playwright):** `NODE_PATH=/Users/j/code/fourwords/node_modules node tests/e2e_browser.mjs --url http://localhost:8000` and `NODE_PATH=/Users/j/code/fourwords/node_modules node tests/e2e_mobile.mjs --url http://localhost:8000`
- **Deploy to Fly.io (`artstudio.cloud`):** `fly deploy --ha=false --remote-only` *(always keep `--ha=false` so SQLite stays on a single machine + `artstudio_data` volume)*

## Core Invariants (Do Not Break)
1. **Perceptual OKLab/OKLCH only for colour & value math:** Never replace `src/color.js` value/grayscale/blending math with naive RGB or HSL — HSL lightness misleads painters.
2. **Safe Select Mode vs. Explicit Paint Mode:** Clicking a form on the canvas in default mode must ONLY select/inspect it and never accidentally colour it. Paint Mode (`state.brushSwatchId`) must always display the top mode banner and clear cleanly on re-clicking the swatch or pressing `Esc`.
3. **Deterministic form keys for saved studies:** `Study.state_json.formFills` maps stable form keys (`rootId` / `rootId_sN`) to colours. Changing segmentation parameters (`WORK_MAX_DIM`, SLIC seed count, merge weights) can shift form keys for previously saved studies — treat segmentation tuning carefully.
4. **Strict per-user ownership & media security:** Every `/api/studies/*`, `/api/styles/*`, `/api/artworks/*`, `/api/layer-plans/*` (except public `/status` & `/demo`), `/api/uploads/*`, and `/api/media/*` endpoint must require `get_current_user` and filter by `user.id` (returning `404` for other users' resources). Always validate uploaded image magic bytes, enforce `SAFE_FILENAME_RE`, unlink superseded files on update/delete, and never serve `data/` directly as unauthenticated `StaticFiles`.
5. **Never commit secrets or user data:** `.env` and `data/` are git-ignored; never log or print `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET`, or `GEMINI_API_KEY` (send Gemini keys via `x-goog-api-key` header, never URL query strings). Do **not** add `AIza`-only prefix validators — Google AI Studio issues service-account-bound `AQ.` authorization keys.
6. **Respect scope boundaries:** Keep **Photos (Art Tutor)** free of AI paint-overs so it trains manual eye judgement. Finished-artwork breakdown (**Artworks → Step 1 Line Drawing → Step 2 Paint-by-Numbers → Step 3 Layer Simulator**) and **Paint Mixer *(Beta)*** are first-class opt-in modules — see [docs/layer_simulator/DESIGN_DECISIONS.md](docs/layer_simulator/DESIGN_DECISIONS.md) and [docs/paint_mixer/DESIGN_DECISIONS.md](docs/paint_mixer/DESIGN_DECISIONS.md).

## File Ownership Map
- `src/color.js` — OKLab/OKLCH conversions, gamut mapping, Warm↔Cool shift, 1–9 value scale.
- `src/styleEngine.js` — Style reference pixel profiler + 18-swatch Season/Light/Overcast palette engine.
- `src/semantics.js` — Lazy in-browser SegFormer ADE20K runner (`@huggingface/transformers` via CDN) → 8 painterly classes.
- `src/forms.js` — Edge-preserving bilateral smooth, SLIC, Ward RAG hierarchy with semantic barriers, adjacency tracking, and 1-stroke cut splitting.
- `src/studioGuide.js` — Local area-weighted 5-check painter critique & stage-aware next-step cue.
- `src/api.js` — Fetch wrapper for FastAPI routes (degrades gracefully if backend is absent).
- `src/app.js` — Main UI controller, canvas renderer, hexagon palette + `Your Mixes`, 2D OKLCH mixer, debounced autosave, `My Works` modal.
- `src/lineDrawing.js`, `src/paintByNumbers.js`, `src/layerSimulator.js` — Artworks 3-step breakdown controllers (Line Drawing extractor, Paint-by-Numbers interactive masses, and Step 3 Layered Painting Simulator with Stage View / Split Wipe / OKLab `ΔE` New Paint / Line Overlay / `Mix in Shed →` handoff).
- `backend/line_drawing_engine.py`, `backend/pbn_engine.py`, `backend/pbn_common.py`, `backend/layer_simulator_engine.py`, `backend/routes/artworks.py`, `backend/routes/line_drawings.py`, `backend/routes/paint_by_numbers.py`, `backend/routes/layer_plans.py` — ONNX line extractor, 3-ring OKLab gamut-wheel PBN engine, and Two-Phase Gemini Vision strategist + aspect-ratio padded / OpenCV ECC-locked reverse-peel engine (with `404` model-retirement fallback and `$0` demo at `assets/demos/layer_sim/`).
- `src/paintMixer.js`, `src/mixerIsometric.js`, `src/mixerOption3Carousel.js` — Automated oil paint mixer tab, Kubelka-Munk recipe preview, 1:1 mm high-def v1 linear 6-channel CAD & plunger-drive inspector (`v1 Linear Bench (3D)` upgraded for **`30 cc` `CH1` + `5× 10 cc` industrial zero-draft paste barrels**, double-lip `SmoothFlow` wiper pistons, `400 mm` uprights, `95°` lane-safe gates, `0.45 mm` prime/retract, cutaway X-ray, and `1.2 mm` slop simulator) + deferred v2 rotating drum carousel (`v2 Drum Concept (3D)`), Virtual Shed Bench simulator, barrel-preset rack & calibration UI.
- `backend/mixer_engine.py`, `backend/mixer_hardware.py`, `backend/routes/mixer.py` — NumPy/SciPy Kubelka-Munk + CIEDE2000 solver, virtual shed simulator, calibration fitters, and outbound Shed Agent protocol (`/api/mixer/*`).
- `hardware/shed_agent.py`, `hardware/klipper/printer.cfg.example` — Standalone shed CB1 outbound agent (`--simulate` & Moonraker) + Manta M8P V2.0 Klipper config template.
- `backend/config.py`, `backend/db.py`, `backend/models.py`, `backend/schemas.py`, `backend/auth.py`, `backend/routes/*.py`, `backend/main.py` — FastAPI CRUD + Google OAuth backend.
