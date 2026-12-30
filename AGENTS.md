# AGENTS.md — Guide for AI Assistants & Future Contributors

Read **[docs/DESIGN_DECISIONS.md](docs/DESIGN_DECISIONS.md)** before making architectural changes. This file captures the codebase contract, commands, and guardrails so you can work quickly without breaking core invariants.

## Project Summary
**Art Studio** (originally prototyped as *Colour Eye*, domain `artstudio.cloud`) is a visual colour-eye training app for oil painters:
- **Frontend:** Zero-build vanilla ES modules (`index.html`, `styles.css`, `src/*.js`) rendered on HTML Canvas 2D. Keep it build-free unless explicitly asked to migrate to a framework.
- **Backend:** FastAPI + SQLAlchemy 2.0 + Alembic + Pydantic v2 + Authlib (Google OAuth 2.0) + SQLite (`backend/`).

## Commands
Run from the repo root (`/Users/j/code/colour-eye`):
- **Start app (dev):** `.venv/bin/uvicorn backend.main:app --reload --reload-dir backend --port 8000`
- **Run backend tests:** `.venv/bin/pytest -v`
- **Run migrations:** `.venv/bin/alembic upgrade head`
- **Create migration after changing `backend/models.py`:** `.venv/bin/alembic revision --autogenerate -m "describe change"`
- **JS syntax check:** `node --check src/color.js src/styleEngine.js src/semantics.js src/forms.js src/studioGuide.js src/api.js src/mixerIsometric.js src/paintMixer.js src/app.js`
- **Deploy to Fly.io (`artstudio.cloud`):** `fly deploy --ha=false --remote-only` *(always keep `--ha=false` so SQLite stays on a single machine + `artstudio_data` volume)*

## Core Invariants (Do Not Break)
1. **Perceptual OKLab/OKLCH only for colour & value math:** Never replace `src/color.js` value/grayscale/blending math with naive RGB or HSL — HSL lightness misleads painters.
2. **Safe Select Mode vs. Explicit Paint Mode:** Clicking a form on the canvas in default mode must ONLY select/inspect it and never accidentally colour it. Paint Mode (`state.brushSwatchId`) must always display the top mode banner and clear cleanly on re-clicking the swatch or pressing `Esc`.
3. **Deterministic form keys for saved studies:** `Study.state_json.formFills` maps stable form keys (`rootId` / `rootId_sN`) to colours. Changing segmentation parameters (`WORK_MAX_DIM`, SLIC seed count, merge weights) can shift form keys for previously saved studies — treat segmentation tuning carefully.
4. **Strict per-user ownership & media security:** Every `/api/studies/*`, `/api/styles/*`, `/api/uploads/*`, and `/api/media/*` endpoint must require `get_current_user` and filter by `user.id` (returning `404` for other users' resources). Always validate uploaded image magic bytes and never serve `data/` directly as unauthenticated `StaticFiles`.
5. **Never commit secrets or user data:** `.env` and `data/` are git-ignored; never log or print `GOOGLE_CLIENT_SECRET` or `SESSION_SECRET`.
6. **Respect scope boundaries:** AI image-generation paint-overs remain out of scope; the **Paint Mixer** module (`backend/mixer_engine.py`, `backend/mixer_hardware.py`, `backend/routes/mixer.py`, `src/paintMixer.js`, `hardware/shed_agent.py`) is now a first-class opt-in tab for physical oil paint dispensing and calibration.

## File Ownership Map
- `src/color.js` — OKLab/OKLCH conversions, gamut mapping, Warm↔Cool shift, 1–9 value scale.
- `src/styleEngine.js` — Style reference pixel profiler + 18-swatch Season/Light/Overcast palette engine.
- `src/semantics.js` — Lazy in-browser SegFormer ADE20K runner (`@huggingface/transformers` via CDN) → 8 painterly classes.
- `src/forms.js` — Edge-preserving bilateral smooth, SLIC, Ward RAG hierarchy with semantic barriers, adjacency tracking, and 1-stroke cut splitting.
- `src/studioGuide.js` — Local area-weighted 5-check painter critique & stage-aware next-step cue.
- `src/api.js` — Fetch wrapper for FastAPI routes (degrades gracefully if backend is absent).
- `src/app.js` — Main UI controller, canvas renderer, hexagon palette + `Your Mixes`, 2D OKLCH mixer, debounced autosave, `My Works` modal.
- `src/paintMixer.js`, `src/mixerIsometric.js` — Automated oil paint mixer tab, Kubelka-Munk recipe preview, 3D isometric animated blueprint/assembly/troubleshooting canvas, Virtual Shed Bench simulator, syringe rack & calibration UI.
- `backend/mixer_engine.py`, `backend/mixer_hardware.py`, `backend/routes/mixer.py` — NumPy/SciPy Kubelka-Munk + CIEDE2000 solver, virtual shed simulator, calibration fitters, and outbound Shed Agent protocol (`/api/mixer/*`).
- `hardware/shed_agent.py`, `hardware/klipper/printer.cfg.example` — Standalone shed CB1 outbound agent (`--simulate` & Moonraker) + Manta M8P V2.0 Klipper config template.
- `backend/config.py`, `backend/db.py`, `backend/models.py`, `backend/schemas.py`, `backend/auth.py`, `backend/routes/*.py`, `backend/main.py` — FastAPI CRUD + Google OAuth backend.
