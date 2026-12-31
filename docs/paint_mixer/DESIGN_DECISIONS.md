# Paint Mixer (Beta) — Design Decisions & Project History

This document records the decisions, trade-offs, hardware architecture, colour science, and UI/3D lessons from designing and building the **Automated Oil Paint Colour Mixer (Beta)** inside **Art Studio (`artstudio.cloud`)**. It accompanies the three detailed v1 specifications in this folder and mirrors [docs/DESIGN_DECISIONS.md](../DESIGN_DECISIONS.md) for future maintainers and AI sessions.

---

## 1. Origin & Evolution

The mixer began as a separate hardware + software project with four core requirements:
1. **Refillable oil-paint reservoirs** using standard Luer-Lock polypropylene syringes (`CH1` 20 mL Titanium White + `CH2–CH6` 10 mL artist primaries and earths).
2. **Accurate high-force dispensing** of thick, shear-thinning artist oil paint via stepper-driven linear actuators.
3. **Single-blob convergence deferred to v2** — v1 focuses on rock-solid, zero-ooze volumetric metering onto a clip-in **waiting palette tray** (6 spaced mounds blended by hand with a palette knife).
4. **Closed-loop colour-mixing algorithm** refinable manually (gravimetric scale + visual feedback) and via 31-band spectrographic measurement.

### From Standalone Rails Prototype → Integrated Python Beta in `artstudio.cloud`
- We initially prototyped a standalone Ruby on Rails control app, then decided to bring the mixer directly into `artstudio.cloud` so it shares Google OAuth accounts, perceptual OKLCH colour utilities (`src/color.js`), reference-photo sampling, single-origin FastAPI hosting, and Fly.io deployment.
- Rewriting the mixer backend in **Python (FastAPI + SQLAlchemy 2.0 + Alembic + NumPy/SciPy)** gave a major algorithmic win: vectorized 31-band Kubelka-Munk + SciPy SLSQP solves a 6-pigment recipe in `~60 ms` (`#C89275` → `ΔE00 = 0.0`) with zero external services.
- Every UI surface is marked **Beta**, defaults safely to **Virtual Shed Simulator** mode until physical hardware is paired, and allows unsigned-in guests to explore live recipes and the 3D Virtual Shed Bench while restricting saved sessions, calibrations, and hardware pairing to authenticated per-user records.

---

## 2. Mechanical & Electrical Hardware Decisions

The hardware is engineered specifically for **first-time builders with a Bambu A1 mini 3D printer and Amazon UK sourcing**, prioritizing **zero soldering, zero exposed mains voltage, and zero metal cutting**:

| Decision | Chosen Part / Design | Why |
|---|---|---|
| **Gantry frame** | Pre-cut `2020` T-slot aluminum extrusions + cast L-brackets + M5 T-nuts | Rigid bolted box frame with Allen keys only; no drilling or sawing. |
| **3D-printed blocks** | 3 flat-printed PETG blocks per cassette with captive M3/M4 hex nut slots | Fits easily on a Bambu A1 mini (`180×180 mm`); avoids soldering-iron heat-set inserts; flat orientation puts clamping loads along continuous perimeter walls. |
| **Leadscrew** | Single-start **`TR8×2` (Pitch 2 mm, Lead 2 mm)** + brass flange nut | Gives **4× higher axial thrust** than standard 3D-printer Lead 8 mm screws (needed for stiff Titanium White oil paint) and is **mechanically self-locking** so pressurized paint cannot back-drive the screw when motor current drops to zero. |
| **Axial thrust isolation** | Dual **`F8-16M`** axial thrust ball bearings + `8 mm` set-screw shaft collars in Block 1 | Routes up to ~200 N of reaction force into the twin `8 mm` chrome steel rods and frame, keeping **0 N axial thrust off the NEMA 17 bearings**. |
| **Shaft coupling** | `5×8 mm` aluminum / red-polyurethane **plum (jaw) coupler** | Compensates minor angular/radial misalignment between motor shaft and leadscrew without snapping or binding. |
| **Nozzles & tray** | Tapered conical **`14G` (1.6 mm)** / **`12G`** polyethylene Luer-Lock tips + **4–6 mm clearance** mid-grey (`#777777`) waiting palette tray | Conical tapers reduce extrusion pressure **5–10×** versus blunt metal needles; 4–6 mm clearance lets even `0.02 mL` doses touch down cleanly onto the palette without manual wiping. |
| **Controller** | **`BIGTREETECH Manta M8P V2.0` + snap-on `CB1` Wi-Fi module + `6× TMC2209`** (UART) | Chosen over a bare ESP32 + breadboard to eliminate soldering, fragile wiring, and custom real-time step generation. Runs **Klipper + Moonraker** out of the box, supports `StallGuard` blocked-nozzle/cap detection, and leaves **2 spare driver slots** for v2 convergence. Negative Amazon reviews on the Manta M8P trace back to miswired 3D-printer hotends, heated beds, fans, and thermistors—none of which exist in this unheated 24 V cold-extruder build. |
| **Power supply** | Sealed **`24 V 5 A` UK laptop power brick** + female `5.5×2.1 mm` barrel-to-screw adapter + `16 AWG` red/black leads into the fused `DCIN` terminal | Completely eliminates exposed 240 V AC mains terminals and relies on the Manta M8P's built-in 15 A automotive blade fuse. |

---

## 3. Remote Shed Networking & Safety Architecture

Because the machine lives in a garden shed over Wi-Fi while the web app runs on `https://artstudio.cloud`:

1. **Outbound Shed Agent (`hardware/shed_agent.py`), Zero Port-Forwarding:**
   - The `CB1` runs a stdlib-only Python daemon (`hardware/shed_agent.py`) that makes outbound HTTPS calls to `/api/mixer/agent/heartbeat`, `/progress`, and `/complete` authenticated by a per-user SHA-256 hashed bearer token.
   - It supports `--simulate` on a Mac/laptop today and `--moonraker http://127.0.0.1:7125` once Klipper is live.
   - **Fly.io scale-to-zero friendly:** When the shed is disarmed or waiting on the palette, the agent sleeps rather than polling continuously, allowing `artstudio.cloud` to scale to zero when idle.
2. **Atomic On-Device 4-Phase Dispense (`DISPENSE_CHANNEL`):**
   - Each channel receives all 4 parameters (`prime_mm`, `extrude_mm`, `dwell_ms`, `retract_mm`) in one JSON command and executes the entire **Prime → Extrude → Dwell → Anti-Ooze Retract** sequence locally in Klipper.
   - If shed Wi-Fi drops mid-move, the active channel still completes its local `-0.8 mm` anti-ooze retraction and safely halts remaining channels rather than leaving pressurized paint oozing onto the tray.
3. **Physical `STOP6` Arm Switch & Tip-Cap Protection:**
   - Remote dispensing requires pressing the physical illuminated **`STOP6`** button on the machine after uncapping syringes and inserting a clean tray.
   - Forgotten crimson tip caps trigger **`TMC2209 StallGuard`**, halting the channel, relieving barrel pressure, and surfacing a fault pin on the exact physical syringe.

---

## 4. Colour-Mixing Physics & Calibration (`backend/mixer_engine.py`)

- **31-Band Kubelka-Munk (400–700 nm):** Models opaque oil-paint mixtures by concentration-weighted linear combination of each pigment's spectral absorption `K(λ)` and scattering `S(λ)` curves, mapped to reflectance via **Saunderson** internal/external surface gloss correction (`k1 = 0.04`, `k2 = 0.60`).
- **Perceptual Loss (Sharma CIEDE2000):** Converts predicted reflectance under `D65` or `D50` into CIE Lab and minimizes exact **CIEDE2000 (`ΔE00`)** via **SciPy SLSQP** subject to unit-sum non-negative concentrations.
- **Refinement & Rollback:** Supports gravimetric `0.01 g` pocket-scale `ml_per_mm` calibration, manual tinting-strength adjustments, visual-feedback shifts, and 31-band spectrophotometer `K/S` fitting—each stored as an immutable `MixerCalibration` snapshot with **1-click rollback**.

---

## 5. Unified 3D Virtual Shed Bench & Visual Lessons (`src/mixerIsometric.js`, `src/paintMixer.js`)

### Iteration 1 → Iteration 2
- **What didn't work in v1:** An initial flat 2D Canvas drawing lived on a separate tab, used hardcoded pixel coordinates (clipping the right-hand electronics bay on narrower screens), and looked too schematic to help with physical assembly or wiring.
- **What replaced it:**
  - Vendored **Three.js `0.170.0`** offline at `assets/vendor/three.module.min.js` (zero external CDN dependency, zero JS build step).
  - Modelled every major component in orthographic 3D CAD: extruded `2020` T-slot profiles, chamfered 3-stack NEMA 17 steppers (`CH1`–`CH6` top badges), open-front PETG Block 1 cages, red-spider plum couplers, dual `F8-16M` brass thrust bearings with balls and collars, red PCB endstops, spinning 3D helical `TR8×2` screws, `LM8UU` bearings, frosted graduated syringes with live pigment fills, conical nozzles, crimson caps, extruded paste ribbons, 3D glossy tray mounds, live `0.01 g` pocket scale LCD, `STOP6` button, matte-black silkscreened `BTT Manta M8P V2.0` + `CB1` + 6 live-coloured `TMC2209` heatsinks + whip antenna + `24 V` brick + red/black `16 AWG` `DCIN` wires.
  - **Unified into Virtual Shed Bench (3D):** Mounted persistently inside `#mx-iso-host` so toggling caps, dropping Wi-Fi, weighing a `0.20 mL` test shot on the 3D scale, or stepping through a real recipe (`Step Through Mix →`) animates smoothly at 60 fps without resetting or flickering the WebGL scene.

### Key Visual & Engineering Bugs Caught and Fixed
1. **Sideways camera wobble from Wi-Fi rings + fractional DPR:** Expanding/resetting Wi-Fi signal rings were originally included in `THREE.Box3.setFromObject(machineRoot)`, and comparing `canvas.width` (floored by Three.js) against `Math.round(clientWidth * dpr)` re-triggered `computeAutoFit()` on every frame at fractional browser zoom/scaling. **Fix:** Excluded transient FX (`wifiRings`, `pulseSpheres`) via `computeStaticBounds()`, tracked integer `clientWidth`/`clientHeight` for resize detection, and used an isolated orthographic probe camera to measure extents. Verified `0 px` drift across frames at `deviceScaleFactor = 1.75`.
2. **Mechanical clearances & colour fidelity:** Added open-front Block 1 pillars supporting the NEMA 17 faceplate, shortened plunger stems so carriages never collide with lower thrust collars at 96% fill, trimmed extruded paste ribbons to land cleanly inside tray mounds, routed red/black 16 AWG DCIN leads unobstructed over the front edge of the board stand, and excluded pigment columns/mounds (`_skipHighlight`) so focus highlights never wash out oil-paint colours.
3. **Step-through reset state:** Ensured clicking **Reset** restores `shed_armed_state` from `dispensing`/`fault` back to `armed` and clears channel phases so users can step through again immediately.

---

## 6. High-Def 1:1 mm v1 Linear CAD & Plunger-Drive Lab (`src/mixerIsometric.js`)

After comparing both architectures side-by-side, we committed to the **6-channel linear arrangement for v1** (deferring the rotating drum carousel to **v2**) to keep the initial physical build simple, modular, and easy to troubleshoot. Upgrading `src/mixerIsometric.js` to true 1:1 mm geometry uncovered and fixed six real mechanical interference and slop bugs:

1. **Offset dual-plane screw (`26 mm` forward syringe plane):** Putting the `TR8×2` screw coaxially above the syringe collided straight through the plunger thumb-pad and barrel. Separating the rear drive plane (`z = 0 mm`: twin `8×250 mm` chrome rods at `x = ±21 mm`, `TR8×2 × 250 mm` screw at `x = 0, y = 95..345 mm`) from the front syringe plane (`z = +26 mm`) leaves a `4.0 mm` solid PETG web between the `D22 mm` brass flange nut and `20 mL` plunger thumb disc (`< 10 s` front-out swaps).
2. **Stepped-down Block 2 carriage & `4.47 N·m` moment resistance:** Rear drive bridge sits `+12 mm` higher than the thumb-pad pocket so twin `24 mm` `LM8UU` bearings stay `4.0 mm` clear above Block 3 at `0%` empty while the brass nut flange stays `4.0 mm` clear below Block 1's lower lock collar at `100%` full (`CH1` `20 mL` `68 mm` stroke; `CH2–CH6` `10 mL` `60.6 mm` stroke) and absorb the `172 N × 26 mm = 4.47 N·m` cantilever pitching moment.
3. **Top-compression brass `TR8×2` T-flange nut:** Mounted flush on top of Block 2's rear deck so `172 N` downward extrusion loads PETG strictly in face compression; `4× M3` bolts pass down into captive underside hex nuts to carry upward retraction.
4. **Bi-directional captive thumb-flange pocket & `110°` quick-release latch:** Nominal `0.08 mm` axial play between a solid upper thrust ceiling and lower U-fork retraction shelf (with interactive **Test 1.2 mm Latch Slop** toggle demonstrating why slop swallows `-0.8 mm` anti-ooze retraction and causes residual tip ooze), transverse `+`-cruciform rib keyways, amber-accented `110°` pivoting front keeper gates, and teal snap-in `10 mL` step-reducer collars on `CH2–CH6`.
5. **True top barrel finger-flange cradle + lower nose/screw anti-whip guide:** Block 3 (`y = 168..188 mm`) captures the syringe's top oval finger-flanges (`y = 181.0..183.8 mm`) in a `3.0 mm` horizontal slot while the Lower Nose Guide (`y = 108..120 mm`) clamps rod ends, supports the lower barrel, and houses a POM radial tail-bushing for the `250 mm` `TR8×2` screw — maintaining `56 mm` clear under the tips.
6. **Single-plate Bambu A1 mini (`180×180 mm`) layout & exact lockstep kinematics:** All 4 printed PETG blocks for one channel nest flat inside `~156 × 148 mm` (`> 12 mm` margin), and `1.00` turn (`360°`) of the NEMA 17 shaft, 3-jaw `5×8 mm` plum coupler, lock-collar grub screws, and `TR8×2` screw equals exactly `2.00 mm` travel (`F8-16M` bearing balls orbit at `0.5×`).

---

## 7. Deferred v2 Concept: Rotating Drum Carousel (formerly Option 3 — 1-Syringe M1 Rig)

Alongside the committed v1 linear 6-channel gantry (`src/mixerIsometric.js`), we retain the interactive Three.js CAD & animation tab (**Paint Mixer → v2 Drum Concept (3D)**, `src/mixerOption3Carousel.js`) documenting a future wire-free circular single-pile architecture using **3 motors total** (`M1` overhead torque drill, `M2` carousel indexer, `M3` `10 mm` clutch drop slide; **5 spare TMC2209 slots**).

### Six Mechanical Limitations Resolved in 3D CAD
1. **Tip-on-tip clutch landing:** `45°` beveled 3-tooth PETG dog-clutch heads paired with a telescoping **helical Bendix coil spring** in the upper socket; crest-on-crest contact compresses the spring `6 mm` safely and snaps into full valley lock on the first `~20°` rotation of `MOTOR 1`.
2. **GT2 belt twist under extrusion torque:** A stationary **alignment V-fork** drops into outer-rim V-notches `2 mm` before clutch teeth touch, grounding torque into the `2020` portal.
3. **Nozzle sweep over wet paint (`5 mm` clearance):** Software sorts doses smallest-to-largest (trace tints `< 1.8 mm` first) and triple rim notches (`-3.5°, 0°, +3.5°`) lay touching flat petals into one coin-sized pile.
4. **`172 N` extrusion force off turntable:** Twin `8 mm × 195 mm` chrome rods + dual `F8-16M` thrust bearings keep 100% of push/pull tension inside Slot 1 (`0 N` downward bending load on the `96 mm` Lazy-Susan bearing).
5. **Bambu A1 mini `180×180 mm` & below-nozzle clearance:** `174 mm` OD PETG drum rings fit the A1 mini bed with `3 mm` margin per side; `96 mm` bearing (`R = 48 mm`) clears syringe inner walls (`R = 61 mm`); `GT2` belt runs at `y = 41..47 mm` (`9 mm` below `y = 56 mm` conical tips); `2020` towers sit `90 mm` outside the drum envelope.
6. **Flat constant top plane & tip caps:** Toggleable Ghost Slots 2–6 demonstrate all 6 drive heads stay flush at `y = 344 mm` regardless of fill (`25–90%`); stubby crimson tip caps end at `y = 52 mm` (`1 mm` above the `51 mm` tray) and trip `StallGuard` immediately if left installed.

---

## 8. Related Documents & Hardware Files

- **[v1_requirements.md](v1_requirements.md)** — Functional, accuracy, safety, and calibration requirements for v1 (and deferred v2 convergence scope).
- **[v1_build_and_sourcing_guide.md](v1_build_and_sourcing_guide.md)** — Amazon UK parts list, Bambu A1 mini PETG print guidelines, and zero-solder assembly instructions.
- **[v1_control_interface_spec.md](v1_control_interface_spec.md)** — Web UI workflows, hardware abstraction, and outbound Shed Agent protocol.
- **[hardware/shed_agent.py](../../hardware/shed_agent.py)** — Outbound HTTPS bridge daemon (`--simulate` and `--moonraker` modes).
- **[hardware/klipper/printer.cfg.example](../../hardware/klipper/printer.cfg.example)** — Starter Klipper config for `Manta M8P V2.0` + `6× TMC2209` (`TR8×2`, `StallGuard`, `DISPENSE_CHANNEL` macro, `STOP6` arm button).
