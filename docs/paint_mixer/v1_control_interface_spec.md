# Automated Oil Paint Colour Mixer — v1 Control Interface Specification (Ruby on Rails)

This specification defines the **v1 web-based control interface** for `/Users/j/code/oil-paint-mixer`, updated for **remote shed Wi-Fi operation** so you can trigger a colour mix from the house (or anywhere on your LAN) without a USB cable tethered to your Mac. It stays synchronized with the [v1 Requirements Specification](file:///Users/j/.gemini/antigravity-cli/brain/d628ca35-eed1-457a-92ae-ce335a1dc568/v1_requirements.md) and [v1 Sourcing, Printing & Build Guide](file:///Users/j/.gemini/antigravity-cli/brain/d628ca35-eed1-457a-92ae-ce335a1dc568/v1_build_and_sourcing_guide.md).

---

## 1. Architectural Philosophy: House/Browser Rails App ↔ Wi-Fi ↔ Shed Controller

- **Rails stack:** **Ruby on Rails (7.2 / 8.x)** + **SQLite** + **Hotwire** (Turbo Frames, Turbo Streams over Solid Cable/ActionCable, 3 focused Stimulus controllers) + **Tailwind CSS** (`tailwindcss-rails`).
- **Decoupled network link (zero USB tether to Mac):** Rails never opens a local serial port. Instead, `MixerHardware::ShedClient` talks **exclusively over Wi-Fi (HTTP REST + WebSocket JSON)** to a small Wi-Fi-linked mini-computer sitting on the mixer in the shed (e.g., `http://paint-shed.local` on LAN, extensible to an outbound WebSocket/job-poll tunnel later if Rails is ever hosted in the cloud).
- **Single-command local setup (`bin/dev`):** Zero Redis, zero Docker, zero Node/SPA bundler, and zero separate Python microservice. SQLite keeps all pigment spectra, syringe positions, recipes, and calibration snapshots in one portable file.
- **Pure-Ruby Kubelka-Munk solver:** A 31-band (`400–700 nm` at `10 nm` step) Kubelka-Munk + Saunderson forward model and constrained `ΔE00` optimizer across 6 channels runs in `< 25 ms` on Ruby 3.3+ with YJIT, isolated cleanly behind `Mixing::*` service objects.
- **Two compatible shed Wi-Fi targets behind one adapter interface:**
  - `Adapters::WifiMoonraker` — Plug-and-play zero-code Linux Wi-Fi mini-computer (**BIGTREETECH Manta M8P + CB1** or **Raspberry Pi Zero 2 W / BTT Pi V1.2 + Octopus V1.1**, with external Wi-Fi antenna support) exposing Moonraker's built-in HTTP/WebSocket API plus an optional `~£15` USB shed webcam snapshot feed.
  - `Adapters::WifiEsp32Json` — Lightweight **ESP32-S3** (with external IPEX Wi-Fi antenna for shed range) speaking a tiny HTTP/WebSocket JSON bridge over UART to the stepper controller.
  - `Adapters::Simulator` — Built-in offline simulator (modelling Wi-Fi latency, arm/disarm state, and forgotten-cap stall faults) so 100% of the UI and logic work before any hardware arrives.

### Architecture Overview

```mermaid
flowchart LR
    Browser["Browser / Phone (In House or Shed)"] <-->|"HTTP + Turbo Streams"| Rails["Rails Web App (SQLite + Pure-Ruby Kubelka-Munk Solver)"]
    ArtStudio["Art Studio / colour-eye (Future /api/v1 JSON)"] -.-> Rails
    Rails <-->|"Wi-Fi (HTTP + WebSocket JSON)"| ShedNode["Shed Wi-Fi Mini-Computer (ESP32-S3 or Pi/CB1)"]
    ShedNode --> Drivers["Stepper Board (6x TMC2209 + StallGuard)"]
    Drivers --> Syringes["6x Syringes Above 4-6 mm Waiting Palette Tray"]
```

---

## 2. Remote Shed Operation & Physical Safety Model

Dispensing stiff oil paint untended introduces two realities that v1 handles explicitly in hardware and software:

1. **Untended paste deposition (`4–6 mm` elevated waiting-palette tray):** Even a `0.015–0.03 mL` shot from a `1.2–1.6 mm` conical tip extrudes an `8–20 mm` paste ribbon. Sliding a palette sheet onto a removable height-indexed spacer tray **`4–6 mm` beneath the nozzle plane** allows each channel's ribbon to touch down and anchor cleanly onto its own spot (`65 mm` spacing prevents cross-contamination) so the mix sits waiting until you walk out to the shed.
2. **Remote network safety:** Home-to-shed Wi-Fi can glitch or drop mid-move, and it is easy to leave a tip cap on or forget wet paint already waiting on the tray.

> [!IMPORTANT]
> **Atomic On-Device Execution Rule.** Rails never sends separate "motor start" and "motor stop" commands over Wi-Fi. Every channel dispense is transmitted as **one self-contained bounded payload** (`prime_mm`, `extrude_mm`, `dwell_ms`, `retract_mm`, `max_stall_threshold`). The shed mini-computer executes all 4 phases autonomously—if shed Wi-Fi drops mid-extrusion, the controller still finishes anti-ooze retraction and stops safely.

### Four Built-In Remote Shed Protections

1. **Shed Readiness State Machine (`Disarmed / Capped` → `Armed: Caps Off & Palette Seated` → `Dispensing` → `Mix Waiting on Palette`):**
   - Before leaving the shed, uncap the active syringes, slide the palette sheet onto the `4–6 mm` waiting tray, and tap **Arm Shed** in your phone browser (or press an optional physical push-button wired to spare port `STOP6`).
   - When a remote dispense completes, the state automatically transitions to **`Mix Waiting on Palette`**, blocking accidental repeat dispenses onto wet paint until you mark the palette collected (or explicitly confirm an override).
2. **Uncapped Idle Timer Warning:**
   - Records `shed_armed_at` and displays a gentle amber banner after `12 hours` (configurable) so fast-skinning pigments such as Raw or Burnt Umber are not accidentally left uncapped for days.
3. **Forgotten-Cap `StallGuard` Fault Cutoff:**
   - If the shed is armed while a twist-on tip cap was accidentally left on `CH2`, TMC2209 `StallGuard` load monitoring halts `CH2` locally on the shed node, retracts barrel pressure, and pushes a **`Blocked Nozzle / Forgotten Cap on CH2`** fault alert straight to Rails.
4. **Shed Heartbeat & Optional Camera Confirmation Seam:**
   - The global top bar displays live shed link health (`Shed Online • 18 ms` or `Shed Offline`). An optional `camera_snapshot_url` field lets a cheap USB webcam or ESP32-CAM in the shed display a fresh still photo of the palette tray and uncapped tips inside the remote-dispense confirmation dialog.

---

## 3. Explicit v1 Non-Goals (Avoiding Premature Bloat)

- **No authentication or multi-tenancy:** Local single-user studio app—no accounts, login flows, or cloud hosting required in v1.
- **No heavy SPA state layer:** Server-rendered Turbo Frames/Streams plus just **3 small Stimulus controllers** (`colour_picker_controller`, `reference_sampler_controller`, and `emergency_stop_controller`).
- **No unattended external API firing:** Future `/api/v1` requests from `colour-eye` or `artstudio.cloud` stage a recipe on screen for artist confirmation rather than firing motors directly.

---

## 4. Screen-by-Screen UI Specification

### Global Top Bar (Persistent Across All Screens)

- **Shed Wi-Fi connection pill:** `Shed Online • <latency>`, `Shed Offline`, or `Simulator`, with a 1-click reconnect button.
- **Shed Readiness pill:** Colour-coded `Capped / Disarmed`, `Armed for Remote`, `Dispensing…`, or `Mix Waiting in Shed`.
- **Compact 6-channel pill strip:** Loaded pigment swatches (`CH1`–`CH6`) plus low-volume alerts when `< 1.0 mL` remains.
- **Persistent high-contrast `EMERGENCY STOP` button:** Calls `POST /hardware/abort` (plus global `Esc` shortcut during motion) to transmit an immediate abort packet to the shed node alongside its local watchdog failsafe.

### View 1: Studio Mixer (`/` — Primary Daily Workspace)

- **Target Input Panel:**
  - **Reference image sampler (`<canvas>`):** Drop or open a reference photo or study; click/drag loupe with selectable averaging aperture (`1×1 px`, `5×5 px`, `11×11 px` to smooth canvas weave or brush texture).
  - **Perceptual colour sliders & picker:** `OKLCH` / `CIE L*a*b*` Value–Chroma–Hue sliders (matching how painters judge value, saturation, and temperature), Hex/sRGB picker, and `D50` / `D65` illuminant toggle.
  - **Batch size:** Quick presets (`0.3 mL` test dab, `0.75 mL`, `1.5 mL`, `3.0 mL`) plus custom `mL` or `g` entry.
- **Recipe & Gamut Preview Panel:**
  - **Edge-touching split swatch:** **Target** flush against **Predicted Wet Oil Mix**.
  - **`ΔE00` match badge:** `<= 1.5` (*Exact*), `1.5–3.0` (*Close*), or `> 3.0` (*Out-of-Gamut* alert identifying which chroma/value bound cannot be hit by the loaded pigments).
  - **Active channel recipe table:** Volume (`mL`), mass (`g`), `%` share, and manual `+/-` nudge controls. If an essential trace tint falls below `min_dispensable_ml` (`0.010 mL`), offers a 1-click *"Scale batch to X mL to dispense trace tint accurately"* helper alongside an option to prune the trace channel and re-solve.
- **Two Dispense Workflows:**
  - **Remote Shed Dispense (when `Shed Armed`):** Displays an optional live shed camera snapshot confirmation and a 1-tap **"Dispense to Shed Palette"** button, streams live per-channel progress via Turbo Streams, and ends in **`Ready in Shed (Waiting on Palette)`**.
  - **In-Shed Interactive Dispense:** Batch mode (dispenses active channels onto the waiting tray/palette and highlights active badges) or Stepped mode (one channel at a time, advancing on **Next Channel** tap for precise manual touch-off).
  - Lightweight post-mix footer: *"Good match"* (1 tap) or *"Log adjustment to refine calibration"*.

### View 2: Syringe Rack & Shed Controls (`/channels`)

- **Arm / Disarm Shed card** at top showing readiness state, uncapped elapsed timer, *"Mark Palette Collected"* button, and optional shed camera preview.
- **Six side-by-side channel cards (`CH1`–`CH6`)** matching physical left-to-right order: pigment assignment, **barrel preset** (`Industrial 30 cc` / `Industrial 10 cc` EFD-compatible paste barrels + legacy `Medical 20 mL` / `10 mL`), inner diameter (`mm`), tip gauge, **`Enabled` toggle** (solver skips disabled/empty slots), vertical remaining-paint gauge, and remote `Home`, `Jog`, and `Prime / Retract Test` controls (`0.45 mm` nominal industrial prime/retract).
- **3-Step "Swap / Refill Syringe" Wizard:** (1) Retract carriage to top home → (2) Confirm new syringe barrel & plunger latched → (3) Jog down until paint crowns cleanly at tip + auto-retract, recording `primed_origin_mm` and resetting remaining `mL`.

### View 3: Calibration Workshop (`/calibrations`)

- **Tab 1 — `0.01 g` Pocket Scale Wizard:** Run from a phone or tablet while standing in the shed; fires 3 stepped shots (`0.05`, `0.20`, `0.50 mL`), accepts weighed `g` and ooze observations, and fits `ml_per_mm`, `density_g_per_ml`, `prime_mm`, and `retract_mm`.
- **Tab 2 — Manual Tinting-Strength & Feedback Tuner:** `10:1` White : Pigment visual matcher for scalar `tinting_strength` (`t_i`), plus post-mix feedback refiner with preview and 1-click rollback.
- **Tab 3 — Spectral `CSV / JSON` Importer:** Imports `R(λ)` reflectance curves (`SCE` / `SCI` metadata, `L*a*b*` fallback) for masstones and white tints to fit `K(λ)`/`S(λ)` curves when spectrophotometer or `colour-eye` data is available.

### View 4: Saved Swatches & Mix History (`/recipes`)

- Star and name reusable studio mixes (e.g., *"Warm Flesh Midtone"*), inspect historical ratios and feedback, and **"Dispense Again in Shed"** scaled to any batch size.

---

## 5. Wi-Fi Dispense & Safety Sequence

```mermaid
sequenceDiagram
    participant Artist as Artist (In House)
    participant Rails
    participant Shed as Shed Wi-Fi Node
    participant Drivers as Stepper Drivers

    Artist->>Rails: Click "Dispense to Shed Palette"
    Rails->>Rails: Verify Shed Armed & Heartbeat OK
    Rails->>Shed: POST bounded JSON job (all active channels)
    Rails-->>Artist: HTTP 202 (UI shows Dispensing)
    loop Per Active Channel
        Shed->>Drivers: Prime -> Extrude -> Dwell -> Retract (autonomous)
        Shed-->>Rails: WebSocket progress event
        Rails-->>Artist: Turbo Stream (channel state & remaining mL)
    end
    alt Wi-Fi Drops Mid-Move
        Shed->>Drivers: Complete local retract & hold safely
        Rails-->>Artist: Amber badge (Shed Offline - Check Palette)
    else Emergency Stop Pressed
        Artist->>Rails: POST /hardware/abort
        Rails->>Shed: Priority ABORT packet over Wi-Fi
        Shed->>Drivers: Immediate halt + pressure retract
        Rails-->>Artist: Turbo Stream (Aborted)
    end
    Shed-->>Rails: Job Complete
    Rails-->>Artist: Shed State = Mix Waiting on Palette
```

---

## 6. Lean v1 SQLite Data Model (6 Core Tables)

| Table | Core Columns | Built-In Extension Fields |
| :--- | :--- | :--- |
| **`pigment_profiles`** | `name`, `brand`, `colour_index`, `display_hex`, `density_g_per_ml`, `tinting_strength`, `wavelengths_nm` (JSON), `k_spectrum` (JSON), `s_spectrum` (JSON), `calibration_version` | `metadata` (JSON — opacity, binder, `colour-eye` ID) |
| **`channels`** | `position` (`1..6`), `enabled`, `pigment_profile_id`, `syringe_capacity_ml`, `barrel_inner_diameter_mm`, `max_stroke_mm`, `ml_per_mm`, `current_position_mm`, `primed_origin_mm`, `prime_mm`, `extrude_mm_s`, `dwell_ms`, `retract_mm`, `retract_mm_s` | `driver_axis_key` (maps channel cleanly to controller axis slots or future kinematics) |
| **`mix_sessions`** | `name`, `starred`, `target_colour_space`, `target_payload` (JSON), `illuminant`, `requested_volume_ml`, `predicted_lab` (JSON), `predicted_hex`, `predicted_delta_e00`, `status`, `dispensed_at` | `observed_feedback` (JSON — visual delta or corrective additions) |
| **`mix_session_items`** | `mix_session_id`, `channel_id`, `pigment_profile_id`, `volume_ml`, `mass_g`, `stroke_mm`, `dispense_status` | Supports future per-channel retry or gravimetric actual-mass logging |
| **`calibration_records`** | `kind`, `pigment_profile_id`, `channel_id`, `input_measurements` (JSON), `previous_parameters` (JSON), `applied_parameters` (JSON), `applied_at` | `previous_parameters` snapshot enables 1-click rollback |
| **`machine_configs`** | `adapter_type` (`simulator` / `wifi_esp32` / `wifi_moonraker`), `shed_endpoint_url`, `shed_auth_token`, `shed_armed_state`, `shed_armed_at`, `camera_snapshot_url` (nullable), `uncapped_warn_hours` (`12`), `min_dispensable_ml`, `sparsity_weight`, `saunderson_k1`, `saunderson_k2`, `dispense_mode` | Single-row studio config extensible with future stage offsets or scale settings |

---

## 7. Extensibility & Integration Seams for v2+

1. **Swappable Wi-Fi hardware adapters (`MixerHardware::Adapters::Base`):** Swap seamlessly between `Simulator`, `WifiMoonraker`, and `WifiEsp32Json` today, and add future `XyConvergenceStage` (single-blob convergence using spare driver slots) or closed-loop `LoadCell` telemetry behind the same contract.
2. **Cloud / remote-outside-home seam:** If Rails is ever deployed outside your home network (e.g., paired with `artstudio.cloud`), replace direct LAN HTTP pushes with an outbound WebSocket / job-poll tunnel initiated by the shed mini-computer—zero changes to Rails controllers or UI.
3. **Multi-blob remote queuing (v2):** Adding an XY palette stage beneath the nozzles lets `mix_sessions` group into a `PaletteSet`, so you can queue several colours remotely from the house while each lands cleanly on its own waiting palette coordinate.
4. **Art Studio / `colour-eye` local JSON API (`/api/v1`):**
   - `GET /api/v1/status` — gamut summary, shed armed state, and remaining volumes
   - `POST /api/v1/recipes/stage` — solves and stages a target colour on screen for 1-tap confirmation
   - `POST /api/v1/calibrations/spectral` — imports standardized `SpectralMeasurement` JSON
