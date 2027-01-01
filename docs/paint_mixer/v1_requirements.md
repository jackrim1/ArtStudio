# Automated Oil Paint Colour Mixer — v1 Requirements Specification

## 1. Executive Summary

This document defines the v1 requirements for a benchtop **6-channel automated oil paint colour mixer**. The system combines refillable Luer-Lock syringe reservoirs, six dedicated stepper linear actuators managed by a **Wi-Fi-linked shed mini-computer (ESP32-S3 or Pi/CB1) + stepper controller**, and a **Ruby on Rails web application** running a **Kubelka-Munk spectral colour-mixing and calibration engine** so mixes can be prepared both in the shed and remotely over home Wi-Fi.

v1 is scoped to prove reliable, repeatable, zero-ooze dispensing of stiff artist oil paints and accurate colour matching using either a removable `4–6 mm` waiting palette tray (for untended remote dispensing) or manual touch-off in the shed, paired with an external `0.01 g` pocket scale for calibration. Mechanical assemblies, Wi-Fi protocols, and JSON data schemas are explicitly structured so that **motorised single-blob convergence** and live integration with **Art Studio** (`artstudio.cloud` / `/Users/j/code/colour-eye`) can be layered on in v2+ without redesigning core subsystems.

### System Architecture

```mermaid
flowchart LR
    ArtStudio["Art Studio / colour-eye (Future API & Spectral Data)"] -.-> App["Rails Web App (UI + Kubelka-Munk Solver + SQLite DB)"]
    Scale["External 0.01 g Scale (Calibration)"] -.-> App
    App <-->|"JSON over Wi-Fi (HTTP / WebSocket)"| ShedNode["Shed Wi-Fi Mini-Computer (ESP32-S3 or Pi/CB1) + Stepper Controller"]
    ShedNode -->|"UART + Step/Dir"| Drivers["6x TMC2209 Drivers (24 V)"]
    Drivers --> Actuators["6x Linear Actuators (NEMA 17 + TR8x2)"]
    Actuators --> Syringes["6x Refillable Luer-Lock Syringes (Tapered Tips)"]
    Syringes -->|"4-6 mm Waiting Palette Tray (Remote) or Manual Touch-Off"| Palette["Artist Palette"]
```

---

## 2. Scope Boundaries: v1 In-Scope vs. v2+ Roadmap

| Capability | v1 In-Scope | Deferred to v2+ (Explicit Non-Goals) |
| :--- | :--- | :--- |
| **Paint channels** | 6 channels (White + 5 primaries/earths, e.g., expanded Zorn or split-primary) | 8–12+ full artist palette |
| **Paint deposition** | Fixed bank of 6 parallel actuators with unobstructed clearance underneath for manual palette slide / knife touch-off | Motorised syringe convergence or XY palette stage for automatic single-blob deposition |
| **Dispense sensing** | Calibrated open-loop stepper positioning verified via external `0.01 g` pocket scale | Integrated closed-loop load cell under the palette |
| **Tip detachment** | Manual palette/knife touch-off + active anti-ooze plunger retraction | Automated shear wire / silicone wiper mechanism |
| **Colour calibration** | Manual visual/perceptual refinement + standardized spectral `R(λ)` CSV/JSON import | Direct live USB/BLE spectrophotometer driver control |
| **Art Studio integration** | Decoupled local HTTP/JSON API + shared pigment/recipe/spectral JSON schemas | Live cloud sync with `artstudio.cloud` |

---

## 3. Fluid & Reservoir Requirements (`HW-RES-*`)

> [!IMPORTANT]
> **Oil paint rheology dictates the hardware design.** Artist oil paints are high-yield-stress, thixotropic pastes (typically `20,000–200,000+ cP`), not pourable liquids. Elastic syringe barrel expansion and trapped micro-bubbles store energy during extrusion and cause post-stop oozing unless relieved by active plunger retraction. Linseed and walnut oil binders also oxidize and skin over in air, requiring sealed idle tips.

- **`HW-RES-01` — Industrial Paste-Dispensing Barrel Specification:**
  Use zero-draft thick-wall industrial polypropylene Luer-Lock dispensing barrels (`0.69 MPa / 100 psi` rating, EFD/Optimum standard) with **double-lip HDPE `SmoothFlow`-style wiper pistons** and snap-in molded cruciform plunger rods: **`30 cc` (`22.48 mm` ID, `0.3969 mL/mm`, `75.6 mm` stroke)** on `CH1` Titanium White and **`10 cc` (`15.75 mm` ID, `0.1948 mL/mm`, `51.5 mm` stroke)** on `CH2–CH6` colours. Thick walls and rigid wiper pistons cut hoop expansion and rubber-dome squish dramatically while avoiding the seizure and shatter hazards of ground-glass syringes. Firmware and software support per-channel ID and stroke configuration.
- **`HW-RES-02` — Low-Shear Conical Dispensing Nozzles:**
  Equip syringes with tapered smooth-flow polypropylene/polyethylene Luer-Lock dispensing tips (`14G / 1.6 mm` to `12G / 2.1 mm` ID) rather than cylindrical blunt stainless needles. Conical geometry reduces paste extrusion pressure by `5–10×` and minimizes pigment clogging.
- **`HW-RES-03` — Bi-Directional Captive Retention (Push & Pull):**
  Provide quick-release (`< 15 s` tool-free swap) cradles that rigidly capture *both* the syringe barrel flange and the plunger thumb flange with `< 0.15 mm` axial play. Zero-slop captive retention is mandatory so the actuator can actively retract the plunger under load to relieve barrel pressure.
- **`HW-RES-04` — Air-Free Refilling & Purging:**
  Provide a documented tube-to-syringe front-loading coupler or back-fill plus vertical purge procedure to eliminate compressible air pockets, paired with a guided UI **"Load & Prime Syringe"** routine.
- **`HW-RES-05` — Idle Airtight Sealing & Solvent Resistance:**
  Include airtight Luer-Lock tip caps (or a parked silicone seal bar covering all 6 tips) that keep loaded syringes usable after `>= 7 days` idle without skinning clogs. All structural mounts near paint or cleanup surfaces must resist linseed/walnut oil and odourless mineral spirits (PETG, ASA, nylon, Delrin/POM, or aluminum; avoid bare PLA in sustained clamping/creep zones).

---

## 4. Mechanical Actuation & Frame Requirements (`HW-ACT-*`)

> [!TIP]
> **Thrust & resolution sizing.** Extruding stiff Titanium White at `0.43 MPa` (or `~0.30 MPa` with `~5–12%` thixotropic gel medium) through a **`30 cc` barrel (`397 mm²` piston area)** requires `~172 N` peak (`~120 N` conditioned). A NEMA 17 stepper (`0.45 N·m`) driving a single-start **`TR8x2` (`2 mm` lead)** screw delivers `~275 N` dynamic thrust (compared to `~68 N` on `TR8x8`), is self-locking when unpowered, and yields `0.010 mm` (`1.95 µL` on `10 cc`, `3.97 µL` on `30 cc`) per full step.

- **`HW-ACT-01` — Dedicated Linear Actuator per Channel (×6):**
  Each channel uses an independent NEMA 17 stepper (`>= 0.40 N·m`), single-start `TR8x2` leadscrew with an anti-backlash POM/brass nut, and a dedicated linear guide (`MGN9`/`MGN12` rail or dual `8 mm` smooth rods) to isolate side loads and prevent plunger binding at `>= 200 N` continuous axial force.
- **`HW-ACT-02` — Homing & Over-Travel Protection:**
  Fit a physical top limit switch (full retract home) on every channel, supplemented by TMC2209 `StallGuard` clog/bottom-out detection and firmware stroke limits, ensuring no actuator can ever crush an empty syringe barrel.
- **`HW-ACT-03` — Manual Touch-Off Clearance, Waiting Tray & Nozzle Pitch:**
  Maintain an unobstructed workspace beneath the nozzle plane (`>= 50 mm` vertical clearance with open front access) and `>= 30 mm` minimum nozzle-to-nozzle spacing (`~65 mm` standard cassette pitch) so a palette or palette knife can cleanly detach small paste ribbons (`>= 0.01 mL`) manually without smearing adjacent tips. Include a **removable `4–6 mm` height-indexed palette spacer tray** so untended remote dispenses (`>= 0.015 mL` ribbons) touch down and anchor directly onto a waiting palette sheet.
- **`HW-ACT-04` — Modular Single-Channel Cassette Geometry (v2 Convergence Path):**
  Build each syringe + motor + guide assembly as a standalone bolt-on cassette mounted to a `2020`/`2040` aluminum extrusion frame. This allows Channel 1 to be prototyped and validated solo first, and allows all 6 cassettes to be remounted onto a motorised converging head or above an XY palette gantry in v2 without redesigning the actuator.

---

## 5. Electronics & Custom MCU Firmware Requirements (`FW-*`)

- **`FW-01` — Microcontroller & Stepper Drivers:**
  Use an **ESP32-S3** (native USB CDC + Wi-Fi) or **RP2040 / RP2350** (PIO deterministic step generation) driving 6× **TMC2209** silent stepper drivers from a `24 V` DC supply with single-wire UART configuration. UART control enables dynamic `run_current`, zero or low `hold_current` when idle (preventing motor heat from warming oil paint), and `StallGuard` load telemetry.
- **`FW-02` — 4-Phase Paste Extrusion Cycle:**
  Every channel dispense executes a configurable 4-stage motion profile:
  1. **Pre-load / Prime (`prime_mm`):** Recover prior retraction distance and re-pressurize the paste column above its yield stress.
  2. **Metered Extrude (`dispense_mm` at `extrude_mm_s`):** Trapezoidal acceleration/velocity move delivering the target volume.
  3. **Pressure-Equalization Dwell (`dwell_ms`, `100–1500 ms`):** Hold position while viscous flow through the tapered tip settles.
  4. **Anti-Ooze Retract (`retract_mm` at `retract_mm_s`, default `0.45 mm`, typical `0.30–0.80 mm` for industrial barrels):** Rapid reverse pull dropping barrel pressure below yield stress for zero post-dispense drool.
- **`FW-03` — Plunger State & Remaining Volume Persistence:**
  Track absolute plunger position (`mm` from home) per channel, persisted in MCU NVS/Flash and mirrored to the host app. Enforce hard software end-of-syringe limits and report remaining `mL`.
- **`FW-04` — Jam / Clog, Forgotten-Cap & E-Stop Safety:**
  Monitor TMC2209 `StallGuard` load metrics during extrusion so a cured/blocked nozzle or a **forgotten idle tip cap** during remote dispensing halts that channel immediately, retracts pressure, and reports a fault before structural damage. Support an explicit **`Shed Armed`** readiness interlock (caps off and waiting palette seated) before remote jobs execute, plus a physical E-stop switch and priority `ABORT` command halting all motion within `< 50 ms`.
- **`FW-05` — Atomic Wi-Fi Control Protocol:**
  Expose a human-readable JSON HTTP + WebSocket API over Wi-Fi (from either a Pi/CB1 Moonraker node or an ESP32-S3 Wi-Fi bridge) supporting `STATUS`, `HOME`, `JOG`, `PRIME`, `DISPENSE`, `SET_CHANNEL_CONFIG`, `ARM_STATE`, and `ABORT` with asynchronous progress/state events. Every `DISPENSE` command transmits a **bounded, self-contained 4-phase payload** executed autonomously on the shed controller so a Wi-Fi dropout mid-move still finishes anti-ooze retraction and stops safely.

---

## 6. Colour-Mixing Algorithm & Calibration Requirements (`SW-MIX-*`, `CAL-*`)

### Mixing Model & Solver (`SW-MIX-*`)

- **`SW-MIX-01` — Kubelka-Munk Two-Constant Spectral Model + Saunderson Gloss Correction:**
  Represent each loaded pigment by spectral absorption `K(λ)` and scattering `S(λ)` across `380–730 nm` (or `400–700 nm`) at `10 nm` resolution. Compute mixture ratios by weighting `K(λ)` and `S(λ)` linearly by pigment volume/mass concentration and effective tinting strength `t_i`, then apply the **Saunderson surface-reflection correction** (`k1 ≈ 0.04`, `k2 ≈ 0.60` for glossy wet linseed-oil binder with `n ≈ 1.49`) to avoid dark-value prediction errors on rich dark pigments (e.g., Ivory Black, Ultramarine, Phthalo Blue):

$$
R_{\infty}(\lambda) = 1 + \frac{K_{\text{mix}}(\lambda)}{S_{\text{mix}}(\lambda)} - \sqrt{\left(\frac{K_{\text{mix}}(\lambda)}{S_{\text{mix}}(\lambda)}\right)^2 + 2\,\frac{K_{\text{mix}}(\lambda)}{S_{\text{mix}}(\lambda)}}
$$

$$
R_{\text{meas}}(\lambda) = k_1 + \frac{(1 - k_1)(1 - k_2)\,R_{\infty}(\lambda)}{1 - k_2\,R_{\infty}(\lambda)}
$$

- **`SW-MIX-02` — Constrained Perceptual Inverse Solver (`ΔE00`):**
  Accept target colours in sRGB, Display P3, CIE `L*a*b*`, OKLCH, image eyedropper sample, or target reflectance spectrum `R(λ)` under a configurable viewing illuminant (default **D50** and **D65**), together with target batch volume (`mL`) or mass (`g`). Solve non-negative mixture weights minimizing **CIEDE2000 (`ΔE00`)** with:
  - **Sparsity regularization:** Penalize unnecessary 5–6 pigment "mud" mixes when a clean 2–4 pigment mix achieves comparable `ΔE00`.
  - **Minimum dispensable quantum (`v_min`, e.g. `0.010 mL`) handling:** Prune sub-threshold trace channels and re-solve, or prompt the user to scale up total batch volume when a tiny high-chroma tint dose is essential (e.g., a pale sky tint needing `3 µL` Phthalo Blue).
  - **Out-of-gamut reporting:** Flag targets outside the loaded 6-pigment gamut, display the closest achievable swatch alongside the target, and report predicted `ΔE00`, chroma delta, and hue delta.
- **`SW-MIX-03` — Bootstrap Pigment Library:**
  Ship pre-seeded spectral `K(λ)`/`S(λ)` profiles for common artist oil pigments so mixing works on Day 1 before custom measurements (e.g., Titanium White `PW6`, Ivory Black `PBk9`, Yellow Ochre `PY42/PY43`, Cadmium Yellow `PY35`, Cadmium Red `PR108`, Quinacridone Magenta `PR122`, Ultramarine Blue `PB29`, Phthalo Blue `PB15:3`, Burnt Umber `PBr7`).

### Calibration Workflows (`CAL-*`)

- **`CAL-01` — Gravimetric Mechanical Calibration Wizard (External `0.01 g` Scale):**
  Guide the user through dispensing 3 stepped shots per channel (e.g., `0.05 mL`, `0.20 mL`, `0.50 mL`) onto a tared `0.01 g` pocket scale. Using the entered measured masses (`g`) and ooze observations, fit effective `mL/mm` slope, compliance offset, paint density (`g/mL`), `prime_mm`, and `retract_mm`.
- **`CAL-02` — Manual Perceptual Colour Refinement:**
  - Support a quick tint-ladder calibration (e.g., `10:1` Titanium White : Pigment mix) to tune tube-specific **tinting strength (`t_i`)**.
  - Provide a post-mix feedback loop: after mixing a recipe on the palette, the user can record either a visual colour delta ("actual result matched *this* adjusted swatch") or corrective additions ("added `+0.03 mL` Yellow Ochre to hit target"). Store entries in a versioned calibration log that refines `t_i` or `K`/`S` curves with one-click rollback.
- **`CAL-03` — Standardized Spectral CSV/JSON Import:**
  Import measured spectral reflectance `R(λ)` (`10 nm` bands, `SCE`/`SCI` specular mode metadata, plus fallback `CIE L*a*b*`) for masstones, white-tint ladders, and validation mixes to run full least-squares `K(λ)`/`S(λ)` curve fitting when a spectrophotometer (or `colour-eye` capture pipeline) is available.

---

## 7. Local Application & Art Studio Integration (`UI-*`, `INT-*`)

- **`UI-01` — Core Application Views:**
  1. **Mixer Studio:** Colour picker / reference image sampler, target batch size, target vs. predicted swatch + `ΔE00`, per-channel `mL`/`g` recipe table, dispense trigger, and step-by-step manual touch-off guide.
  2. **Syringe Rack Manager:** 6-channel remaining levels, pigment assignment, syringe size/ID settings, and jog/load/prime/retract controls.
  3. **Calibration & Recipe Log:** Gravimetric calibration wizard, tint-strength/feedback editor, spectral CSV/JSON importer, and versioned mix history with rollback.
- **`INT-01` — Decoupled Local HTTP/JSON API & Portable Schemas:**
  Expose the solver, calibration store, and hardware dispatcher through clean local REST/WebSocket endpoints using portable JSON schemas (`PigmentProfile`, `MixRecipe`, `SpectralMeasurement`). This enables `/Users/j/code/colour-eye` and `artstudio.cloud` to push target palettes or upload spectrographic scans in v2 without refactoring core mixer code.

---

## 8. Quantitative v1 Acceptance Criteria

| # | Criterion | Pass / Fail Target | Verification Method |
| :---: | :--- | :--- | :--- |
| 1 | High-viscosity extrusion endurance | Extrudes unthinned artist Titanium White (`PW6`) across `50` consecutive cycles without motor stall or bracket failure | Automated bench endurance test on Channel 1 |
| 2 | Anti-ooze retraction effectiveness | Post-retraction residual nozzle ooze `< 2 mg` over `5 min` | `0.01 g` scale / catch-cup observation |
| 3 | Gravimetric repeatability | `±3%` (or `±0.01 g`) for doses `>= 0.20 mL`; `±0.01 g` (`~±8 µL`) for small doses `0.02–0.10 mL` | Multi-shot weighed trials on `0.01 g` scale |
| 4 | Idle skinning resistance | Capped syringes resume clean dispensing after `>= 7 days` idle with `<= 0.02 mL` purge | 7-day idle restart test |
| 5 | In-gamut colour accuracy | `ΔE00 <= 4.0` after initial manual tinting-strength calibration (refining to `<= 2.5` with feedback); `ΔE00 <= 2.0` median across `10` test mixes with imported spectral `R(λ)` calibration | Controlled palette mix-outs evaluated visually and/or spectrally |
| 6 | End-to-end mix turnaround | Pick colour → dispense → manual touch-off completes in `< 60 s` | Timed studio workflow test |

---

## 9. Suggested Build Milestones

| Milestone | Scope | Exit Gate |
| :--- | :--- | :--- |
| **M1 — Single-Channel Mechanical & Firmware Bench Rig** | Build 1 modular actuator cassette + MCU/TMC2209 firmware; test with stiff Titanium White on the `0.01 g` scale | Validates thrust, tapered tip ID, and zero-ooze 4-phase retraction before fabricating 5 more channels |
| **M2 — Spectral Mixing Engine & Local App** | Implement Kubelka-Munk + Saunderson solver, bootstrap pigment library, manual/spectral calibration fitters, and local UI with mock + 1-channel hardware mode | End-to-end recipe solving, calibration logging, and mock/single-channel dispensing work locally |
| **M3 — Full 6-Channel Hardware Bank Assembly** | Replicate the validated cassette ×6 on the extrusion frame, wire the 6× TMC2209 controller board, and run gravimetric calibration across all 6 pigments | All 6 channels pass repeatability, idle-cap, and jam/E-stop checks |
| **M4 — Closed-Loop Studio Validation** | Execute `10–15` real oil paint mixes, refine tinting strengths / import spectral scans, and freeze portable JSON schemas | Meets `ΔE00` and `< 60 s` workflow targets; schemas ready for `colour-eye` / `artstudio.cloud` hooks |
