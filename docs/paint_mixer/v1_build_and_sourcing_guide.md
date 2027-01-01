# Automated Oil Paint Colour Mixer — v1 Sourcing, Printing & Build Guide

This guide translates the [v1 Requirements Specification](file:///Users/j/.gemini/antigravity-cli/brain/d628ca35-eed1-457a-92ae-ce335a1dc568/v1_requirements.md) into a beginner-proof, practical build tailored to three constraints:

- **Printer:** Bambu Lab A1 mini (`180 × 180 × 180 mm` open frame, `80 °C` max bed temp)
- **Skill profile:** Limited hardware/electrical experience (zero soldering, zero crimping, zero mains wiring, zero metal cutting)
- **Sourcing:** 100% **Amazon UK**, split into two low-risk baskets

---

## 1. Core Foolproof Design Principles

Five deliberate architectural choices remove the usual failure points of DIY motion builds:

1. **Zero `240 V AC` Mains Wiring:** Instead of an open-terminal industrial power supply, use a sealed UKCA/CE **`24 V 5 A (120 W)` laptop-style power brick** paired with a female DC barrel-jack screw adapter. All 6 motors draw `~36 W` peak combined, giving `>3×` safety headroom with no exposed mains voltage anywhere.
2. **Zero Soldering & Standalone Shed Wi-Fi Control:** Instead of wiring a bare microcontroller onto a breadboard or tethering a laptop in the shed, pair a plug-in multi-stepper controller board (**BIGTREETECH Octopus V1.1** or **Manta M8P**) with a **Wi-Fi mini-computer featuring an external whip antenna** (for reliable signal through shed walls):
   - **Option A (Zero Firmware Coding — Recommended):** **BIGTREETECH Manta M8P + CB1** (includes external Wi-Fi antenna) + TMC2209 bundle, *or* **Raspberry Pi Zero 2 W / BTT Pi V1.2 (with antenna) + BTT Octopus V1.1**, running pre-built MainsailOS (Klipper + Moonraker HTTP/WebSocket API + optional USB shed webcam).
   - **Option B (ESP32 Wi-Fi Bridge):** **ESP32-S3-WROOM-1U DevKit** (with external IPEX Wi-Fi antenna) wired via a plug-in 4-pin UART cable to the **BTT Octopus V1.1**, running a tiny JSON-over-Wi-Fi bridge to Marlin.
   In both options, drivers, motors, and LED endstops plug into keyed sockets, onboard fuses protect against mistakes, and **`8` driver slots** cover all `6` v1 syringes plus `2` spare axes for v2 single-blob convergence.
3. **Designed for Bambu A1 mini (`180 × 180 × 180 mm`, Open Frame):** Each `~280 mm` actuator is split into **3 compact PETG blocks** (each `< 75 × 70 × 45 mm`) clamped onto pre-cut `8 mm × 250 mm` steel rods. All 3 blocks for one channel print together on a **single A1 mini plate in `~2.5–3 hours`**, with no enclosure or ABS/ASA required.
4. **Zero Heat-Set Inserts & Zero Metal Cutting:** Printed parts use **captive M3/M4 hex-nut slots** instead of soldering-iron brass inserts. Pre-cut `250 mm` rods and `300 mm` / `500 mm` `2020` aluminum extrusions bolt together strictly with metric Allen keys.
5. **Motor-Saving Thrust Bearing Sandwich (`0 N` on Stepper Shaft):** Internal NEMA 17 bearings are only rated for `~10–15 N` axial push. Sandwiching two **`F8-16M` (`8 × 16 × 5 mm`) axial thrust ball bearings** and `8 mm` lock collars onto the `TR8x2` screw routes the entire `100–200 N` extrusion/retraction load straight into the Top Block and steel rods, so the stepper shaft delivers pure rotational torque.

---

## 2. Electrical & Mechanical Topology

### A. Zero-Solder Electrical Chain

```mermaid
flowchart TD
    UKPlug["UK Wall Socket (240V AC)"] --> Brick["Enclosed 24V 5A (120W) Laptop Brick"]
    Brick --> Barrel["Female 5.5x2.1mm Barrel-to-Screw Adapter"]
    Barrel --> Board["Stepper Board (BTT Octopus V1.1 or Manta M8P + 6x TMC2209)"]
    House["Rails Web App (House / Phone / Browser)"] <-->|"Wi-Fi (HTTP + WebSocket JSON)"| ShedNode["Shed Wi-Fi Mini-Computer (CB1 / Pi Zero 2 W / ESP32-S3 + External Antenna)"]
    ShedNode <-->|"Internal Board Link / UART"| Board
    Board -->|"6x Pre-Crimped JST Cables"| Motors["6x NEMA 17 Stepper Motors"]
    Board -->|"6x Pre-Crimped 3-Pin Cables"| Endstops["6x Plug-In PCB Endstops (with LED)"]
```

### B. 3-Block Bambu A1 mini Actuator Cassette (Force Path)

```mermaid
flowchart TD
    Motor["NEMA 17 Motor + 5x8mm Plum Jaw Coupler"] --> TopBlock["Printed Block 1: Top Drive & F8-16M Thrust Bearing Sandwich"]
    TopBlock <-->|"2x 8mm x 250mm Steel Rods (Carry Tension)"| BottomBlock["Printed Block 3: Adjustable Syringe Collar Cradle"]
    TopBlock -->|"TR8x2 Single-Start Screw"| Carriage["Printed Block 2: Plunger Carriage (2x LM8UU + Captive Thumb-Flange Latch)"]
    Carriage --> Syringe["10 mL Luer-Lock Syringe + 14G Conical Tip"]
    BottomBlock -.->|"Captures Barrel Flange"| Syringe
```

---

## 3. Two-Phase Amazon UK Shopping List

Buying in **two phases** keeps risk low:

- **Basket 1 (`~£125–£155`):** Complete electronics controller + **Channel 1** + consumables + `0.01 g` calibration tools. Validate Titanium White extrusion and zero-ooze retraction before buying five more channels.
- **Basket 2 (`~£110–£140`):** Replicates the proven mechanical hardware ×5 and adds the bolt-together `2020` extrusion frame.

> [!WARNING]
> **Four Classic Amazon UK Ordering Traps — Check Before Clicking Buy**
> 1. **`TR8x2` vs. `TR8x8` Leadscrew Trap:** Most Amazon "T8 lead screw" listings are **`Pitch 2mm, Lead 8mm`** (4-start). Do **not** buy `Lead 8mm`—it delivers `4×` less thrust and back-drives when unpowered. The listing **must** explicitly say **`Pitch 2mm, Lead 2mm` (1-start / single-start)**.
> 2. **Springy Slit Coupler Trap:** Avoid cheap 1-piece silver spiral-cut aluminum couplers—they compress like a spring under `150 N` of oil paint load. Buy **`5mm to 8mm` Plum / Spider Jaw Couplers** (3-piece aluminum with red polyurethane spider).
> 3. **Blunt Metal Needle Trap:** Avoid cylindrical stainless-steel blunt needles. Buy **tapered / conical all-plastic smooth-flow Luer-Lock tips** (`12G` ivory `2.1 mm` for `CH1` White / `14G` green `1.6 mm` for `CH2–CH6`).
> 4. **Pneumatic Barrel-Only vs. Manual Plunger Kit Trap:** Industrial `10cc` / `30cc` EFD-style barrels are often sold *without* plunger rods (for compressed-air dispensers). Make sure your listing includes **snap-in manual plunger rods + double-lip wiper pistons** (not bare barrels only!).

### Basket 1 — Controller, Tools & Channel 1 Proof Kit (Amazon UK)

| Item | Exact Amazon UK Search Keywords | Spec to Verify | Qty |
| :--- | :--- | :--- | :---: |
| Controller board & drivers | `BIGTREETECH Octopus V1.1 TMC2209 bundle` (or `Manta M8P CB1 TMC2209 bundle`) | `8×` TMC2209 UART drivers (includes jumper caps & heatsinks); Manta M8P + CB1 combines board and Wi-Fi mini-computer in one | 1 set |
| Shed Wi-Fi mini-computer | Option A: `BTT Pi V1.2` / `Raspberry Pi Zero 2 W` + `32GB microSD` — Option B: `ESP32-S3 DevKit external antenna IPEX` | External whip antenna strongly recommended for garden-shed Wi-Fi signal (skip if choosing Manta M8P + CB1 bundle) | 1 set *(~£12–£28)* |
| Optional physical Arm button | `16mm momentary push button pre-wired` | Plugs into spare endstop slot (`STOP6`) so you can press **Arm Shed** physically before leaving the shed | 1 pc *(optional, ~£7)* |
| `24 V` enclosed power brick | `24V 5A 120W power supply adapter UK plug 5.5x2.1mm` | UK 3-pin plug, UKCA/CE marked, `5.5 × 2.1 mm` barrel | 1 pc |
| Barrel screw adapter | `5.5x2.1mm female DC barrel jack to screw terminal 16AWG` | Rated `>= 5 A`, pre-stripped red (`+`) / black (`-`) pigtail | 1 pc |
| Stepper motor (Ch 1) | `NEMA 17 stepper motor 42-40 1.5A 0.45Nm 1m cable` | `40 mm` body (`42-40`), `1.5–1.7 A`, `>= 0.42 N·m`, pre-crimped 4-pin cable | 1 pc *(or 3/5-pack if cheaper)* |
| Leadscrew + nut (Ch 1) | `T8 lead screw 250mm pitch 2mm lead 2mm` | **Single-start `Lead 2mm`**, includes brass or POM flange nut | 1 pc |
| Rigid jaw coupler (Ch 1) | `5mm to 8mm plum flexible jaw shaft coupler D20L25` | 3-piece aluminum + red spider insert | 1–2 pack |
| Axial thrust bearings | `F8-16M axial thrust ball bearings 8x16x5mm` | `8 mm` ID × `16 mm` OD × `5 mm` thick (10-pack covers all 6 channels) | 1 pack |
| Screw lock collars | `8mm bore set screw shaft collar` | `8 mm` ID, Allen grub screw (`2` per channel; 12-pack covers all 6) | 1 pack |
| Linear steel rods (Ch 1) | `8mm x 250mm linear motion rod chrome steel shaft` | Hardened chrome-plated `8 mm` OD × `250 mm` long | 2 pcs |
| Linear ball bearings | `LM8UU 8mm linear ball bearings` | `8 mm` ID × `15 mm` OD × `24 mm` long (12-pack covers all 6 channels) | 1 pack |
| Homing endstops | `3D printer mechanical endstop limit switch 3-pin cable` | Red PCB module with onboard indicator LED + `1 m` cable | 6-pack *(covers all 6)* |
| Industrial paste barrels (Ch 1 White `30cc`) | `30cc industrial dispensing syringe barrel wiper piston plunger manual Luer lock` | EFD/Optimum-compatible zero-draft thick-wall PP (`ID 22.48 mm`, `OD 26.0 mm`, double-lip wiper piston + **snap-in plunger rod** included) | 10-pack |
| Industrial paste barrels (Ch 2–6 `10cc`) | `10cc industrial dispensing syringe barrel wiper piston plunger manual Luer lock` | EFD/Optimum-compatible zero-draft thick-wall PP (`ID 15.75 mm`, `OD 19.05 mm`, double-lip wiper piston + **snap-in plunger rod** included) | 20–50 pack |
| Conical dispensing tips | `tapered plastic dispensing tips Luer lock assorted 12G 14G 16G` | Smooth-flow conical polyethylene/polypropylene (`12G` ivory for `CH1`, `14G` green for `CH2–CH6`), NOT metal blunt | 1 pack |
| Idle caps & refill coupler | `Luer lock syringe tip caps` and `female to female Luer lock coupler` | Airtight twist-on caps + coupler for tube-to-syringe refilling | 1 pack each |
| Filament | `PETG filament 1.75mm 1kg` (eSUN / SUNLU / Overture) | `1 kg` spool prints all 6 channels comfortably | 1 spool |
| Fastener assortment | `M3 M4 stainless socket head cap screw hex nut assortment kit` + `M3 Nyloc` | Include **`M3 × 25 mm`** bolts (brass nut through `Block 2`) + **`M3` Nyloc locknuts** for the `95°` quick-release latch hinges | 1 box + pack |
| Measurement & hand tools | `0.01g digital pocket scale 200g`, `150mm digital vernier caliper`, `metric Allen key set 1.5-5mm` | Skip any you already own | 1 each |

### Basket 2 — Channels 2–6 Expansion & Bolt-Together Frame (Amazon UK)

Order Basket 2 only **after** Channel 1 passes the wet Titanium White test.

| Item | Exact Amazon UK Search Keywords | Spec to Verify | Qty |
| :--- | :--- | :--- | :---: |
| Stepper motors (Ch 2–6) | Same listing as Basket 1 | `42-40`, `>= 0.42 N·m`, pre-crimped `1 m` cable | 5 pcs |
| Leadscrews + nuts (Ch 2–6) | `T8 lead screw 250mm pitch 2mm lead 2mm` | **Single-start `Lead 2mm`** matching Basket 1 | 5 pcs |
| Jaw couplers (Ch 2–6) | `5mm to 8mm plum flexible jaw shaft coupler D20L25` | Matches Basket 1 | 5 pcs |
| Linear steel rods (Ch 2–6) | `8mm x 250mm linear motion rod chrome steel shaft` | Matches Basket 1 (`2` rods per channel) | 10 pcs |
| Horizontal frame rails | `2020 aluminum extrusion profile 500mm` | V-slot or T-slot `20 × 20 mm` (crossbars holding 6 cassettes at `~65–70 mm` pitch) | 4-pack |
| Pillars & stabilizer feet | `2020 aluminum extrusion profile 400mm` | `2` vertical uprights + `2` deep base stabilizer feet (clears `CH1` `30 cc` barrel + `250 mm` rods with `56 mm` under tips) | 4-pack |
| Frame brackets & T-nuts | `2020 corner bracket set M5 T-nuts bolts` | Cast L-brackets + drop-in/hammer-head M5 T-nuts + `M5 × 8–10 mm` bolts | 20-pack kit |

---

## 4. Bambu Lab A1 mini 3D-Printing Strategy

Use **PETG** on the A1 mini Textured PEI plate (`~240 °C` nozzle / `70 °C` bed): it prints cleanly on an open frame, resists creep under continuous bolt clamping, and shrugs off linseed/walnut oil and odourless mineral spirits (avoid bare PLA in load-bearing clamps).

### Recommended Bambu Studio Settings

| Setting | Value | Reason |
| :--- | :--- | :--- |
| **Base preset** | `0.20mm Strength @BBL A1M` (`0.4 mm` nozzle) | Good layer adhesion and dimensional consistency |
| **Wall loops** | `5` (`6` on Top Thrust Block & Syringe Cradle) | Perimeters carry far more tensile load than infill |
| **Top / Bottom shells** | `5` layers each | Prevents crushing beneath washers and lock collars |
| **Sparse infill** | `35–40% Gyroid` | Isotropic stiffness without nozzle-scraping grid crossings |
| **Cooling fan** | Lowered per PETG default (max `30–50%` overhangs) | Maximizes layer-to-layer bond strength |
| **Brim** | Auto / `5 mm` outer if corners lift | Keeps long flat edges crisp on open-frame prints |

### Orientation & Tolerance Rules

- **Rod clamp holes:** Orient holes vertically (or with `45°` teardrop roofs when horizontal) so clamping bolts pull across continuous perimeter loops rather than prying layers apart.
- **Syringe U-cradle & plunger latch:** Print flat so push and retract forces press **into** layer planes instead of delaminating them.
- **Calipers before final print:** Measure your actual Amazon UK syringe barrel OD, flange thickness, and `LM8UU` OD (`~15.0 mm`) with the digital calipers first. Feed those numbers into our parametric CAD script so every sliding and press fit works straight off the A1 mini plate without sanding.
- **Clip-in `4–6 mm` remote palette elevation tray:** Also print a simple flat PETG spacer tray (split to fit the `180 mm` A1 mini bed) that lifts your palette paper `4–6 mm` below the nozzle plane. When you dispense remotely from the house, each extruded paste ribbon touches down and anchors cleanly onto its own spot without manual touch-off; pull it straight off once you reach the shed.

---

## 5. Foolproof Electrical Safety & 6-Step Bring-Up

> [!CAUTION]
> **Three Non-Negotiable Electrical Safety Rules**
> 1. **Never plug or unplug a stepper motor cable while `24 V` power is ON.** Unplug the brick from the UK wall socket and wait `10 seconds` until all board LEDs go completely dark before touching any motor plug—hot-unplugging destroys TMC2209 drivers via inductive kickback.
> 2. **Verify Red (`+`) and Black (`-`) polarity before first power-up.** Check the markings printed on the Octopus `DCIN (+ / -)` screw terminal against your barrel-jack adapter wires, and remove the **`USB Power` jumper** after initial firmware flashing so the `24 V` brick cleanly powers the board.
> 3. **Never test motor direction with a syringe loaded.** Always run first homing and jog checks with the carriage parked safely mid-screw.

### Step 1 — Bare-Desk Electronics Smoke Test (`~15 min`)
- Seat **1× TMC2209 driver** (check `EN` / `DIR` pin labels match the silkscreen—never plug it in backwards!) and **1× UART jumper cap** on **`MOTOR0`**.
- Plug **1× loose NEMA 17 motor** into `MOTOR0` and **1× PCB endstop** into `STOP0` (double-check `S / G / V` pin order).
- Connect the `24 V` brick (`DCIN`) and power up your standalone shed Wi-Fi mini-computer (CB1 / Pi / ESP32-S3). Confirm the status LED turns on with no unusual warmth or smell.

### Step 2 — Wi-Fi Mini-Computer & Firmware Bring-Up (Zero-Headache Path)
- **Option A (Pi / CB1 + Moonraker):** Image **MainsailOS** onto the `32 GB` microSD card using Raspberry Pi Imager (enter your shed Wi-Fi SSID/password and hostname `paint-shed` during imaging), copy `firmware.bin` onto the controller board microSD, reboot, and confirm **`http://paint-shed.local`** opens in your browser over home Wi-Fi. Every Octopus/Manta pin (`STEP`, `DIR`, `UART`, `DIAG`, `ENDSTOP`) is already published in BIGTREETECH's official template.
- **Option B (ESP32-S3 + Octopus):** Flash our lightweight Wi-Fi JSON bridge onto the ESP32-S3 with your home Wi-Fi credentials, connect the 4-pin UART cable to the Octopus, and confirm `http://paint-shed.local/status` responds over Wi-Fi.
- **Verify endstop:** Press the switch arm with your finger → its red LED lights up and the web UI reports `TRIGGERED`.
- **Verify motor:** Command `1` full rotation at low current (`~0.8 A`). If the motor buzzes or vibrates in place without turning, power down, wait `10 seconds`, and swap the **middle two wires (`pins 2 & 3`)** inside the 4-pin JST motor plug using fine tweezers (a common NEMA 17 coil-pair order quirk).

### Step 3 — Print & Assemble Channel 1 Cassette (`~Half Day`)
- Print all 3 PETG blocks (`Top Drive Block`, `Plunger Carriage`, `Syringe Collar Cradle`) together on one A1 mini plate (`~2.5–3 hours`).
- Press M3/M4 hex nuts into their captive pockets, slide the `2× LM8UU` bearings onto the `8 mm × 250 mm` rods, and install the `TR8x2` screw through the **Top Block** with one `F8-16M` thrust bearing and `8 mm` lock collar on **each** side.
- Tighten both `8 mm` lock collars firmly against the thrust bearings (just snug enough for free rotation with **zero** up/down axial play), then attach the NEMA 17 with the `5 × 8 mm` plum jaw coupler.

### Step 4 — Dry Motion & Homing Test
- Park the carriage mid-screw and mount the red PCB endstop at the top travel limit.
- Jog `10 mm` **up** and confirm motion moves *toward* the endstop (if inverted, flip the motor `dir_pin` in firmware config—no rewiring needed).
- Run `HOME` and confirm clean stop/re-touch (`y = 323 mm` on `CH1` `30 cc`, **`y = 272 mm` on `CH2–CH6` `10 cc`**!), then jog across the empty stroke (`0` to `75.6 mm` for `30 cc` / `0` to `51.5 mm` for `10 cc`) checking for smooth, binding-free travel.

### Step 5 — Wet Titanium White & `0.01 g` Scale Calibration
- Optionally condition stiff tube paints down to your softest tube's viscosity using a **weighed ratio (`~5–12%`) of non-alkyd thixotropic gel medium** (e.g., Rublev Oleogel — *avoid* runny liquid oil/solvent to prevent gravity weeping) and record that ratio per channel.
- Front-load a `30 cc` industrial barrel with Titanium White (`PW6`) + double-lip wiper piston so zero air pockets remain; snap in the molded cruciform plunger rod.
- Twist on a **`12G (2.1 mm)` ivory tapered tip** (`14G` green on `10 cc` `CH2–CH6`), latch bayonet ear-flange and thumb disc into the printed `95°` amber gates, and place a tared cup on the `0.01 g` pocket scale beneath the tip.
- Run stepped dispense tests (`0.05 mL`, `0.20 mL`, `0.50 mL`) starting from **`prime_mm = 0.45`**, **`retract_mm = 0.45`** until:
  - Extrusion finishes smoothly with zero motor stall
  - Post-retraction nozzle ooze stays `< 2 mg` over `5 minutes`
  - Repeated doses hit `±3%` / `±0.01 g`

### Step 6 — Scale to 6 Channels & Calibrate Palette
- Order **Basket 2** from Amazon UK.
- Batch-print the remaining 5 cassette sets on the A1 mini (`1` cassette per plate).
- Bolt the `2020` extrusion frame together on a flat table using only a metric Allen key; mount all 6 cassettes at `~65–70 mm` centre-to-centre pitch with `>= 50 mm` clear underneath the tips.
- Label every motor and endstop cable **`CH1`–`CH6`**, insert the remaining `5×` TMC2209 drivers with `24 V` **OFF**, configure all 6 channels in firmware, and run the local mixer app's gravimetric + tint-strength calibration wizard.
