/**
 * High-Definition 1:1 mm Three.js Orthographic CAD Model & Plunger-Drive Lab
 * for the v1 6-Channel Linear Oil Paint Colour Mixer (artstudio.cloud).
 *
 * Upgraded for industrial zero-draft paste-dispensing Luer-Lock barrels:
 *  - CH1 Titanium White (PW6): 30 cc (ID 22.48 mm, OD 26.0 mm, 1.76 mm wall, 75.6 mm stroke)
 *  - CH2-CH6 Colours: 10 cc (ID 15.75 mm, OD 19.05 mm, 1.65 mm wall, 51.5 mm stroke)
 *  - SmoothFlow-style double-lip HDPE wiper pistons + snap-in industrial cruciform rods
 *  - True dual-plane cassette (ZERO leadscrew-through-syringe collision):
 *      * Rear actuator plane z = 0.0 mm: twin 8x250 mm chrome rods (y = 142..392)
 *        + single-start TR8x2 x 250 mm leadscrew (y = 132..382)
 *      * Front syringe plane z = +28.0 mm: 4.0 mm solid PETG web separating the
 *        D22 brass flange nut (z <= +11) from the 30 cc thumb pad / barrel (z >= +15)
 *  - 400 mm 2020 uprights + feet & 500 mm crossbars (y = 10, 184, 348 mm) — zero metal cutting
 *  - Lane-safe 95 deg forward-swinging amber quick-release gates (clear inside 65 mm pitch)
 *  - Per-channel top homing endstops (y = 323 on 30 cc CH1; y = 272 on 10 cc CH2-6)
 *  - Nominal 0.45 mm (+81 deg) Prime & -0.45 mm (-81 deg) Anti-Ooze Retract enabled by
 *    1.65-1.76 mm zero-draft barrel walls and rigid double-lip wiper pistons.
 */

import * as THREE from '../assets/vendor/three.module.min.js';

export const BENCH_PROCESS_STAGES = [
  {
    id: 'wifi',
    label: 'Wi-Fi Command',
    camera: 'electronics',
    focusParts: ['antenna', 'board'],
    summary: 'artstudio.cloud queues one bounded atomic JSON dispense command; the CB1 external Wi-Fi whip antenna receives it over HTTPS.',
    mechanical: 'All 4 motion parameters (prime, extrude, dwell, retract) arrive together so a shed Wi-Fi drop mid-move never leaves paint oozing.',
  },
  {
    id: 'power',
    label: '24V & TMC2209',
    camera: 'electronics',
    focusParts: ['psu', 'barrel', 'board', 'cables'],
    summary: 'The enclosed 24V 5A UK laptop brick feeds DCIN through the female barrel adapter; the active channel’s blue-heatsink TMC2209 driver energizes its NEMA 17.',
    mechanical: 'UART sets ~0.9 A run current only while moving and drops idle hold current near zero so motors never warm up your oil paint.',
  },
  {
    id: 'priming',
    label: 'Phase 1: Prime (+0.45 mm)',
    camera: 'thrust',
    focusParts: ['motor', 'coupler', 'thrust', 'leadscrew', 'brass_nut', 'rods'],
    summary: 'The NEMA 17 turns +81° (+0.225 rev) driving the 3-jaw red-spider plum coupler and TR8×2 leadscrew to recover the crisp −0.45 mm retraction and pressurize the paste.',
    mechanical: 'Thick-wall 0.69 MPa industrial barrels + rigid double-lip wiper pistons need almost half the prime/retract stroke of squishy medical syringes.',
  },
  {
    id: 'extruding',
    label: 'Phase 2: Metered Extrude',
    camera: 'plunger',
    focusParts: ['carriage', 'brass_nut', 'lm8uu', 'plunger_head', 'wiper_piston', 'syringe', 'nozzle'],
    summary: 'Guided by two LM8UU linear bearings, stepped Block 2 pushes the industrial cruciform rod and cyan double-lip wiper piston down cleanly through the zero-draft barrel.',
    mechanical: 'Top-mounted brass TR8×2 T-flange nut drives downward extrusion in pure PETG face compression; twin LM8UU sleeves react the 28 mm offset pitching moment cleanly.',
  },
  {
    id: 'dwelling',
    label: 'Phase 3: Dwell (450 ms)',
    camera: 'nozzle',
    focusParts: ['syringe', 'wiper_piston', 'nozzle', 'nose_guide'],
    summary: 'The leadscrew pauses for 450 ms while paste pressure equalizes across the tapered conical nozzle.',
    mechanical: 'Prevents slight under-dosing on stiff artist paints like Titanium White (PW6) and Raw Umber.',
  },
  {
    id: 'retracting',
    label: 'Phase 4: Anti-Ooze Retract (−0.45 mm)',
    camera: 'plunger',
    focusParts: ['leadscrew', 'brass_nut', 'carriage', 'plunger_latch', 'plunger_head', 'wiper_piston', 'cradle', 'nozzle'],
    summary: 'The TR8×2 screw reverses −81° sharply. Block 2’s lower U-fork pulls the snap-in rod upward while Block 3 locks the bayonet ear-flange — zero drool (< 2 mg).',
    mechanical: 'Single-start TR8×2 (Lead 2 mm) is self-locking so driver power drops cleanly without pressurized paste back-driving the screw.',
  },
  {
    id: 'waiting',
    label: 'Waiting on Palette',
    camera: 'whole',
    focusParts: ['tray', 'stop6', 'antenna'],
    summary: 'Measured paint mounds sit cleanly spaced 65 mm apart on the neutral grey tray (z = +28 mm). The shed agent sleeps so artstudio.cloud scales to zero until you collect the palette.',
    mechanical: 'Slide the waiting tray out when you arrive in the shed and blend the pre-measured piles with a palette knife.',
  },
];

export const V1_PLUNGER_CYCLE_STAGES = [
  {
    id: 'prime',
    num: 1,
    duration: 1.5,
    label: 'Prime (+0.45 mm / +81°)',
    summary: 'Screw turns +81° (+0.225 rev) to recover retraction and bring conditioned oil paint to its yield stress.',
    mechanical: 'Coupler jaws, lock-collar grub screws, and screw helix turn strictly together (+81° = +0.45 mm); F8-16M balls orbit at half speed (+40.5°).',
  },
  {
    id: 'extrude',
    num: 2,
    duration: 2.5,
    label: 'Extrude (+2.4 mm / +1.20 rev)',
    summary: 'Stepped Block 2 presses directly on the industrial thumb-pad, driving the cyan double-lip SmoothFlow wiper piston smoothly.',
    mechanical: '1.65–1.76 mm zero-draft barrel walls cut hoop expansion; top-mounted brass T-flange nut pushes into solid PETG in pure compression.',
  },
  {
    id: 'dwell',
    num: 3,
    duration: 1.2,
    label: 'Viscous Dwell (450 ms)',
    summary: 'Leadscrew holds rock-steady so minimal residual wall/tip compliance equalizes cleanly.',
    mechanical: 'Zero axial creep because single-start TR8×2 (Lead 2 mm) is mechanically self-locking.',
  },
  {
    id: 'retract',
    num: 4,
    duration: 1.8,
    label: 'Anti-Ooze Retract (−0.45 mm / −81°)',
    summary: 'Motor reverses −81° sharply. Compare 0.08 mm captive lock vs. "Test 1.2 mm Latch Slop"!',
    mechanical: 'With rigid wiper pistons needing just 0.45 mm retract, ANY slop > 0.3 mm swallows the entire anti-ooze move — keeping the piston stuck and causing tip drool.',
  },
];

export const V1_DESIGN_CHECKS = [
  {
    id: 'offset_moment',
    title: '1. Offset Dual-Plane Screw (28 mm) & Anti-Tilt Moment',
    severity: 'warn',
    camera: 'plunger',
    highlight: ['leadscrew', 'brass_nut', 'lm8uu', 'carriage'],
    demoHint: null,
    problem: 'A 30 cc industrial barrel (OD 26 mm, ear-flange 43 mm) cannot sit coaxially under the TR8×2 screw. Offsetting syringes +28 mm forward clears the D22 brass nut by a solid 4.0 mm PETG web, introducing up to 4.82 N·m peak moment at unthinned load (~3.4 N·m with gel medium).',
    fix: 'Rear drive plane sits at z = 0 (rods x = ±21 mm, screw x = 0) and front syringe plane sits at z = +28 mm. Twin 24 mm LM8UU bearings react the cantilever moment cleanly so the double-lip wiper piston slides straight without cocking.',
  },
  {
    id: 'captive_retract',
    title: '2. Bi-Directional Thumb-Flange Lock (< 0.10 mm Slop)',
    severity: 'warn',
    camera: 'plunger',
    highlight: ['carriage', 'plunger_latch', 'plunger_head', 'wiper_piston'],
    demoHint: 'cycle',
    problem: 'Industrial zero-draft barrels and rigid double-lip wipers cut required retraction down to −0.45 mm — meaning even 0.5 mm of pocket slop swallows 100% of anti-ooze relief!',
    fix: 'Block 2 encloses the snap-in plunger thumb disc between a solid upper thrust ceiling and lower U-fork shelf with 0.08 mm nominal play. Toggle "Test 1.2 mm Latch Slop" while cycling to watch the piston stay stuck and ooze.',
  },
  {
    id: 'cruciform_swap',
    title: '3. 95° Lane-Safe Gate & 10 cc Snap-In Reducer',
    severity: 'info',
    camera: 'plunger',
    highlight: ['plunger_latch', 'reducer_10ml', 'plunger_head', 'cradle'],
    demoHint: 'latches',
    problem: 'A 110° side-swinging gate sweeps near adjacent channels at 65 mm pitch, and 10 cc plunger discs (D18.4 mm) rattle inside a universal 30 cc pocket (D25.0 mm).',
    fix: 'Amber-accented keeper gates stop at 95° pointing straight forward (+Z) inside each channel’s own 65 mm lane. CH2–CH6 snap in a teal 10 cc step-reducer collar so all 6 carriages print identically.',
  },
  {
    id: 'nut_and_thrust',
    title: '4. Top-Compression Brass Nut & 0 N Motor Shaft Load',
    severity: 'info',
    camera: 'thrust',
    highlight: ['coupler', 'thrust', 'topblock', 'brass_nut'],
    demoHint: null,
    problem: 'Underside flange nuts put high extrusion thrust into pulling M3 screws out of PETG; axial thrust into the NEMA 17 destroys its ~15 N internal motor bearings.',
    fix: 'Brass T-flange sits FLUSH on top of Block 2’s rear deck (pure face compression) with 4× M3×25 bolts into captive underside hex nuts. Dual F8-16M thrust bearings + 8 mm collars isolate 100% of load from the NEMA 17 shaft.',
  },
  {
    id: 'barrel_support',
    title: '5. Stepped 30 cc / 10 cc Bayonet Cradles & Wiper Pistons',
    severity: 'info',
    camera: 'nozzle',
    highlight: ['cradle', 'nose_guide', 'syringe', 'wiper_piston', 'nozzle'],
    demoHint: null,
    problem: 'Industrial 30 cc barrels (114 mm tall) are 27 mm taller than 10 cc barrels (87 mm), and medical rubber domes compress under oil paste. Leaving the bottom of a 250 mm screw unsupported invites whip.',
    fix: 'CH1’s Block 3 steps up +27 mm (slot y = 210.9..213.9) while CH2–CH6 sit at y = 183.9..186.5 — keeping all 6 nozzle tips co-planar at y = 56 mm (5 mm above tray). Cyan double-lip HDPE wipers scrape cleanly with zero dome squish, and the Lower Nose Guide stabilizes both barrel and screw tail.',
  },
  {
    id: 'a1_mini_plate',
    title: '6. Per-Channel Homing Safety & A1 mini Single-Plate Fit',
    severity: 'info',
    camera: 'cassette',
    highlight: ['topblock', 'carriage', 'cradle', 'endstop'],
    demoHint: 'plate',
    problem: 'If CH2–CH6 (10 cc, 51.5 mm stroke) homed all the way up to CH1’s 30 cc endstop height (y = 323 mm), the 10 cc wiper piston would be yanked right out of its barrel!',
    fix: 'Per-channel endstops sit at y = 323 mm on CH1 (30 cc) and y = 272 mm on CH2–CH6 (10 cc), keeping every wiper >= 23 mm safely inside its barrel. All 4 PETG blocks still nest flat inside the amber 180×180 mm A1 mini plate.',
  },
];

export const ASSEMBLY_STEPS = [
  {
    id: 'frame',
    stepNum: 1,
    title: 'Bolt Together the 400 mm 2020 Aluminum Frame',
    camera: 'whole',
    explode: 0.20,
    highlight: ['frame'],
    parts: [
      '2× 400 mm base feet (z = −185..+215) + 1× 500 mm rear tie-bar (y = 10)',
      '2× 400 mm vertical uprights (x = ±215 mm, y = 20..420, z = −38 mm)',
      'Lower crossbar (y = 184 mm) + Upper crossbar (y = 348 mm) + L-brackets & M5 T-nuts',
    ],
    tool: 'Metric Allen key (3 mm / 4 mm) — zero metal cutting or drilling',
    tip: 'Keep front access clear below the y = 56 mm nozzle tips so the waiting tray slides out smoothly.',
  },
  {
    id: 'rods-cradle',
    stepNum: 2,
    title: '250 mm Rods, Stepped Block 3 & Lower Nose Guide',
    camera: 'nozzle',
    explode: 0.42,
    highlight: ['rods', 'cradle', 'nose_guide'],
    parts: [
      '2× 8 mm × 250 mm chrome rods (y = 142..392 mm, z = 0)',
      'Block 3 bayonet ear-flange cradles (CH1 +27 mm stepped 30 cc; CH2–6 10 cc)',
      'Lower Nose Guide + loose 8.5 mm POM anti-whip bushing (y = 142..154 mm)',
    ],
    tool: 'Metric Allen keys — press M3/M4 hex nuts straight into printed pockets',
    tip: 'Confirm CH1’s raised cradle aligns its 30 cc tip flush with all five 10 cc tips at y = 56.0 mm.',
  },
  {
    id: 'carriage',
    stepNum: 3,
    title: 'Universal Block 2 Carriage, LM8UU & Brass TR8×2 Nut',
    camera: 'plunger',
    explode: 0.50,
    highlight: ['carriage', 'lm8uu', 'brass_nut', 'plunger_latch', 'reducer_10ml', 'leadscrew'],
    parts: [
      'PETG Block 2 stepped dual-plane carriage (28 mm offset, +12 mm rear deck)',
      '2× LM8UU linear bearings (greased!) + split clamp bolts & captive M3 nuts',
      'TR8×2 single-start screw (250 mm) + top-mounted brass T-flange nut (4× M3×25)',
      '95° lane-safe amber keeper gate + teal 10 cc step-reducer collar (CH2–CH6)',
    ],
    tool: '2.5 mm & 3 mm Allen keys + digital calipers',
    tip: 'Use M3 Nyloc nuts on the amber gate hinge pivots so cold retraction cycles never loosen them.',
  },
  {
    id: 'thrust',
    stepNum: 4,
    title: 'Block 1 & Dual F8-16M Thrust Bearing Sandwich',
    camera: 'thrust',
    explode: 0.58,
    highlight: ['topblock', 'thrust'],
    parts: [
      'PETG Block 1 open-front drive housing (y = 338..358 mm deck)',
      '2× F8-16M axial thrust ball bearings (y = 333..338 & 358..363 mm)',
      '2× 8 mm black-oxide lock collars (y = 327..333 & 363..369 mm)',
    ],
    tool: '2 mm Allen key for collar grub screws',
    tip: 'Snug both 8 mm collars evenly against the F8-16M bearings for zero axial play and 0 N on the motor shaft.',
  },
  {
    id: 'motor-endstop',
    stepNum: 5,
    title: 'NEMA 17, Red-Spider Coupler & Per-Channel Endstops',
    camera: 'thrust',
    explode: 0.38,
    highlight: ['motor', 'coupler', 'endstop'],
    parts: [
      'NEMA 17 (42-40, >= 0.42 Nm) bolted on y = 400..405 mm faceplate',
      '5×8 mm 3-jaw aluminum plum coupler + red 6-lobe spider (y = 372..397 mm)',
      'Red PCB homing endstops: y = 323 mm (CH1 30 cc) / y = 272 mm (CH2–6 10 cc)',
    ],
    tool: 'M3 bolts + Allen keys',
    tip: 'Double-check CH2–CH6 endstops sit at y = 272 mm BEFORE homing a loaded 10 cc barrel!',
  },
  {
    id: 'electronics',
    stepNum: 6,
    title: 'Manta M8P + CB1, TMC2209s & Safe 24V Brick',
    camera: 'electronics',
    explode: 0.25,
    highlight: ['board', 'antenna', 'psu', 'barrel', 'cables', 'stop6'],
    parts: [
      'BIGTREETECH Manta M8P V2.0 + snap-on CB1 + black heatsink + whip antenna',
      '6× TMC2209 UART drivers + blue heatsinks + 1 UART jumper cap each',
      'Sealed 24V 5A UK laptop brick + female 5.5×2.1 mm barrel-to-screw adapter',
    ],
    tool: 'Small flathead screwdriver (only for the two 24V DCIN screw terminals)',
    tip: 'SAFETY: Unplug 24V and wait 10 s until LEDs go dark before touching any motor plug.',
  },
  {
    id: 'syringe-tray',
    stepNum: 7,
    title: '30 cc / 10 cc Paste Barrels, Wipers & 5 mm Tray',
    camera: 'nozzle',
    explode: 0.0,
    highlight: ['syringes', 'wiper_piston', 'plunger_head', 'nozzles', 'tray', 'scale'],
    parts: [
      'CH1 30 cc + CH2–CH6 10 cc zero-draft industrial polypropylene barrels (z = +28 mm)',
      'SmoothFlow double-lip HDPE wiper pistons + snap-in cruciform plunger rods',
      '12G (ivory CH1) / 14G (green CH2–6) tapered tips + red caps + 5 mm tray',
    ],
    tool: 'Female-to-female Luer coupler for air-free paint loading',
    tip: 'Close both 95° amber front gates after seating bayonet ear-flanges and snap-in thumb discs.',
  },
];

export const FAULT_SCENARIOS = [
  {
    id: 'forgotten_cap',
    severity: 'error',
    title: 'StallGuard Fault: Forgotten Cap or Skinned Nozzle',
    camera: 'nozzle',
    parts: ['nozzle', 'board'],
    wholeParts: ['nozzles', 'board'],
    symptom: 'Dispense stops immediately during priming with "Blocked nozzle / forgotten tip cap".',
    causes: [
      'Twist-on crimson Luer-Lock tip cap was left installed before arming the shed.',
      'Fast-drying umber/earth or alkyd gel skinned inside the tip after hours uncapped.',
      'Narrow cylindrical metal needle was fitted instead of a 12G/14G tapered plastic cone.',
    ],
    fix: 'Remove the red tip cap (or twist on a fresh tapered tip), run a 0.05 mL Test Shot in Syringe Rack, and re-arm.',
  },
  {
    id: 'motor_buzz',
    severity: 'warn',
    title: 'Motor Buzzes / Vibrates Without Spinning',
    camera: 'thrust',
    parts: ['motor', 'cables'],
    wholeParts: ['motors', 'cables'],
    symptom: 'NEMA 17 hums or chatters in place when jogged instead of rotating.',
    causes: [
      'Coil pairs on pins 2 & 3 of the 4-pin JST motor cable are swapped relative to the Manta M8P header.',
    ],
    fix: 'UNPLUG 24V POWER and wait 10 s until LEDs go dark. Swap the middle two pins (2 & 3) inside the white 4-pin JST motor plug.',
  },
  {
    id: 'ooze',
    severity: 'warn',
    title: 'Paint Oozes / Drools After Dispense Finishes',
    camera: 'plunger',
    parts: ['nozzle', 'syringe', 'wiper_piston', 'carriage', 'plunger_latch', 'plunger_head', 'cradle'],
    wholeParts: ['nozzles', 'syringes'],
    symptom: 'More than ~2 mg of oil paste creeps out of the nozzle during the 5 min after retraction.',
    causes: [
      'Air bubble trapped beneath the wiper piston during filling.',
      'Slop (> 0.30 mm) inside the thumb-pad pocket swallows the crisp −0.45 mm retract move.',
      'Over-thinned with liquid oil instead of a thixotropic gel medium (causes gravity weeping).',
    ],
    fix: 'Purge air cleanly past the wiper, verify tight 0.08 mm pocket / teal 10 cc reducer, or bump retract_mm by +0.20 mm in Calibration.',
  },
  {
    id: 'backlash',
    severity: 'warn',
    title: 'Inconsistent Small Shots / Springy Backlash',
    camera: 'thrust',
    parts: ['coupler', 'thrust', 'brass_nut'],
    wholeParts: ['motors'],
    symptom: 'Repeated 0.05 mL shots vary by > 0.02 g on the 0.01 g pocket scale.',
    causes: [
      'An 8 mm shaft collar slipped, leaving axial play across the F8-16M thrust bearing sandwich.',
      'Spiral-slit flexible coupler used instead of a rigid 5×8 mm red-spider jaw coupler.',
      'Loose M3×25 bolts on the top-mounted brass TR8×2 flange nut.',
    ],
    fix: 'Re-tighten both 8 mm lock collars snugly against F8-16M bearings, check brass nut M3 bolts, and confirm 3-jaw red-spider plum coupler.',
  },
  {
    id: 'wrong_screw',
    severity: 'error',
    title: 'Motor Stalls on Titanium White or Creeps When Idle',
    camera: 'cassette',
    parts: ['leadscrew', 'motor', 'brass_nut'],
    wholeParts: ['syringes', 'motors'],
    symptom: 'Skips steps extruding stiff Titanium White (PW6) or back-drives when motor disables.',
    causes: [
      '4-start TR8×8 (Lead 8 mm) screw installed instead of single-start TR8×2 (Lead 2 mm).',
      'Missing UART jumper cap under TMC2209 or run_current < 0.8 A.',
    ],
    fix: 'Verify single-start TR8×2 (1 thread helix, 2 mm/rev, self-locking) and confirm 1 UART jumper under every TMC2209.',
  },
  {
    id: 'wifi_drop',
    severity: 'error',
    title: 'Shed Offline or Weak Garden-Shed Wi-Fi',
    camera: 'electronics',
    parts: ['antenna', 'board'],
    wholeParts: ['antenna', 'board'],
    symptom: 'Top bar shows "Shed Offline / Agent Sleeping" or remote jobs wait without starting.',
    causes: [
      'External U.FL Wi-Fi whip antenna unseated or tucked behind aluminum 2020 rail.',
      'shed_agent.py is sleeping (normal when disarmed!) or token rotated.',
    ],
    fix: 'Keep whip antenna vertical & clear of aluminum rails, press STOP6 / start shed_agent.py, and check your Shed Device Token.',
  },
  {
    id: 'no_power',
    severity: 'error',
    title: 'No Board LEDs / Dead Controller',
    camera: 'electronics',
    parts: ['psu', 'barrel', 'board'],
    wholeParts: ['psu', 'barrel', 'board'],
    symptom: 'Manta M8P stays completely dark when the 24V UK laptop brick is plugged in.',
    causes: [
      'Red (+) and Black (−) wires swapped at the female barrel-to-screw adapter.',
      'Yellow 15A automotive blade fuse blown or USB-power jumper still installed.',
    ],
    fix: 'Unplug UK brick, verify center-positive Red → DCIN (+) and Black → DCIN (−), check 15A fuse, and remove USB-power jumper.',
  },
  {
    id: 'endstop',
    severity: 'warn',
    title: 'Homing Fails / Limit Switch Never Triggers',
    camera: 'thrust',
    parts: ['endstop', 'cables', 'carriage'],
    wholeParts: ['board', 'cables'],
    symptom: 'Carriage hits Block 1 lower lock collar (or pulls a 10 cc piston too high) when running Home.',
    causes: [
      '3-pin endstop plug seated in wrong STOP header or reversed S/G/V orientation.',
      '10 cc endstop accidentally mounted at CH1’s y = 323 mm height instead of y = 272 mm.',
    ],
    fix: 'Press each lever — onboard red LED must light. Verify CH1 switch sits at y = 323 mm and CH2–CH6 sit at y = 272 mm.',
  },
];

export const PART_CATALOG = {
  frame: {
    name: '400 mm / 500 mm 2020 Aluminum Extrusion Gantry',
    spec: '2× 400 mm feet, 2× 400 mm uprights (y = 20..420), 3× 500 mm crossbars (y = 10, 184, 348 mm)',
    role: 'Tall zero-cut bolt-together gantry accommodating CH1’s 30 cc White barrel plus 5× 10 cc colour barrels with 56 mm tip clearance.',
    faultId: null,
  },
  board: {
    name: 'BIGTREETECH Manta M8P V2.0 + Snap-On CB1',
    spec: '8-slot TMC2209 UART board (6 blue heatsinks populated + 2 spare slots) + finned black CB1 Linux compute module',
    role: 'Runs Klipper, Moonraker, and outbound shed_agent.py on one fused, zero-solder board.',
    faultId: 'no_power',
  },
  antenna: {
    name: 'External 2.4 GHz Whip Wi-Fi Antenna',
    spec: 'Articulated SMA black whip antenna on CB1 U.FL pigtail',
    role: 'Maintains strong signal through shed walls back to your house router and artstudio.cloud.',
    faultId: 'wifi_drop',
  },
  psu: {
    name: 'Enclosed 24V 5A (120W) UK Laptop Power Brick',
    spec: 'Sealed UKCA/CE laptop-style 24V DC brick with UK 3-pin lead & 5.5×2.1 mm plug',
    role: 'Powers all 6 motors (~36 W peak) and CB1 safely with zero exposed 240V AC mains terminals.',
    faultId: 'no_power',
  },
  barrel: {
    name: 'Female 5.5×2.1 mm Barrel-to-Screw Adapter',
    spec: '>= 5 A 16AWG Red (+24V) & Black (GND) pigtail into Manta DCIN',
    role: 'Zero-solder DC link between the sealed power brick and the controller board.',
    faultId: 'no_power',
  },
  stop6: {
    name: 'Physical STOP6 Illuminated "Arm Shed" Button',
    spec: 'Pre-wired 16 mm momentary push-button plugged into spare endstop slot',
    role: 'Press once after uncapping tips and seating the tray to arm remote dispensing.',
    faultId: 'wifi_drop',
  },
  tray: {
    name: 'Clip-In 5 mm Waiting Palette Elevation Tray',
    spec: 'PETG spacer tray + neutral mid-grey (#777777) glass/paper plate centered at z = +28 mm, y = 51.0 mm',
    role: 'Holds the palette 5.0 mm beneath all 6 co-planar tips so extruded ribbons anchor untended.',
    faultId: 'ooze',
  },
  scale: {
    name: '0.01 g Digital Pocket Calibration Scale',
    spec: '200 g × 0.01 g stainless pan jewellery scale (live LCD mirrors Virtual Scale shots)',
    role: 'Weighs 0.05 / 0.20 / 0.50 mL calibration shots and refilled paint:gel medium ratios.',
    faultId: 'backlash',
  },
  cables: {
    name: 'Pre-Crimped JST Motor & Endstop Harnesses',
    spec: '1 m 4-pin stepper cables + 3-pin LED endstop leads (labelled CH1–CH6)',
    role: 'Plug-and-play harnesses routed neatly behind the upper 2020 extrusion rail.',
    faultId: 'motor_buzz',
  },
  motors: {
    name: '6× NEMA 17 Stepper Motors (42-40)',
    spec: '42×42×40 mm, 1.5–1.7 A, >= 0.42 Nm holding torque',
    role: 'Independent torque drive per channel producing ~275 N linear thrust via TR8×2 screws.',
    faultId: 'motor_buzz',
  },
  motor: {
    name: 'NEMA 17 Stepper Motor (42-40)',
    spec: '200 full steps/rev (16× microstepping), 5 mm D-shaft (y = 387..405 mm), rear PH2.0 JST plug',
    role: 'Supplies pure rotational torque into the 3-jaw plum coupler while taking 0 N axial load.',
    faultId: 'motor_buzz',
  },
  coupler: {
    name: '5×8 mm 3-Jaw Plum / Spider Shaft Coupler',
    spec: 'D20 L25 aluminum upper (5 mm) & lower (8 mm) interlocking 3-jaw hubs + red 6-lobe spider',
    role: 'Zero axial spring compression under stiff oil-paint extrusion loads.',
    faultId: 'backlash',
  },
  topblock: {
    name: 'PETG Block 1 — Top Drive & Thrust Housing',
    spec: 'Bambu A1 mini PETG print (6 walls, y = 338..358 deck, rear-offset pillars, captive M4 hex nuts)',
    role: 'Bolts to y = 348 upper crossbar; anchors NEMA 17, twin steel rods, and dual F8-16M thrust pocket.',
    faultId: 'backlash',
  },
  thrust: {
    name: 'Dual F8-16M Axial Thrust Bearings + 8 mm Collars',
    spec: '2× F8-16M (8×16×5 mm, 10 balls orbiting at 0.5× rev) + 2× 8 mm black-oxide collars w/ grub screws',
    role: 'Absorbs 100% of push & pull load directly into Block 1 & twin rods (0 N on motor shaft).',
    faultId: 'backlash',
  },
  rods: {
    name: 'Twin 8 mm × 250 mm Chrome Linear Shafts',
    spec: 'Pre-cut hardened chrome-plated 8 mm smooth steel rods (x = ±21 mm, y = 142..392 mm, z = 0)',
    role: 'Carry the tension loop and react the 28 mm offset cantilever pitching moment.',
    faultId: null,
  },
  leadscrew: {
    name: 'TR8×2 Single-Start Leadscrew (250 mm)',
    spec: '8 mm × 250 mm Pitch 2 mm, Lead 2 mm (1-start, y = 132..382 mm, z = 0) — 1 rev = 2.00 mm',
    role: '4× thrust vs TR8×8 (~275 N), 0.010 mm/full-step resolution, self-locking when unpowered.',
    faultId: 'wrong_screw',
  },
  brass_nut: {
    name: 'Top-Mounted Brass TR8×2 T-Flange Nut',
    spec: 'D22 × 3.5 mm flange flush on top of Block 2 rear deck + 4× M3×25 bolts into captive underside hex nuts',
    role: 'Puts downward extrusion strictly into PETG face compression rather than pulling threads out of plastic.',
    faultId: 'backlash',
  },
  carriage: {
    name: 'PETG Block 2 — Universal Stepped Carriage',
    spec: '28 mm dual-plane bridge (+12 mm rear deck, 4.0 mm web, 38 mm universal thumb pocket for 30 cc / 10 cc)',
    role: 'Identical printed part on all 6 channels; holds snap-in thumb discs with 0.08 mm axial play.',
    faultId: 'ooze',
  },
  lm8uu: {
    name: '2× LM8UU Linear Ball Bearings',
    spec: '8 mm ID × 15 mm OD × 24 mm hardened steel sleeves with rubber wiper seals + split PETG clamp bolts',
    role: 'Absorb the 28 mm offset pitching moment (up to 4.82 N·m unthinned / ~3.4 N·m conditioned).',
    faultId: 'backlash',
  },
  plunger_latch: {
    name: '95° Lane-Safe Quick-Release Keeper Gate',
    spec: 'Amber-accented PETG gate pivoting forward 95° on M3 Nyloc shoulder bolt (clears 65 mm pitch)',
    role: 'Locks industrial thumb discs tightly for −0.45 mm retraction; swings straight forward for 10 s swaps.',
    faultId: 'ooze',
  },
  reducer_10ml: {
    name: 'Teal Snap-In 10 cc Step-Reducer Collar',
    spec: 'Drop-in PETG C-shim adapting universal D25.0 mm (30 cc) pocket down to D18.4 mm (10 cc) disc on CH2–CH6',
    role: 'Standardizes all 6 printed Block 2 carriages while keeping 10 cc plunger discs dead snug.',
    faultId: 'ooze',
  },
  plunger_head: {
    name: 'Snap-In Industrial Cruciform Plunger Rod',
    spec: 'Kit molded polypropylene rod (D25.0×2.8 mm CH1 30 cc / D18.4×2.5 mm CH2–6 10 cc) snapping into wiper socket',
    role: 'Transmits bi-directional push and −0.45 mm active pull rigidly with zero tool assembly.',
    faultId: 'ooze',
  },
  wiper_piston: {
    name: 'SmoothFlow Double-Lip HDPE Wiper Piston',
    spec: 'Rigid polyethylene industrial paste piston — twin flared scraping lips + recessed air-bleed waist',
    role: 'Eliminates black medical rubber dome squish and sweeps zero-draft walls clean; enables crisp 0.45 mm retract.',
    faultId: 'ooze',
  },
  endstop: {
    name: 'Per-Channel PCB Homing Endstop Switch (LED)',
    spec: 'CH1 (30 cc) mounted at y = 323 mm; CH2–CH6 (10 cc) on rod-clamp brackets at y = 272 mm',
    role: 'Stops each carriage safely at 100% full so no 10 cc wiper piston can ever pull out of its barrel.',
    faultId: 'endstop',
  },
  cradle: {
    name: 'PETG Block 3 — Stepped Bayonet Ear-Flange Cradle',
    spec: 'CH1 stepped +27 mm (slot y = 210.9..213.9) for 30 cc; CH2–6 (slot y = 183.9..186.5) for 10 cc',
    role: 'Clamps standardized industrial bayonet ear-flanges rigidly so all 6 tips sit co-planar at y = 56 mm.',
    faultId: 'ooze',
  },
  nose_guide: {
    name: 'PETG Lower Barrel Nose & Anti-Whip Guide',
    spec: 'Clamps bottom of 250 mm rods (y = 142..154 mm); 8.5 mm loose POM bushing + size-matched 30 cc / 10 cc U-seat',
    role: 'Centers thick-wall industrial barrels and stops whip on the bottom tip of the 250 mm TR8×2 screw.',
    faultId: 'backlash',
  },
  syringe: {
    name: '30 cc / 10 cc Industrial Paste-Dispensing Barrel',
    spec: 'Zero-draft thick-wall PP (0.69 MPa): 30 cc CH1 (ID 22.48, 1.76 mm wall) / 10 cc CH2–6 (ID 15.75, 1.65 mm wall)',
    role: 'ISO/EFD-standard flange tolerances, zero glass shatter risk, and ~45% less elastic compliance than medical syringes.',
    faultId: 'ooze',
  },
  syringes: {
    name: '6× Industrial Zero-Draft Paste Barrels (30 cc + 5× 10 cc)',
    spec: 'CH1 Titanium White (30 cc) + CH2–CH6 artist primaries & earths (10 cc) at z = +28.0 mm',
    role: 'Live paint levels update automatically with every dispense and refill.',
    faultId: 'ooze',
  },
  nozzle: {
    name: '12G (2.1 mm) / 14G (1.6 mm) Tapered Conical Tip',
    spec: 'Smooth-flow conical polyethylene Luer-Lock tip ending at y = 56.0 mm (5.0 mm above tray) + red cap',
    role: 'Low-shear tapered geometry drops stiff paste extrusion pressure by 5–10×.',
    faultId: 'forgotten_cap',
  },
  nozzles: {
    name: '6× Co-Planar Conical Dispensing Nozzles',
    spec: '12G ivory (CH1) + 14G green (CH2–6) spaced 65 mm apart at z = +28.0 mm, y = 56.0 mm',
    role: 'Deposit clean individual ribbons 5.0 mm above the waiting palette tray.',
    faultId: 'forgotten_cap',
  },
};

// --- Procedural Canvas Textures ---

function makeSyringeLabelTexture(label, maxMl) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);

  ctx.strokeStyle = 'rgba(15, 23, 42, 0.88)';
  ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
  ctx.font = 'bold 18px ui-monospace, Menlo, monospace';

  const steps = 10;
  for (let i = 1; i < steps; i++) {
    const y = 232 - (i / steps) * 204;
    const major = i % 2 === 0;
    ctx.lineWidth = major ? 3 : 1.6;
    ctx.beginPath();
    ctx.moveTo(92, y);
    ctx.lineTo(major ? 148 : 126, y);
    ctx.stroke();
    if (major) {
      const cc = Math.round((i / steps) * maxMl);
      ctx.fillText(`${cc}`, 154, y + 6);
    }
  }
  ctx.font = 'bold 19px -apple-system, sans-serif';
  ctx.fillText(`${label} ${maxMl}cc`, 78, 22);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeScaleLcdTexture(gramsText, subText) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#093828';
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 120);
  ctx.fillStyle = '#6ee7b7';
  ctx.font = 'bold 54px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(gramsText, 236, 76);
  ctx.fillStyle = '#34d399';
  ctx.font = '600 18px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.fillText(subText || '0.01g SCALE', 16, 108);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makePcbTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 320;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#11161d';
  ctx.fillRect(0, 0, 512, 320);

  ctx.strokeStyle = 'rgba(212, 175, 55, 0.22)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 18; i++) {
    ctx.beginPath();
    ctx.moveTo(28 + i * 24, 22);
    ctx.lineTo(28 + i * 24, 145);
    ctx.lineTo(44 + i * 24, 165);
    ctx.lineTo(44 + i * 24, 290);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.45)';
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, 492, 300);
  ctx.fillStyle = 'rgba(241, 245, 249, 0.88)';
  ctx.font = 'bold 20px ui-monospace, Menlo, monospace';
  ctx.fillText('BTT MANTA M8P V2.0 — v1', 24, 300);
  ctx.font = 'bold 14px ui-monospace, Menlo, monospace';
  ctx.fillText('TMC2209 UART (M1..M6 + 2x SPARE)', 24, 36);
  ctx.fillText('CB1 Wi-Fi', 345, 296);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeMotorLabelTexture(chLabel) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#aeb8c4';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#1b1e24';
  ctx.fillRect(14, 40, 100, 48);
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 40, 100, 48);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 34px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(chLabel, 64, 65);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makePlateLabelTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 512, 64);
  ctx.fillStyle = 'rgba(251, 191, 36, 0.96)';
  ctx.font = 'bold 24px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('BAMBU A1 MINI 180×180 mm · 1 CASSETTE PLATE', 256, 40);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSmallTagTexture(text, color = '#e2e8f0') {
  const c = document.createElement('canvas');
  c.width = 192;
  c.height = 48;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 192, 48);
  ctx.fillStyle = color;
  ctx.font = 'bold 20px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 96, 24);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// --- Parametric 1:1 mm CAD Geometry Builders ---

function build2020Geometry(length) {
  const s = new THREE.Shape();
  const h = 10, c = 1.6, sw = 3.0, sd = 4.6, iw = 5.2;
  s.moveTo(-h + c, h);
  s.lineTo(-sw, h); s.lineTo(-sw, h - 1.8); s.lineTo(-iw, h - 1.8); s.lineTo(-iw, h - sd);
  s.lineTo(iw, h - sd); s.lineTo(iw, h - 1.8); s.lineTo(sw, h - 1.8); s.lineTo(sw, h);
  s.lineTo(h - c, h); s.lineTo(h, h - c);
  s.lineTo(h, sw); s.lineTo(h - 1.8, sw); s.lineTo(h - 1.8, iw); s.lineTo(h - sd, iw);
  s.lineTo(h - sd, -iw); s.lineTo(h - 1.8, -iw); s.lineTo(h - 1.8, -sw); s.lineTo(h, -sw);
  s.lineTo(h, -h + c); s.lineTo(h - c, -h);
  s.lineTo(sw, -h); s.lineTo(sw, -h + 1.8); s.lineTo(iw, -h + 1.8); s.lineTo(iw, -h + sd);
  s.lineTo(-iw, -h + sd); s.lineTo(-iw, -h + 1.8); s.lineTo(-sw, -h + 1.8); s.lineTo(-sw, -h);
  s.lineTo(-h + c, -h); s.lineTo(-h, -h + c);
  s.lineTo(-h, -sw); s.lineTo(-h + 1.8, -sw); s.lineTo(-h + 1.8, -iw); s.lineTo(-h + sd, -iw);
  s.lineTo(-h + sd, iw); s.lineTo(-h + 1.8, iw); s.lineTo(-h + 1.8, sw); s.lineTo(-h, sw);
  s.lineTo(-h, h - c);
  s.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, 2.5, 0, Math.PI * 2, true);
  s.holes.push(hole);
  const geo = new THREE.ExtrudeGeometry(s, { depth: length, bevelEnabled: false, steps: 1 });
  geo.translate(0, 0, -length / 2);
  return geo;
}

function buildChamferedSquareGeometry(size, chamfer, height) {
  const h = size / 2, c = chamfer;
  const s = new THREE.Shape();
  s.moveTo(-h + c, h); s.lineTo(h - c, h); s.lineTo(h, h - c); s.lineTo(h, -h + c);
  s.lineTo(h - c, -h); s.lineTo(-h + c, -h); s.lineTo(-h, -h + c); s.lineTo(-h, h - c);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: height, bevelEnabled: true, bevelThickness: 0.6, bevelSize: 0.6, bevelSegments: 2 });
  geo.rotateX(-Math.PI / 2);
  return geo;
}

function buildHelixGeometry(radius, length, turns, tubeRadius = 0.62) {
  const pts = [];
  const totalPts = Math.max(120, Math.round(turns * 10));
  for (let i = 0; i <= totalPts; i++) {
    const f = i / totalPts;
    const ang = f * turns * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(ang) * radius, f * length, Math.sin(ang) * radius));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), totalPts, tubeRadius, 5, false);
}

/**
 * 3-jaw curved-sector aluminum plum coupler hub + vivid red 6-lobe elastomer spider.
 */
function buildPlumCouplerGroup(mats) {
  const g = new THREE.Group();
  const hubR = 10.0;
  const hubH = 9.0;

  const jawShape = new THREE.Shape();
  const rOut = hubR;
  const rIn = 4.6;
  const halfSpan = (16 * Math.PI) / 180;
  jawShape.absarc(0, 0, rOut, -halfSpan, halfSpan, false);
  jawShape.absarc(0, 0, rIn, halfSpan, -halfSpan, true);
  jawShape.closePath();
  const jawGeo = new THREE.ExtrudeGeometry(jawShape, {
    depth: 6.2,
    curveSegments: 10,
    bevelEnabled: true,
    bevelThickness: 0.35,
    bevelSize: 0.3,
    bevelSegments: 1,
  });
  jawGeo.rotateX(-Math.PI / 2);

  const lowHub = new THREE.Mesh(new THREE.CylinderGeometry(hubR, hubR, hubH, 28), mats.alu);
  lowHub.position.y = -8.0;
  const lowSlit = new THREE.Mesh(new THREE.BoxGeometry(10.5, hubH + 0.2, 1.1), mats.rubberBlack);
  lowSlit.position.set(5.2, -8.0, 0);
  const lowPinch = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, 5.2, 6), mats.chrome);
  lowPinch.rotation.x = Math.PI / 2;
  lowPinch.position.set(6.2, -8.0, 6.2);
  g.add(lowHub, lowSlit, lowPinch);
  for (let i = 0; i < 3; i++) {
    const jw = new THREE.Group();
    jw.rotation.y = (i / 3) * Math.PI * 2;
    const m = new THREE.Mesh(jawGeo, mats.alu);
    m.position.y = -3.4;
    jw.add(m);
    g.add(jw);
  }

  const spShape = new THREE.Shape();
  const segs = 72;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const r = 8.4 + 1.95 * Math.cos(a * 6);
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) spShape.moveTo(px, py);
    else spShape.lineTo(px, py);
  }
  const spHole = new THREE.Path();
  spHole.absarc(0, 0, 4.2, 0, Math.PI * 2, true);
  spShape.holes.push(spHole);
  const spGeo = new THREE.ExtrudeGeometry(spShape, { depth: 6.0, bevelEnabled: true, bevelThickness: 0.25, bevelSize: 0.2, bevelSegments: 1 });
  spGeo.rotateX(-Math.PI / 2);
  spGeo.translate(0, -3.0, 0);
  g.add(new THREE.Mesh(spGeo, mats.redSpider));

  const hiHub = new THREE.Mesh(new THREE.CylinderGeometry(hubR, hubR, hubH, 28), mats.alu);
  hiHub.position.y = 8.0;
  const hiSlit = new THREE.Mesh(new THREE.BoxGeometry(10.5, hubH + 0.2, 1.1), mats.rubberBlack);
  hiSlit.position.set(-5.2, 8.0, 0);
  const hiPinch = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, 5.2, 6), mats.chrome);
  hiPinch.rotation.x = Math.PI / 2;
  hiPinch.position.set(-6.2, 8.0, 6.2);
  g.add(hiHub, hiSlit, hiPinch);
  for (let i = 0; i < 3; i++) {
    const jw = new THREE.Group();
    jw.rotation.y = (i / 3) * Math.PI * 2 + Math.PI / 3;
    const m = new THREE.Mesh(jawGeo, mats.alu);
    m.position.y = -2.8;
    jw.add(m);
    g.add(jw);
  }
  return g;
}

/**
 * Heavy-duty industrial EFD bayonet twist-lock ear-flange (squared shoulders + rounded ears).
 */
function buildBayonetFlangeGeometry(width, depth, thickness) {
  const hw = width / 2;
  const hd = depth / 2;
  const earR = Math.min(hd * 0.55, 7.5);
  const s = new THREE.Shape();
  s.moveTo(-hw + earR, -hd);
  s.lineTo(hw - earR, -hd);
  s.absarc(hw - earR, -hd + earR, earR, -Math.PI / 2, 0, false);
  s.lineTo(hw, hd - earR);
  s.absarc(hw - earR, hd - earR, earR, 0, Math.PI / 2, false);
  s.lineTo(-hw + earR, hd);
  s.absarc(-hw + earR, hd - earR, earR, Math.PI / 2, Math.PI, false);
  s.lineTo(-hw, -hd + earR);
  s.absarc(-hw + earR, -hd + earR, earR, Math.PI, Math.PI * 1.5, false);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: thickness, curveSegments: 14, bevelEnabled: true, bevelThickness: 0.25, bevelSize: 0.2, bevelSegments: 1 });
  geo.rotateX(-Math.PI / 2);
  return geo;
}

/**
 * Captive C-shaped PETG U-fork opening forward (+Z) so barrels and plunger stems load from front.
 */
function buildUForkGeometry(outerW, outerD, zCenter, slotRadius, height) {
  const s = new THREE.Shape();
  const hw = outerW / 2;
  const zBack = -outerD / 2;
  const zFront = outerD / 2;
  const openR = Math.min(slotRadius, hw - 2.4);

  s.moveTo(-hw, zBack);
  s.lineTo(hw, zBack);
  s.lineTo(hw, zFront);
  s.lineTo(openR, zFront);
  s.lineTo(openR, zCenter);
  s.absarc(0, zCenter, openR, 0, Math.PI, true);
  s.lineTo(-openR, zFront);
  s.lineTo(-hw, zFront);
  s.closePath();

  const geo = new THREE.ExtrudeGeometry(s, { depth: height, curveSegments: 22, bevelEnabled: false });
  geo.rotateX(Math.PI / 2);
  geo.translate(0, height, 0);
  return geo;
}

function tagPart(obj, partId, extra = {}) {
  obj.traverse((child) => {
    child.userData.partId = partId;
    Object.assign(child.userData, extra);
  });
  return obj;
}

export function createIsometricBlueprintRenderer({
  container,
  getLiveState,
  onSelect,
  onStateTick,
}) {
  const width = container.clientWidth || 760;
  const height = container.clientHeight || 500;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x181b21);

  const camera = new THREE.OrthographicCamera(-350, 350, 220, -220, -2000, 3000);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.domElement.className = 'mx-iso-webgl';
  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  const overlayEl = document.createElement('div');
  overlayEl.className = 'mx-iso-overlay';
  container.appendChild(overlayEl);

  scene.add(new THREE.HemisphereLight(0xf3f6ff, 0x262930, 1.18));

  const keyLight = new THREE.DirectionalLight(0xfff8ee, 1.7);
  keyLight.position.set(280, 620, 400);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.left = -460;
  keyLight.shadow.camera.right = 460;
  keyLight.shadow.camera.top = 520;
  keyLight.shadow.camera.bottom = -420;
  keyLight.shadow.near = 50;
  keyLight.shadow.camera.far = 1500;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.78);
  rimLight.position.set(-360, 340, -280);
  scene.add(rimLight);

  const fillLight = new THREE.DirectionalLight(0xffffff, 0.52);
  fillLight.position.set(0, 180, 460);
  scene.add(fillLight);

  const benchMesh = new THREE.Mesh(
    new THREE.BoxGeometry(1140, 14, 580),
    new THREE.MeshStandardMaterial({ color: 0x21242b, roughness: 0.88, metalness: 0.05 })
  );
  benchMesh.position.set(60, -7, 25);
  benchMesh.receiveShadow = true;
  scene.add(benchMesh);

  const grid = new THREE.GridHelper(1040, 34, 0x383d49, 0x292d36);
  grid.position.set(60, 0.2, 25);
  scene.add(grid);

  const mats = {
    alu: new THREE.MeshStandardMaterial({ color: 0xc2cbd6, metalness: 0.78, roughness: 0.28 }),
    castAlu: new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.65, roughness: 0.42 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xe6edf5, metalness: 0.94, roughness: 0.10 }),
    steelDark: new THREE.MeshStandardMaterial({ color: 0x252830, metalness: 0.62, roughness: 0.38 }),
    petg: new THREE.MeshStandardMaterial({ color: 0x353d4a, metalness: 0.06, roughness: 0.52 }),
    petgLight: new THREE.MeshStandardMaterial({ color: 0x4b5563, metalness: 0.08, roughness: 0.48 }),
    petgCut: new THREE.MeshStandardMaterial({ color: 0x374151, metalness: 0.06, roughness: 0.50 }),
    petgCutLight: new THREE.MeshStandardMaterial({ color: 0x525d70, metalness: 0.08, roughness: 0.46 }),
    amberGate: new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.08, roughness: 0.36 }),
    tealReducer: new THREE.MeshStandardMaterial({ color: 0x0d9488, metalness: 0.08, roughness: 0.36 }),
    wiperBlue: new THREE.MeshStandardMaterial({ color: 0x0284c7, metalness: 0.06, roughness: 0.28 }),
    wiperLip: new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.06, roughness: 0.24 }),
    brass: new THREE.MeshStandardMaterial({ color: 0xe5b44c, metalness: 0.88, roughness: 0.20 }),
    pomBlack: new THREE.MeshStandardMaterial({ color: 0x1e2228, metalness: 0.10, roughness: 0.42 }),
    redSpider: new THREE.MeshStandardMaterial({ color: 0xe11d48, metalness: 0.05, roughness: 0.34 }),
    pcbRed: new THREE.MeshStandardMaterial({ color: 0xb91c1c, metalness: 0.15, roughness: 0.40 }),
    pcbMain: new THREE.MeshStandardMaterial({ map: makePcbTexture(), metalness: 0.18, roughness: 0.48 }),
    heatsinkBlue: new THREE.MeshStandardMaterial({ color: 0x2563eb, metalness: 0.76, roughness: 0.28 }),
    heatsinkBlack: new THREE.MeshStandardMaterial({ color: 0x1b1e24, metalness: 0.68, roughness: 0.34 }),
    rubberBlack: new THREE.MeshStandardMaterial({ color: 0x18191c, metalness: 0.02, roughness: 0.82 }),
    plasticWhite: new THREE.MeshStandardMaterial({ color: 0xeef1f5, metalness: 0.02, roughness: 0.34 }),
    tipGreen: new THREE.MeshStandardMaterial({ color: 0x16a34a, metalness: 0.04, roughness: 0.32 }),
    tipIvory: new THREE.MeshStandardMaterial({ color: 0xdedad0, metalness: 0.04, roughness: 0.32 }),
    capRed: new THREE.MeshStandardMaterial({ color: 0xe11d48, metalness: 0.05, roughness: 0.30 }),
    cableBlack: new THREE.MeshStandardMaterial({ color: 0x1f2229, metalness: 0.05, roughness: 0.72 }),
    wireRed: new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 }),
    fuseYellow: new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.25 }),
    termGreen: new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.4 }),
    paletteMidGrey: new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.52, metalness: 0.04 }),
  };

  const machineRoot = new THREE.Group();
  scene.add(machineRoot);

  const partGroups = new Map();
  const anchors = new Map();
  function registerPart(partId, obj) {
    if (!partGroups.has(partId)) partGroups.set(partId, []);
    partGroups.get(partId).push(obj);
    return obj;
  }

  // Exact shared dual-plane industrial CAD constants (1 unit = 1 mm)
  const SYRINGE_Z = 28.0;        // Front plane (+28 mm -> 4.0 mm solid web from D22 nut to 30 cc barrel!)
  const DRIVE_OFFSET_Y = 12.0;   // Rear Block 2 drive deck sits +12 mm above thumb-pad bottom
  const PAINT_BOT_Y = 99.0;      // Inside barrel above Luer taper
  const TIP_Y = 56.0;            // Bottom of co-planar conical 12G/14G tips
  const TRAY_TOP_Y = 51.0;       // Waiting palette top face (5.0 mm below tips!)
  const REAR_Z = -38.0;          // Center of rear 2020 crossbars & uprights
  const channelXs = [-162.5, -97.5, -32.5, 32.5, 97.5, 162.5];

  // =========================================================================
  // 1. 400 mm / 500 mm 2020 T-SLOT ALUMINUM EXTRUSION GANTRY FRAME
  // =========================================================================
  const frameGroup = new THREE.Group();
  machineRoot.add(frameGroup);
  registerPart('frame', frameGroup);

  const footGeo = build2020Geometry(400);
  const uprightGeo = build2020Geometry(400);
  const crossbarGeo = build2020Geometry(450);

  [-215, 215].forEach((x) => {
    const foot = new THREE.Mesh(footGeo, mats.alu);
    foot.position.set(x, 10, 15); // spans z = -185..+215
    foot.castShadow = true;
    foot.receiveShadow = true;
    frameGroup.add(foot);

    [-186, 216].forEach((z) => {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(20.4, 20.4, 2.5), mats.rubberBlack);
      cap.position.set(x, 10, z);
      frameGroup.add(cap);
    });

    const up = new THREE.Mesh(uprightGeo, mats.alu);
    up.rotation.x = Math.PI / 2;
    up.position.set(x, 220, REAR_Z); // spans y = 20..420 mm
    up.castShadow = true;
    frameGroup.add(up);

    const topCap = new THREE.Mesh(new THREE.BoxGeometry(20.4, 2.5, 20.4), mats.rubberBlack);
    topCap.position.set(x, 421.2, REAR_Z);
    frameGroup.add(topCap);

    [-1, 1].forEach((dir) => {
      const br = new THREE.Mesh(new THREE.BoxGeometry(18, 22, 22), mats.castAlu);
      br.position.set(x, 31, REAR_Z + dir * 21);
      frameGroup.add(br);
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 4, 12), mats.chrome);
      bolt.position.set(x, 22, REAR_Z + dir * 24);
      frameGroup.add(bolt);
    });
  });

  // Base rear tie-bar (y=10) + Lower crossbar (y=184 -> Block 3) + Upper crossbar (y=348 -> Block 1)
  [10, 184, 348].forEach((y) => {
    const bar = new THREE.Mesh(crossbarGeo, mats.alu);
    bar.rotation.y = Math.PI / 2;
    bar.position.set(0, y, REAR_Z);
    bar.castShadow = true;
    bar.receiveShadow = true;
    frameGroup.add(bar);

    if (y > 20) {
      [-195, 195].forEach((x) => {
        const br = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 18), mats.castAlu);
        br.position.set(x, y - 20, REAR_Z);
        frameGroup.add(br);
      });
    }
  });
  tagPart(frameGroup, 'frame');

  // =========================================================================
  // 2. SIX 1:1 mm INDUSTRIAL PASTE-BARREL CASSETTES (30 cc CH1 + 5× 10 cc)
  // =========================================================================
  const cassettes = [];
  const motorGeo = buildChamferedSquareGeometry(42, 4.5, 40);
  const motorEndGeo = buildChamferedSquareGeometry(42.2, 4.5, 6.5);
  const leadscrewHelixGeo = buildHelixGeometry(3.9, 246, 82, 0.56);

  // Bayonet twist-lock ear flanges (ISO/EFD industrial standards)
  const flange30Geo = buildBayonetFlangeGeometry(43.0, 28.4, 2.8);
  const flange10Geo = buildBayonetFlangeGeometry(34.5, 22.2, 2.4);

  // Universal Block 2 front thumb-pad pocket (sized for 30 cc D25.0 disc; teal shim adapts 10 cc D18.4!)
  const carriageForkGeo = buildUForkGeometry(38.0, 26.0, 0, 13.0, 3.0);
  const carriageCeilGeo = buildUForkGeometry(38.0, 26.0, 0, 8.2, 6.8);
  const reducerShim10Geo = buildUForkGeometry(27.6, 24.0, 0, 9.5, 2.2);

  // Block 3 bayonet ear-flange cradles (30 cc tall stepped & 10 cc standard)
  const cr30BotGeo = buildUForkGeometry(48.0, 30.0, 0, 13.4, 12.9);
  const cr30MidGeo = buildUForkGeometry(48.0, 30.0, 0, 21.8, 3.0);
  const cr30TopGeo = buildUForkGeometry(48.0, 30.0, 0, 13.4, 4.1);

  const cr10BotGeo = buildUForkGeometry(42.0, 26.0, 0, 9.9, 12.9);
  const cr10MidGeo = buildUForkGeometry(42.0, 26.0, 0, 17.6, 2.6);
  const cr10TopGeo = buildUForkGeometry(42.0, 26.0, 0, 9.9, 4.5);

  // Lower Nose Guide size-matched barrel seats
  const noseUSeat30 = buildUForkGeometry(32.0, 22.0, 0, 13.4, 12.0);
  const noseUSeat10 = buildUForkGeometry(26.0, 19.0, 0, 9.9, 12.0);

  for (let i = 0; i < 6; i++) {
    const cx = channelXs[i];
    const chLabel = `CH${i + 1}`;
    const isWhiteCh = i === 0;

    // Industrial zero-draft paste-barrel dimensions (1 unit = 1 mm)
    const barrelOuterR = isWhiteCh ? 13.0 : 9.53;    // 26.0 mm / 19.05 mm OD
    const barrelInnerR = isWhiteCh ? 11.24 : 7.88;   // 22.48 mm / 15.75 mm ID
    const barrelH = isWhiteCh ? 114.0 : 87.0;        // y = 97..211 / y = 97..184
    const flangeBaseY = 97.0 + barrelH;              // 211.0 / 184.0
    const stemLenMm = isWhiteCh ? 123.0 : 96.0;      // wiper bottom -> thumb-pad bottom
    const padRadius = isWhiteCh ? 12.5 : 9.2;        // D25.0 mm / D18.4 mm
    const padThick = isWhiteCh ? 2.8 : 2.5;
    const maxMl = isWhiteCh ? 30 : 10;
    const maxStrokeMm = isWhiteCh ? 75.6 : 51.5;
    const endstopY = isWhiteCh ? 323.0 : 272.0;      // safe per-channel homing height!

    const cassetteGroup = new THREE.Group();
    cassetteGroup.position.set(cx, 0, 0);
    machineRoot.add(cassetteGroup);

    // --- Rear Plane z = 0: Twin 8 mm x 250 mm Hardened Chrome Rods (y = 142..392) ---
    const rodsGroup = new THREE.Group();
    [-21, 21].forEach((rx) => {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 250, 20), mats.chrome);
      rod.position.set(rx, 267, 0);
      rod.castShadow = true;
      rodsGroup.add(rod);
    });
    tagPart(rodsGroup, 'rods', { chIdx: i });
    registerPart('rods', rodsGroup);
    cassetteGroup.add(rodsGroup);

    // --- Lower Barrel Nose Guide & Screw Anti-Whip Bushing (y = 142..154 mm) ---
    const noseGroup = new THREE.Group();
    noseGroup.position.set(0, 148, 0);
    const noseRear = new THREE.Mesh(new THREE.BoxGeometry(56, 12, 22), mats.petg);
    noseRear.castShadow = true;
    const noseWebD = isWhiteCh ? 6.0 : 7.5;
    const noseWeb = new THREE.Mesh(new THREE.BoxGeometry(28, 12, noseWebD), mats.petg);
    noseWeb.position.set(0, 0, 11 + noseWebD / 2);
    const noseBushing = new THREE.Mesh(new THREE.CylinderGeometry(6.8, 6.8, 12.6, 20), mats.pomBlack);
    const noseFront = new THREE.Mesh(isWhiteCh ? noseUSeat30 : noseUSeat10, mats.petgLight);
    noseFront.position.set(0, -6, SYRINGE_Z);
    noseGroup.add(noseRear, noseWeb, noseBushing, noseFront);
    [-21, 21].forEach((bx) => {
      const slit = new THREE.Mesh(new THREE.BoxGeometry(7, 12.2, 1.2), mats.rubberBlack);
      slit.position.set(bx > 0 ? bx + 4 : bx - 4, 0, 0);
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.0, 4, 10), mats.chrome);
      bolt.rotation.x = Math.PI / 2;
      bolt.position.set(bx > 0 ? 25 : -25, 0, 12);
      noseGroup.add(slit, bolt);
    });
    tagPart(noseGroup, 'nose_guide', { chIdx: i });
    registerPart('nose_guide', noseGroup);
    cassetteGroup.add(noseGroup);

    // --- PETG Block 3: Stepped Bayonet Ear-Flange Cradle (bolts to y = 184 crossbar!) ---
    const cradleBaseY = isWhiteCh ? 198.0 : 171.0;
    const cradleGroup = new THREE.Group();
    cradleGroup.position.set(0, 184.0, 0);

    // Rear crossbar clamp always centered on y = 184 crossbar
    const cradleRear = new THREE.Mesh(new THREE.BoxGeometry(56, 20, 24), mats.petgCut);
    cradleRear.position.set(0, 0, 0);
    cradleRear.castShadow = true;
    const cradleMount = new THREE.Mesh(new THREE.BoxGeometry(28, 20, 18), mats.petg);
    cradleMount.position.set(0, 0, -20);
    cradleGroup.add(cradleRear, cradleMount);

    // Front stepped U-cradle (+27 mm higher on CH1 30 cc so ALL 6 nozzle tips align at y = 56 mm!)
    const frontLocalY = cradleBaseY - 184.0;
    if (isWhiteCh) {
      // Side riser cheeks bridging rear rail (y=184) cleanly up to stepped 30 cc cradle (y=198..218)
      [-18.5, 18.5].forEach((rx) => {
        const riser = new THREE.Mesh(new THREE.BoxGeometry(10, 42, 12), mats.petgCut);
        riser.position.set(rx, 13.0, 7.0); // stops flush at rear of 30 cc cradle (z=13.0)!
        cradleGroup.add(riser);
      });
      const crBot = new THREE.Mesh(cr30BotGeo, mats.petgCutLight);
      crBot.position.set(0, frontLocalY, SYRINGE_Z);
      const crMid = new THREE.Mesh(cr30MidGeo, mats.petgCut);
      crMid.position.set(0, frontLocalY + 12.9, SYRINGE_Z);
      const crTop = new THREE.Mesh(cr30TopGeo, mats.petgCutLight);
      crTop.position.set(0, frontLocalY + 15.9, SYRINGE_Z);
      cradleGroup.add(crBot, crMid, crTop);
    } else {
      // 10 cc side webs stop flush at rear face of U-cradle (z = 15.0) — zero Z-fighting!
      [-16.0, 16.0].forEach((wx) => {
        const web = new THREE.Mesh(new THREE.BoxGeometry(9, 19.6, 3.2), mats.petgCut);
        web.position.set(wx, frontLocalY + 9.8, 13.4);
        cradleGroup.add(web);
      });
      const crBot = new THREE.Mesh(cr10BotGeo, mats.petgCutLight);
      crBot.position.set(0, frontLocalY, SYRINGE_Z);
      const crMid = new THREE.Mesh(cr10MidGeo, mats.petgCut);
      crMid.position.set(0, frontLocalY + 12.9, SYRINGE_Z);
      const crTop = new THREE.Mesh(cr10TopGeo, mats.petgCutLight);
      crTop.position.set(0, frontLocalY + 15.5, SYRINGE_Z);
      cradleGroup.add(crBot, crMid, crTop);
    }

    [-25, 25].forEach((bx) => {
      const nut = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 3.8, 3.2, 6), mats.chrome);
      nut.rotation.x = Math.PI / 2;
      nut.position.set(bx, 0, 13.0);
      cradleGroup.add(nut);
    });

    // Hinged 95 deg Lane-Safe Quick-Release Barrel Keeper Gate
    const bGatePivotX = isWhiteCh ? -19.0 : -16.5;
    const bGateZ = SYRINGE_Z + (isWhiteCh ? 15.2 : 13.2);
    const bGateW = isWhiteCh ? 38.0 : 33.0;
    const barrelGatePivot = new THREE.Group();
    barrelGatePivot.position.set(bGatePivotX, frontLocalY + 11.0, bGateZ);
    const bGatePin = new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.0, 18, 12), mats.chrome);
    const bGateBar = new THREE.Mesh(new THREE.BoxGeometry(bGateW, 9, 3.6), mats.amberGate);
    bGateBar.position.set(bGateW / 2, 3, 0);
    const bGateTab = new THREE.Mesh(new THREE.BoxGeometry(5, 9, 6), mats.amberGate);
    bGateTab.position.set(bGateW, 3, 2.5);
    barrelGatePivot.add(bGatePin, bGateBar, bGateTab);
    cradleGroup.add(barrelGatePivot);

    tagPart(cradleGroup, 'cradle', { chIdx: i });
    registerPart('cradle', cradleGroup);
    cassetteGroup.add(cradleGroup);

    // --- PETG Block 1: Top Drive & Thrust Housing (y = 338..358 deck, bolted to y = 348 rail!) ---
    const topBlockGroup = new THREE.Group();
    topBlockGroup.position.set(0, 348, 0);
    const topBody = new THREE.Mesh(new THREE.BoxGeometry(56, 20, 30), mats.petg);
    topBody.castShadow = true;
    const topMount = new THREE.Mesh(new THREE.BoxGeometry(28, 20, 18), mats.petg);
    topMount.position.set(0, 0, -21);
    topBlockGroup.add(topBody, topMount);
    [-25, 25].forEach((bx) => {
      const nut = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 3.8, 3.2, 6), mats.chrome);
      nut.rotation.x = Math.PI / 2;
      nut.position.set(bx, 0, 16.0);
      topBlockGroup.add(nut);
    });
    [-21, 21].forEach((px) => {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(9.0, 42, 14), mats.petg);
      pillar.position.set(px, 31.0, -10.5);
      pillar.castShadow = true;
      topBlockGroup.add(pillar);
    });
    const motorPlate = new THREE.Mesh(new THREE.BoxGeometry(48, 5, 44), mats.petgLight);
    motorPlate.position.set(0, 54.5, 0); // world y = 400..405 mm!
    motorPlate.castShadow = true;
    topBlockGroup.add(motorPlate);
    tagPart(topBlockGroup, 'topblock', { chIdx: i });
    registerPart('topblock', topBlockGroup);
    cassetteGroup.add(topBlockGroup);

    // --- Dual F8-16M Axial Thrust Bearing Sandwich + 8 mm Black-Oxide Lock Collars ---
    const thrustGroup = new THREE.Group();
    thrustGroup.position.set(0, 348, 0);
    const buildThrustUnit = (yOff, collarDir) => {
      const g = new THREE.Group();
      g.position.y = yOff;
      const race1 = new THREE.Mesh(new THREE.CylinderGeometry(8.2, 8.2, 1.4, 28), mats.chrome);
      race1.position.y = -1.8;
      const race2 = new THREE.Mesh(new THREE.CylinderGeometry(8.2, 8.2, 1.4, 28), mats.chrome);
      race2.position.y = 1.8;
      const cageGroup = new THREE.Group();
      cageGroup.add(new THREE.Mesh(new THREE.CylinderGeometry(7.8, 7.8, 1.8, 28), mats.brass));
      for (let b = 0; b < 10; b++) {
        const ang = (b / 10) * Math.PI * 2;
        const ball = new THREE.Mesh(new THREE.SphereGeometry(1.25, 10, 10), mats.chrome);
        ball.position.set(Math.cos(ang) * 6.2, 0, Math.sin(ang) * 6.2);
        cageGroup.add(ball);
      }
      g.add(race1, race2, cageGroup);
      const collarGroup = new THREE.Group();
      collarGroup.position.y = collarDir * 5.5;
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(7.8, 7.8, 6.0, 24), mats.steelDark);
      const grub = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, 4.0, 10), mats.chrome);
      grub.rotation.z = Math.PI / 2;
      grub.position.set(7.6, 0, 0);
      collarGroup.add(collar, grub);
      g.add(collarGroup);
      return { group: g, cageGroup, collarGroup };
    };
    const thrustLower = buildThrustUnit(-12.5, -1); // bearing 333..338, collar 327..333
    const thrustUpper = buildThrustUnit(12.5, 1);   // bearing 358..363, collar 363..369
    thrustGroup.add(thrustLower.group, thrustUpper.group);
    tagPart(thrustGroup, 'thrust', { chIdx: i });
    registerPart('thrust', thrustGroup);
    cassetteGroup.add(thrustGroup);

    // --- Per-Channel Safe Top Homing Endstop Switch (y=323 CH1 30cc; y=272 CH2-6 10cc!) ---
    const endstopGroup = new THREE.Group();
    endstopGroup.position.set(-25, endstopY, 10);
    if (!isWhiteCh) {
      // Printed rod-clamp mounting bracket holding CH2-CH6 endstops safely at 10 cc full height
      const esClamp = new THREE.Mesh(new THREE.BoxGeometry(11, 12, 18), mats.petg);
      esClamp.position.set(4, 0, -9);
      endstopGroup.add(esClamp);
    }
    const esPcb = new THREE.Mesh(new THREE.BoxGeometry(16, 12, 2.2), mats.pcbRed);
    const esBody = new THREE.Mesh(new THREE.BoxGeometry(11, 6, 5), mats.rubberBlack);
    esBody.position.set(0, -2, 3);
    const esLever = new THREE.Mesh(new THREE.BoxGeometry(12, 1.2, 3), mats.chrome);
    esLever.position.set(2, -6, 3);
    esLever.rotation.z = -0.22;
    const esLedMat = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 0.25 });
    const esLed = new THREE.Mesh(new THREE.SphereGeometry(1.7, 10, 10), esLedMat);
    esLed.position.set(-5, 3, 2);
    endstopGroup.add(esPcb, esBody, esLever, esLed);
    tagPart(endstopGroup, 'endstop', { chIdx: i });
    registerPart('endstop', endstopGroup);
    cassetteGroup.add(endstopGroup);

    // --- Authentic 3-Jaw Interlocking 5x8 mm Plum Coupler (y = 372..397 mm) ---
    const couplerGroup = buildPlumCouplerGroup(mats);
    couplerGroup.position.set(0, 384.5, 0);
    tagPart(couplerGroup, 'coupler', { chIdx: i });
    registerPart('coupler', couplerGroup);
    cassetteGroup.add(couplerGroup);

    // --- NEMA 17 Stepper Motor (42-40, y = 405..445 mm, 5 mm D-shaft y = 387..405 mm) ---
    const motorGroup = new THREE.Group();
    motorGroup.position.set(0, 405, 0);
    const motStack = new THREE.Mesh(motorGeo, mats.steelDark);
    motStack.castShadow = true;
    const motBotBell = new THREE.Mesh(motorEndGeo, mats.alu);
    const motTopBell = new THREE.Mesh(motorEndGeo, mats.alu);
    motTopBell.position.y = 34.0;
    const motPilot = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 2.2, 24), mats.alu);
    motPilot.position.y = -1.1;
    const motShaft = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.5, 18, 16), mats.chrome);
    motShaft.position.y = -9.0;
    const motJst = new THREE.Mesh(new THREE.BoxGeometry(15, 7, 6), mats.plasticWhite);
    motJst.position.set(0, 10, -23);
    const motLabelBadge = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.MeshBasicMaterial({ map: makeMotorLabelTexture(chLabel) })
    );
    motLabelBadge.rotation.x = -Math.PI / 2;
    motLabelBadge.position.set(0, 41.35, 0);
    motLabelBadge.userData._skipHighlight = true;
    motorGroup.add(motStack, motBotBell, motTopBell, motPilot, motShaft, motJst, motLabelBadge);
    [[-15.5, -15.5], [15.5, -15.5], [-15.5, 15.5], [15.5, 15.5]].forEach(([bx, bz]) => {
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 3, 12), mats.chrome);
      bolt.position.set(bx, 41.2, bz);
      motorGroup.add(bolt);
    });
    tagPart(motorGroup, 'motor', { chIdx: i });
    registerPart('motor', motorGroup);
    registerPart('motors', motorGroup);
    cassetteGroup.add(motorGroup);

    // --- Single-Start TR8x2 Leadscrew (250 mm exact: y = 132..382 mm, z = 0) ---
    const screwGroup = new THREE.Group();
    screwGroup.position.set(0, 132, 0);
    const screwCore = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 250, 16), mats.chrome);
    screwCore.position.y = 125;
    const screwHelix = new THREE.Mesh(leadscrewHelixGeo, mats.alu);
    screwHelix.position.y = 2;
    const screwKey = new THREE.Mesh(new THREE.BoxGeometry(1.4, 18, 1.4), mats.capRed);
    screwKey.position.set(3.2, 232, 0);
    screwGroup.add(screwCore, screwHelix, screwKey);
    tagPart(screwGroup, 'leadscrew', { chIdx: i });
    registerPart('leadscrew', screwGroup);
    cassetteGroup.add(screwGroup);

    // --- Moving Universal PETG Block 2: Stepped Carriage (z = +28 mm, +12 mm drive deck) ---
    const carriageGroup = new THREE.Group();
    carriageGroup.position.set(0, 250, 0);

    const carRearDeck = new THREE.Mesh(new THREE.BoxGeometry(56, 20.5, 22), mats.petgCutLight);
    carRearDeck.position.set(0, 11.25, 0);
    carRearDeck.castShadow = true;
    carriageGroup.add(carRearDeck);

    const striker = new THREE.Mesh(new THREE.BoxGeometry(7, 4, 10), mats.petgLight);
    striker.position.set(-25, 20.0, 10);
    carriageGroup.add(striker);

    // 4.0 mm solid structural web (z = 11..15) + stepped twin gussets linking z = 0 -> z = +28
    const carWeb = new THREE.Mesh(new THREE.BoxGeometry(38, 18, 4.0), mats.petgCut);
    carWeb.position.set(0, 5.5, 13.0);
    carriageGroup.add(carWeb);
    [-15.5, 15.5].forEach((gx) => {
      const gus = new THREE.Mesh(new THREE.BoxGeometry(5.5, 14, 13), mats.petgCut);
      gus.position.set(gx, 9.0, 17.5);
      gus.rotation.x = 0.35;
      carriageGroup.add(gus);
    });

    // Forward universal captive thumb-flange pocket centered at z = +28.0 mm
    const lowerFork = new THREE.Mesh(carriageForkGeo, mats.petgCutLight);
    lowerFork.position.set(0, -3.0, SYRINGE_Z);
    [-1, 1].forEach((sx) => {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(3.2, 4.0, 4.2), mats.petgCut);
      rib.position.set(sx * 5.2, -2.5, SYRINGE_Z + 6.8);
      carriageGroup.add(rib);
    });
    const upperCeiling = new THREE.Mesh(carriageCeilGeo, mats.petgCutLight);
    upperCeiling.position.set(0, padThick + 0.08, SYRINGE_Z);
    [-16.5, 16.5].forEach((wx) => {
      const sw = new THREE.Mesh(new THREE.BoxGeometry(5.0, 12.6, 26.0), mats.petgCut);
      sw.position.set(wx, 3.3, SYRINGE_Z);
      carriageGroup.add(sw);
    });
    carriageGroup.add(lowerFork, upperCeiling);

    // Teal snap-in 10 cc step-reducer collar on CH2-CH6 (adapts D25.0 -> D18.4 disc)
    if (!isWhiteCh) {
      const reducer = new THREE.Mesh(reducerShim10Geo, mats.tealReducer);
      reducer.position.set(0, 0.05, SYRINGE_Z);
      tagPart(reducer, 'reducer_10ml', { chIdx: i });
      registerPart('reducer_10ml', reducer);
      carriageGroup.add(reducer);
    }

    // 95 deg Lane-Safe Amber Quick-Release Keeper Gate
    const plungerGatePivot = new THREE.Group();
    plungerGatePivot.position.set(-17.0, 3.2, SYRINGE_Z + 13.2);
    const pPin = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, 14.5, 12), mats.chrome);
    const pGate = new THREE.Mesh(new THREE.BoxGeometry(34.0, 9.6, 3.4), mats.amberGate);
    pGate.position.set(17.0, 0, 0);
    const pLip = new THREE.Mesh(new THREE.BoxGeometry(10.0, 3.0, 5.2), mats.amberGate);
    pLip.position.set(17.0, -3.2, -2.5);
    const pTab = new THREE.Mesh(new THREE.BoxGeometry(5.0, 9.6, 6.2), mats.amberGate);
    pTab.position.set(34.0, 0, 2.2);
    plungerGatePivot.add(pPin, pGate, pLip, pTab);
    tagPart(plungerGatePivot, 'plunger_latch', { chIdx: i });
    registerPart('plunger_latch', plungerGatePivot);
    carriageGroup.add(plungerGatePivot);

    // Top-Mounted Machined Brass TR8x2 T-Flange Nut (face compression + 4x M3x25 bolts + captive hex nuts)
    const nutGroup = new THREE.Group();
    nutGroup.position.set(0, DRIVE_OFFSET_Y, 0);
    const brassFlange = new THREE.Mesh(new THREE.CylinderGeometry(11.0, 11.0, 3.5, 28), mats.brass);
    brassFlange.position.y = 11.25;
    const brassCollar = new THREE.Mesh(new THREE.CylinderGeometry(5.8, 5.8, 10.2, 22), mats.brass);
    brassCollar.position.y = 4.6;
    nutGroup.add(brassFlange, brassCollar);
    for (let b = 0; b < 4; b++) {
      const ang = (b / 4) * Math.PI * 2 + Math.PI / 4;
      const bx = Math.cos(ang) * 8.0;
      const bz = Math.sin(ang) * 8.0;
      const boltHead = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, 2.8, 10), mats.chrome);
      boltHead.position.set(bx, 14.3, bz);
      const boltStem = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.3, 24, 8), mats.chrome);
      boltStem.position.set(bx, 1.5, bz);
      const capHex = new THREE.Mesh(new THREE.CylinderGeometry(2.9, 2.9, 2.6, 6), mats.chrome);
      capHex.position.set(bx, -11.4, bz);
      nutGroup.add(boltHead, boltStem, capHex);
    }
    tagPart(nutGroup, 'brass_nut', { chIdx: i });
    registerPart('brass_nut', nutGroup);
    carriageGroup.add(nutGroup);

    // Twin 24 mm LM8UU Linear Ball Bearings on rear rods
    const lmGroup = new THREE.Group();
    lmGroup.position.y = DRIVE_OFFSET_Y;
    [-21, 21].forEach((lx) => {
      const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(7.6, 7.6, 24.0, 24), mats.alu);
      sleeve.position.set(lx, 0, 0);
      const sealTop = new THREE.Mesh(new THREE.CylinderGeometry(7.8, 7.8, 2.0, 24), mats.rubberBlack);
      sealTop.position.set(lx, 11.4, 0);
      const sealBot = new THREE.Mesh(new THREE.CylinderGeometry(7.8, 7.8, 2.0, 24), mats.rubberBlack);
      sealBot.position.set(lx, -11.4, 0);
      const clampBolt = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, 4.0, 6), mats.chrome);
      clampBolt.rotation.x = Math.PI / 2;
      clampBolt.position.set(lx > 0 ? lx + 5 : lx - 5, 0, 12.2);
      lmGroup.add(sleeve, sealTop, sealBot, clampBolt);
    });
    tagPart(lmGroup, 'lm8uu', { chIdx: i });
    registerPart('lm8uu', lmGroup);
    carriageGroup.add(lmGroup);

    tagPart(carriageGroup, 'carriage', { chIdx: i });
    tagPart(nutGroup, 'brass_nut', { chIdx: i });
    tagPart(lmGroup, 'lm8uu', { chIdx: i });
    tagPart(plungerGatePivot, 'plunger_latch', { chIdx: i });
    registerPart('carriage', carriageGroup);
    cassetteGroup.add(carriageGroup);

    // --- Industrial Thick-Wall Zero-Draft Paste Barrel (z = +28.0 mm, bottom y = 97 mm) ---
    const syringeGroup = new THREE.Group();
    syringeGroup.position.set(0, 0, SYRINGE_Z);

    // Bayonet twist-lock ear-flange (sits in Block 3 slot at y = flangeBaseY!)
    const flange = new THREE.Mesh(isWhiteCh ? flange30Geo : flange10Geo, mats.plasticWhite);
    flange.position.y = flangeBaseY;
    syringeGroup.add(flange);

    // Heavy ribbed industrial Luer-Lock bottom collar
    const luerShoulder = new THREE.Mesh(
      new THREE.CylinderGeometry(barrelOuterR, 6.2, 4.2, 28),
      mats.plasticWhite
    );
    luerShoulder.position.y = 95.0;
    const luerHub = new THREE.Mesh(new THREE.CylinderGeometry(5.5, 5.1, 10.0, 22), mats.plasticWhite);
    luerHub.position.y = 88.5;
    syringeGroup.add(luerShoulder, luerHub);

    // Translucent zero-draft thick-wall polypropylene outer barrel + visible wall rim ring
    const barrelMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(barrelOuterR, barrelOuterR, barrelH, 34),
      new THREE.MeshPhysicalMaterial({ color: 0xf1f5f9, roughness: 0.14, metalness: 0.0, transparent: true, opacity: 0.30, depthWrite: false })
    );
    barrelMesh.position.y = 97.0 + barrelH / 2;
    const wallRim = new THREE.Mesh(
      new THREE.RingGeometry(barrelInnerR, barrelOuterR, 34),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, side: THREE.DoubleSide, transparent: true, opacity: 0.72 })
    );
    wallRim.rotation.x = Math.PI / 2;
    wallRim.position.y = flangeBaseY - 0.1;
    syringeGroup.add(barrelMesh, wallRim);

    // Printed graduation scale wrap (cc markings)
    const scaleWrap = new THREE.Mesh(
      new THREE.CylinderGeometry(barrelOuterR + 0.16, barrelOuterR + 0.16, barrelH - 14, 34, 1, true),
      new THREE.MeshBasicMaterial({ map: makeSyringeLabelTexture(chLabel, maxMl), transparent: true, opacity: 0.92, depthWrite: false })
    );
    scaleWrap.position.y = 97.0 + barrelH / 2;
    scaleWrap.rotation.y = -Math.PI * 0.22;
    syringeGroup.add(scaleWrap);

    // Dynamic glossy wet oil-paint column inside thick-wall barrel (bottom = y 99.0 mm)
    const paintMat = new THREE.MeshStandardMaterial({ color: 0xd49574, roughness: 0.15, metalness: 0.03 });
    const paintCol = new THREE.Mesh(new THREE.CylinderGeometry(barrelInnerR - 0.35, barrelInnerR - 0.35, 1, 28), paintMat);
    paintCol.position.y = PAINT_BOT_Y;
    paintCol.userData._skipHighlight = true;
    syringeGroup.add(paintCol);

    // Cyan HDPE SmoothFlow Double-Lip Wiper Piston + Snap-In Molded Cruciform Plunger Rod!
    const stopperGroup = new THREE.Group();
    const wiperGroup = new THREE.Group();
    const lipBot = new THREE.Mesh(
      new THREE.CylinderGeometry(barrelInnerR - 0.55, barrelInnerR - 0.12, 2.6, 30),
      mats.wiperLip
    );
    lipBot.position.y = 1.3;
    const wiperWaist = new THREE.Mesh(
      new THREE.CylinderGeometry(barrelInnerR - 1.55, barrelInnerR - 1.55, 4.4, 28),
      mats.wiperBlue
    );
    wiperWaist.position.y = 4.8;
    const lipTop = new THREE.Mesh(
      new THREE.CylinderGeometry(barrelInnerR - 0.12, barrelInnerR - 0.55, 2.6, 30),
      mats.wiperLip
    );
    lipTop.position.y = 8.3;
    const snapSocket = new THREE.Mesh(
      new THREE.CylinderGeometry(barrelInnerR * 0.54, barrelInnerR * 0.62, 2.4, 22),
      mats.wiperBlue
    );
    snapSocket.position.y = 10.6;
    wiperGroup.add(lipBot, wiperWaist, lipTop, snapSocket);
    tagPart(wiperGroup, 'wiper_piston', { chIdx: i });
    registerPart('wiper_piston', wiperGroup);

    // Snap-in industrial cruciform (+) plunger rod (123 mm CH1 30cc / 96 mm CH2-6 10cc)
    const finW = barrelInnerR * 1.36;
    const stemH = stemLenMm - 10.6;
    const stemA = new THREE.Mesh(new THREE.BoxGeometry(finW, stemH, 2.2), mats.plasticWhite);
    stemA.position.y = 10.6 + stemH / 2;
    const stemB = new THREE.Mesh(new THREE.BoxGeometry(2.2, stemH, finW), mats.plasticWhite);
    stemB.position.y = 10.6 + stemH / 2;
    const stiffDisc1 = new THREE.Mesh(new THREE.CylinderGeometry(finW * 0.48, finW * 0.48, 1.5, 24), mats.plasticWhite);
    stiffDisc1.position.y = 10.6 + stemH * 0.34;
    const stiffDisc2 = new THREE.Mesh(new THREE.CylinderGeometry(finW * 0.48, finW * 0.48, 1.5, 24), mats.plasticWhite);
    stiffDisc2.position.y = 10.6 + stemH * 0.68;
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(5.6, barrelInnerR * 0.58), Math.min(5.6, barrelInnerR * 0.58), 5.0, 20), mats.plasticWhite);
    neck.position.y = stemLenMm - 2.5;

    const thumbPadGroup = new THREE.Group();
    thumbPadGroup.position.y = stemLenMm;
    const thumbDisc = new THREE.Mesh(new THREE.CylinderGeometry(padRadius, padRadius, padThick, 32), mats.plasticWhite);
    thumbDisc.position.y = padThick / 2;
    const thumbRim = new THREE.Mesh(new THREE.TorusGeometry(padRadius - 0.15, 0.25, 8, 32), mats.steelDark);
    thumbRim.rotation.x = Math.PI / 2;
    thumbRim.position.y = padThick;
    thumbPadGroup.add(thumbDisc, thumbRim);

    stopperGroup.add(wiperGroup, stemA, stemB, stiffDisc1, stiffDisc2, neck, thumbPadGroup);
    tagPart(stopperGroup, 'syringe', { chIdx: i });
    tagPart(wiperGroup, 'wiper_piston', { chIdx: i });
    tagPart(thumbPadGroup, 'plunger_head', { chIdx: i });
    registerPart('plunger_head', thumbPadGroup);
    syringeGroup.add(stopperGroup);

    tagPart(syringeGroup, 'syringe', { chIdx: i });
    tagPart(wiperGroup, 'wiper_piston', { chIdx: i });
    tagPart(thumbPadGroup, 'plunger_head', { chIdx: i });
    registerPart('syringe', syringeGroup);
    registerPart('syringes', syringeGroup);
    cassetteGroup.add(syringeGroup);

    // --- Conical Tapered 12G (Ivory) / 14G (Green) Nozzle ending at EXACT y = 56.0 mm ---
    const nozzleGroup = new THREE.Group();
    nozzleGroup.position.set(0, 0, SYRINGE_Z);
    const tipMat = isWhiteCh ? mats.tipIvory : mats.tipGreen;
    const tipCollar = new THREE.Mesh(new THREE.CylinderGeometry(4.9, 4.3, 6.5, 20), tipMat);
    tipCollar.position.y = 81.5;
    const tipCone = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 1.15, 22.8, 22), tipMat);
    tipCone.position.y = 67.4; // bottom = y 56.0 mm!
    nozzleGroup.add(tipCollar, tipCone);

    const capGroup = new THREE.Group();
    capGroup.position.y = 59.0;
    const capBody = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 3.6, 14, 16), mats.capRed);
    const capGrip = new THREE.Mesh(new THREE.CylinderGeometry(5.2, 5.2, 4, 8), mats.capRed);
    capGrip.position.y = -4.5;
    capGroup.add(capBody, capGrip);
    capGroup.visible = false;
    nozzleGroup.add(capGroup);

    const ribbonMat = new THREE.MeshStandardMaterial({ color: 0xd49574, roughness: 0.14, metalness: 0.02 });
    const ribbonMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.7, 7.0, 14), ribbonMat);
    ribbonMesh.position.y = 53.0;
    ribbonMesh.visible = false;
    ribbonMesh.userData._skipHighlight = true;
    ribbonMesh.userData._ignoreBounds = true;
    nozzleGroup.add(ribbonMesh);

    const oozeDropMesh = new THREE.Mesh(new THREE.SphereGeometry(2.8, 14, 12), ribbonMat);
    oozeDropMesh.position.y = 53.8;
    oozeDropMesh.visible = false;
    oozeDropMesh.userData._skipHighlight = true;
    oozeDropMesh.userData._ignoreBounds = true;
    nozzleGroup.add(oozeDropMesh);

    tagPart(nozzleGroup, 'nozzle', { chIdx: i });
    registerPart('nozzle', nozzleGroup);
    registerPart('nozzles', nozzleGroup);
    cassetteGroup.add(nozzleGroup);

    // Stepper harness cable routed neatly along upper rear 2020 rail -> TMC2209 socket
    const drvWorldX = 320 + (-56 + i * 16);
    const cableCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(cx, 415, -24),
      new THREE.Vector3(cx, 396, -48 - i * 1.2),
      new THREE.Vector3(cx + 18, 346, -52 - i * 1.2),
      new THREE.Vector3(228, 340, -50 - i * 1.1),
      new THREE.Vector3(234, 156, -46 - i * 1.1),
      new THREE.Vector3(drvWorldX, 58, -42),
    ]);
    const cableMesh = new THREE.Mesh(new THREE.TubeGeometry(cableCurve, 28, 1.5, 8, false), mats.cableBlack);
    tagPart(cableMesh, 'cables', { chIdx: i });
    registerPart('cables', cableMesh);
    machineRoot.add(cableMesh);

    cassettes.push({
      index: i,
      label: chLabel,
      maxMl,
      maxStrokeMm,
      stemLenMm,
      padThick,
      cradleBaseY,
      group: cassetteGroup,
      rodsGroup,
      noseGroup,
      cradleGroup,
      barrelGatePivot,
      topBlockGroup,
      thrustLower,
      thrustUpper,
      endstopGroup,
      esLedMat,
      couplerGroup,
      motorGroup,
      screwGroup,
      carriageGroup,
      upperCeiling,
      plungerGatePivot,
      syringeGroup,
      paintCol,
      paintMat,
      stopperGroup,
      nozzleGroup,
      capGroup,
      ribbonMesh,
      ribbonMat,
      oozeDropMesh,
      cableCurve,
      nominalCarriageY: 260,
    });
  }

  // --- Toggleable Bambu A1 mini 180x180 mm Flat Build-Plate Preview ---
  const a1MiniPlateGroup = new THREE.Group();
  a1MiniPlateGroup.position.set(channelXs[0], 51.8, 20);
  const pPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(180, 180),
    new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.14, side: THREE.DoubleSide })
  );
  pPlane.rotation.x = -Math.PI / 2;
  a1MiniPlateGroup.add(pPlane);
  const bMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  [[-90, 0, 2, 182], [90, 0, 2, 182], [0, -90, 182, 2], [0, 90, 182, 2]].forEach(([bx, bz, bw, bd]) => {
    const edge = new THREE.Mesh(new THREE.BoxGeometry(bw, 1.5, bd), bMat);
    edge.position.set(bx, 0.6, bz);
    a1MiniPlateGroup.add(edge);
  });
  const ghostMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.28, side: THREE.DoubleSide });
  [
    { x: -38, z: -36, w: 62, d: 72, tag: 'BLOCK 1' },
    { x: 38, z: -36, w: 58, d: 56, tag: 'BLOCK 2' },
    { x: -38, z: 36, w: 62, d: 58, tag: 'BLOCK 3' },
    { x: 38, z: 36, w: 56, d: 42, tag: 'NOSE GUIDE' },
  ].forEach((gp) => {
    const pad = new THREE.Mesh(new THREE.BoxGeometry(gp.w, 2.0, gp.d), ghostMat);
    pad.position.set(gp.x, 1.5, gp.z);
    const lbl = new THREE.Mesh(
      new THREE.PlaneGeometry(54, 14),
      new THREE.MeshBasicMaterial({ map: makeSmallTagTexture(gp.tag, '#bae6fd'), transparent: true })
    );
    lbl.rotation.x = -Math.PI / 2;
    lbl.position.set(gp.x, 2.8, gp.z);
    a1MiniPlateGroup.add(pad, lbl);
  });
  const plateLabel = new THREE.Mesh(
    new THREE.PlaneGeometry(184, 22),
    new THREE.MeshBasicMaterial({ map: makePlateLabelTexture(), transparent: true, side: THREE.DoubleSide })
  );
  plateLabel.rotation.x = -Math.PI / 2;
  plateLabel.position.set(0, 1.6, 102);
  a1MiniPlateGroup.add(plateLabel);
  a1MiniPlateGroup.userData._ignoreBounds = true;
  a1MiniPlateGroup.visible = false;
  machineRoot.add(a1MiniPlateGroup);

  // =========================================================================
  // 3. CLIP-IN 5 mm WAITING PALETTE TRAY (ALIGNED UNDER z = +28 mm TIPS!)
  // =========================================================================
  const trayGroup = new THREE.Group();
  trayGroup.position.set(0, 0, SYRINGE_Z);
  machineRoot.add(trayGroup);

  const trayBase = new THREE.Mesh(new THREE.BoxGeometry(426, 47.5, 96), mats.petg);
  trayBase.position.set(0, 23.75, 0);
  trayBase.castShadow = true;
  trayBase.receiveShadow = true;
  const trayHandle = new THREE.Mesh(new THREE.BoxGeometry(92, 10, 12), mats.petgLight);
  trayHandle.position.set(0, 24, 53);
  const palettePlate = new THREE.Mesh(new THREE.BoxGeometry(408, 3.5, 84), mats.paletteMidGrey);
  palettePlate.position.set(0, 49.25, 0); // top face = EXACTLY y 51.0 mm
  palettePlate.receiveShadow = true;
  trayGroup.add(trayBase, trayHandle, palettePlate);

  [[-198, -38], [198, -38], [-198, 38], [198, 38]].forEach(([px, pz]) => {
    const clip = new THREE.Mesh(new THREE.BoxGeometry(10, 4, 8), mats.chrome);
    clip.position.set(px, 51.0, pz);
    trayGroup.add(clip);
  });

  const trayBlobs = [];
  for (let i = 0; i < 6; i++) {
    const bMat = new THREE.MeshStandardMaterial({ color: 0xd49574, roughness: 0.14, metalness: 0.03 });
    const bMesh = new THREE.Mesh(new THREE.SphereGeometry(12, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.55), bMat);
    bMesh.scale.set(1, 0.45, 1);
    bMesh.position.set(channelXs[i], 50.8, 0);
    bMesh.castShadow = true;
    bMesh.visible = false;
    bMesh.userData._skipHighlight = true;
    trayGroup.add(bMesh);
    trayBlobs.push({ mesh: bMesh, mat: bMat });
  }
  tagPart(trayGroup, 'tray');
  registerPart('tray', trayGroup);
  anchors.set('tray', palettePlate);

  // =========================================================================
  // 4. DIGITAL 0.01 g POCKET CALIBRATION SCALE & STOP6 ARM BUTTON
  // =========================================================================
  const scaleGroup = new THREE.Group();
  scaleGroup.position.set(-290, 0, 62);
  machineRoot.add(scaleGroup);
  const scaleBody = new THREE.Mesh(new THREE.BoxGeometry(74, 16, 108), mats.steelDark);
  scaleBody.position.y = 8;
  scaleBody.castShadow = true;
  const scalePan = new THREE.Mesh(new THREE.BoxGeometry(62, 3, 62), mats.alu);
  scalePan.position.set(0, 17.5, -14);
  let lastScaleLcdKey = '';
  const scaleLcdMat = new THREE.MeshBasicMaterial({ map: makeScaleLcdTexture('0.00 g', '0.01g TARE') });
  const scaleLcd = new THREE.Mesh(new THREE.PlaneGeometry(54, 24), scaleLcdMat);
  scaleLcd.rotation.x = -Math.PI / 2;
  scaleLcd.position.set(0, 16.3, 35);
  scaleGroup.add(scaleBody, scalePan, scaleLcd);
  tagPart(scaleGroup, 'scale');
  registerPart('scale', scaleGroup);
  anchors.set('scale', scalePan);

  const stop6Group = new THREE.Group();
  stop6Group.position.set(215, 20, 185);
  machineRoot.add(stop6Group);
  const pod = new THREE.Mesh(new THREE.BoxGeometry(28, 16, 28), mats.petg);
  pod.position.y = 8;
  const bezel = new THREE.Mesh(new THREE.CylinderGeometry(10.5, 11.5, 4, 24), mats.chrome);
  bezel.position.y = 17;
  const stop6LedMat = new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10b981, emissiveIntensity: 0.9, roughness: 0.25 });
  const stop6Cap = new THREE.Mesh(new THREE.CylinderGeometry(8.5, 8.5, 5, 24), stop6LedMat);
  stop6Cap.position.y = 20;
  stop6Group.add(pod, bezel, stop6Cap);
  tagPart(stop6Group, 'stop6');
  registerPart('stop6', stop6Group);
  anchors.set('stop6', stop6Cap);

  // =========================================================================
  // 5. RIGHT-SIDE ELECTRONICS BAY: MANTA M8P + CB1 + 24V BRICK
  // =========================================================================
  const electronicsRoot = new THREE.Group();
  electronicsRoot.position.set(320, 0, -12);
  machineRoot.add(electronicsRoot);

  const boardGroup = new THREE.Group();
  boardGroup.position.set(0, 46, 0);
  boardGroup.rotation.x = 0.34;
  electronicsRoot.add(boardGroup);
  const boardStand = new THREE.Mesh(new THREE.BoxGeometry(156, 12, 98), mats.petg);
  boardStand.position.y = -8;
  boardStand.castShadow = true;
  const pcbMesh = new THREE.Mesh(new THREE.BoxGeometry(150, 2.5, 92), mats.pcbMain);
  pcbMesh.castShadow = true;
  boardGroup.add(boardStand, pcbMesh);

  const driverHeatsinks = [];
  for (let d = 0; d < 8; d++) {
    const dx = -56 + d * 16;
    const sock = new THREE.Mesh(new THREE.BoxGeometry(13, 3, 21), mats.rubberBlack);
    sock.position.set(dx, 2.5, -24);
    boardGroup.add(sock);
    if (d < 6) {
      const hsGroup = new THREE.Group();
      hsGroup.position.set(dx, 7.5, -24);
      const hsMat = mats.heatsinkBlue.clone();
      hsGroup.add(new THREE.Mesh(new THREE.BoxGeometry(10.5, 3, 14), hsMat));
      for (let f = -4; f <= 4; f += 2.6) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(10.5, 7, 1.1), hsMat);
        fin.position.set(0, 4, f);
        hsGroup.add(fin);
      }
      hsGroup.traverse((o) => { o.userData._skipBoardHighlight = true; });
      boardGroup.add(hsGroup);
      driverHeatsinks.push({ group: hsGroup, mat: hsMat });
    }
  }

  const cb1Pcb = new THREE.Mesh(new THREE.BoxGeometry(56, 3, 40), mats.steelDark);
  cb1Pcb.position.set(32, 6, 16);
  const cb1HsBase = new THREE.Mesh(new THREE.BoxGeometry(46, 3, 32), mats.heatsinkBlack);
  cb1HsBase.position.set(32, 9, 16);
  boardGroup.add(cb1Pcb, cb1HsBase);
  for (let f = -18; f <= 18; f += 5) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(2.2, 9, 32), mats.heatsinkBlack);
    fin.position.set(32 + f, 14, 16);
    boardGroup.add(fin);
  }

  const dcinTerm = new THREE.Mesh(new THREE.BoxGeometry(18, 10, 12), mats.termGreen);
  dcinTerm.position.set(-56, 6, 32);
  const bladeFuse = new THREE.Mesh(new THREE.BoxGeometry(15, 11, 4.5), mats.fuseYellow);
  bladeFuse.position.set(-34, 7, 32);
  const pwrLed = new THREE.Mesh(
    new THREE.SphereGeometry(2.2, 10, 10),
    new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 1.4 })
  );
  pwrLed.position.set(-16, 4, 34);
  pwrLed.userData._skipBoardHighlight = true;
  boardGroup.add(dcinTerm, bladeFuse, pwrLed);
  tagPart(boardGroup, 'board');
  registerPart('board', boardGroup);
  anchors.set('board', pcbMesh);

  const antennaGroup = new THREE.Group();
  antennaGroup.position.set(68, 62, -2);
  electronicsRoot.add(antennaGroup);
  const smaNut = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 4.2, 8, 6), mats.brass);
  const antHinge = new THREE.Mesh(new THREE.CylinderGeometry(4.0, 4.0, 12, 16), mats.rubberBlack);
  antHinge.position.y = 10;
  const antWhip = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 3.6, 86, 16), mats.rubberBlack);
  antWhip.position.y = 58;
  const antTip = new THREE.Mesh(new THREE.SphereGeometry(2.5, 12, 12), mats.rubberBlack);
  antTip.position.y = 101;
  antennaGroup.add(smaNut, antHinge, antWhip, antTip);

  const wifiRings = [];
  for (let r = 0; r < 3; r++) {
    const rMat = new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.7, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(8, 10.5, 28), rMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 98;
    ring.userData._ignoreBounds = true;
    antennaGroup.add(ring);
    wifiRings.push({ mesh: ring, mat: rMat });
  }
  tagPart(antennaGroup, 'antenna');
  registerPart('antenna', antennaGroup);
  anchors.set('antenna', antTip);

  const psuGroup = new THREE.Group();
  psuGroup.position.set(-10, 0, 114);
  electronicsRoot.add(psuGroup);
  const brick = new THREE.Mesh(new THREE.BoxGeometry(106, 26, 48), mats.rubberBlack);
  brick.position.y = 13;
  brick.castShadow = true;
  const brickBand = new THREE.Mesh(new THREE.BoxGeometry(107, 3, 49), mats.steelDark);
  brickBand.position.y = 13;
  const brickLed = new THREE.Mesh(
    new THREE.SphereGeometry(2.0, 10, 10),
    new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 1.5 })
  );
  brickLed.position.set(-34, 26.5, 10);
  brickLed.userData._skipHighlight = true;
  psuGroup.add(brick, brickBand, brickLed);
  tagPart(psuGroup, 'psu');
  registerPart('psu', psuGroup);
  anchors.set('psu', brick);

  const barrelGroup = new THREE.Group();
  barrelGroup.position.set(-56, 12, 72);
  electronicsRoot.add(barrelGroup);
  const barrelPlug = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, 16, 16), mats.rubberBlack);
  barrelPlug.rotation.x = Math.PI / 2;
  const barrelTerm = new THREE.Mesh(new THREE.BoxGeometry(14, 10, 11), mats.termGreen);
  barrelTerm.position.z = -12;
  barrelGroup.add(barrelPlug, barrelTerm);

  electronicsRoot.add(
    new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(-48, 13, 92), new THREE.Vector3(-56, 12, 82)]), 10, 2.4, 8, false), mats.cableBlack)
  );
  const redWire = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(-52, 13, 56), new THREE.Vector3(-52, 34, 52), new THREE.Vector3(-52, 46, 38), new THREE.Vector3(-52, 42, 31)]), 18, 1.8, 8, false),
    mats.wireRed
  );
  const blkWire = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(-60, 13, 56), new THREE.Vector3(-60, 32, 52), new THREE.Vector3(-60, 44, 38), new THREE.Vector3(-60, 42, 31)]), 18, 1.8, 8, false),
    mats.cableBlack
  );
  redWire.userData._skipHighlight = true;
  blkWire.userData._skipHighlight = true;
  electronicsRoot.add(redWire, blkWire);
  tagPart(barrelGroup, 'barrel');
  registerPart('barrel', barrelGroup);
  anchors.set('barrel', barrelTerm);

  const pulseSpheres = [];
  for (let p = 0; p < 4; p++) {
    const pMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const sp = new THREE.Mesh(new THREE.SphereGeometry(3.8, 12, 12), pMat);
    sp.visible = false;
    sp.userData._ignoreBounds = true;
    machineRoot.add(sp);
    pulseSpheres.push({ mesh: sp, mat: pMat });
  }

  // =========================================================================
  // INTERACTIVE STATE, MACRO CAMERA AUTO-FIT & KINEMATICS ENGINE
  // =========================================================================
  const viewState = {
    mode: 'bench',
    cameraPreset: 'whole',
    stageId: null,
    activeChannelIdx: 0,
    designCheckId: 'offset_moment',
    assemblyStepIdx: 0,
    explode: 0.0,
    faultId: 'forgotten_cap',
    selectedPart: null,
    cutaway: false,
    latchesOpen: false,
    slopTest: false,
    showA1Plate: false,
    cyclePlaying: false,
    cycleStageIdx: 0,
    cycleProgress: 0,
    manualStrokeMm: null,
    yaw: Math.PI * 0.22,
    pitch: Math.PI * 0.165,
    zoom: 1.0,
  };

  const camAnim = {
    target: new THREE.Vector3(55, 215, 15),
    desiredTarget: new THREE.Vector3(55, 215, 15),
    halfW: 470,
    desiredHalfW: 470,
    yaw: viewState.yaw,
    pitch: viewState.pitch,
    zoom: 1.0,
  };

  function getActiveNominalCarriageY() {
    const c = cassettes[viewState.activeChannelIdx] || cassettes[0];
    const live = getLiveState ? getLiveState() : {};
    const ch = (live.channels || [])[viewState.activeChannelIdx] || { remaining_pct: 65 };
    const fillFrac = Math.max(0.08, Math.min(0.96, (ch.remaining_pct ?? 65) / 100));
    const baseStroke = viewState.manualStrokeMm !== null
      ? Math.max(0, Math.min(c.maxStrokeMm, viewState.manualStrokeMm))
      : c.maxStrokeMm * (1 - fillFrac);
    const paintH = c.maxStrokeMm - baseStroke;
    return PAINT_BOT_Y + paintH + c.stemLenMm;
  }

  function getFocusBounds() {
    const cx = channelXs[viewState.activeChannelIdx] ?? channelXs[0];
    if (viewState.cameraPreset === 'plunger') {
      const ny = getActiveNominalCarriageY();
      return new THREE.Box3(
        new THREE.Vector3(cx - 44, ny - 28, -18),
        new THREE.Vector3(cx + 44, ny + 38, 56)
      );
    }
    if (viewState.cameraPreset === 'thrust') {
      return new THREE.Box3(
        new THREE.Vector3(cx - 44, 304, -26),
        new THREE.Vector3(cx + 44, 420, 38)
      );
    }
    if (viewState.cameraPreset === 'nozzle') {
      return new THREE.Box3(
        new THREE.Vector3(cx - 48, 44, -22),
        new THREE.Vector3(cx + 68, 224, 58)
      );
    }
    if (viewState.cameraPreset === 'cassette') {
      return new THREE.Box3(
        new THREE.Vector3(cx - 46, 46, -48),
        new THREE.Vector3(cx + 46, 448, 58)
      );
    }
    if (viewState.cameraPreset === 'electronics') {
      return computeStaticBounds(electronicsRoot);
    }
    return computeStaticBounds(machineRoot);
  }

  function computeStaticBounds(root) {
    const box = new THREE.Box3();
    const meshBox = new THREE.Box3();
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (obj.userData?._ignoreBounds) return;
      if (!obj.isMesh || !obj.geometry || !obj.visible) return;
      let p = obj.parent;
      while (p) {
        if (!p.visible || p.userData?._ignoreBounds) return;
        p = p.parent;
      }
      if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
      meshBox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
      box.union(meshBox);
    });
    return box;
  }

  const fitProbe = new THREE.OrthographicCamera(-1, 1, 1, -1, -2000, 3000);
  function computeAutoFit() {
    const box = getFocusBounds();
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const dir = new THREE.Vector3(
      Math.cos(viewState.pitch) * Math.sin(viewState.yaw),
      Math.sin(viewState.pitch),
      Math.cos(viewState.pitch) * Math.cos(viewState.yaw)
    );
    fitProbe.position.copy(center).addScaledVector(dir, 900);
    fitProbe.lookAt(center);
    fitProbe.updateMatrixWorld(true);
    const inv = fitProbe.matrixWorldInverse;
    const corners = [
      new THREE.Vector3(box.min.x, box.min.y, box.min.z), new THREE.Vector3(box.min.x, box.min.y, box.max.z),
      new THREE.Vector3(box.min.x, box.max.y, box.min.z), new THREE.Vector3(box.min.x, box.max.y, box.max.z),
      new THREE.Vector3(box.max.x, box.min.y, box.min.z), new THREE.Vector3(box.max.x, box.min.y, box.max.z),
      new THREE.Vector3(box.max.x, box.max.y, box.min.z), new THREE.Vector3(box.max.x, box.max.y, box.max.z),
    ];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    corners.forEach((pt) => {
      pt.applyMatrix4(inv);
      if (pt.x < minX) minX = pt.x; if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y; if (pt.y > maxY) maxY = pt.y;
    });
    const cw = container.clientWidth || 760;
    const ch = container.clientHeight || 500;
    const aspect = cw / Math.max(ch, 1);
    const pad = viewState.cameraPreset === 'plunger' ? 1.08 : 1.12;
    camAnim.desiredTarget.copy(center);
    camAnim.desiredHalfW = Math.max((maxX - minX) * 0.5 * pad, (maxY - minY) * 0.5 * pad * aspect);
  }

  let dragging = false, movedPx = 0, lastX = 0, lastY = 0;
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  const onPointerDown = (e) => {
    dragging = true; movedPx = 0; lastX = e.clientX; lastY = e.clientY;
    renderer.domElement.style.cursor = 'grabbing';
  };
  const onPointerMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX; const dy = e.clientY - lastY;
    movedPx += Math.hypot(dx, dy); lastX = e.clientX; lastY = e.clientY;
    viewState.yaw -= dx * 0.007;
    viewState.pitch = Math.max(0.06, Math.min(1.25, viewState.pitch + dy * 0.006));
    computeAutoFit();
  };
  const onPointerUp = (e) => {
    if (!dragging) return;
    dragging = false; renderer.domElement.style.cursor = 'grab';
    if (movedPx < 6) {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hit = raycaster.intersectObjects(machineRoot.children, true).find((h) => h.object.userData?.partId && h.object.visible);
      if (hit) {
        viewState.selectedPart = hit.object.userData.partId;
        if (hit.object.userData.chIdx != null) viewState.activeChannelIdx = hit.object.userData.chIdx;
        if (onSelect) onSelect({ partId: viewState.selectedPart, chIdx: hit.object.userData.chIdx });
      }
    }
  };
  const onWheel = (e) => {
    e.preventDefault();
    viewState.zoom = Math.max(0.65, Math.min(3.2, viewState.zoom * (e.deltaY > 0 ? 0.92 : 1.09)));
  };

  renderer.domElement.style.cursor = 'grab';
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

  let lastCutaway = null;
  function syncCutawayMaterials(enableCut) {
    if (enableCut === lastCutaway) return;
    lastCutaway = enableCut;
    [mats.petgCut, mats.petgCutLight].forEach((m) => {
      m.transparent = enableCut;
      m.opacity = enableCut ? 0.25 : 1.0;
      m.depthWrite = !enableCut;
      m.needsUpdate = true;
    });
    machineRoot.traverse((obj) => {
      if (obj.isMesh && obj.userData._ownMat && obj.userData._isCutMat) {
        obj.material.transparent = enableCut;
        obj.material.opacity = enableCut ? 0.25 : 1.0;
        obj.material.depthWrite = !enableCut;
        obj.material.needsUpdate = true;
      }
    });
  }

  const highlightedMeshes = [];
  function clearHighlights() {
    while (highlightedMeshes.length) {
      const { mat, origEmissive, origIntensity } = highlightedMeshes.pop();
      mat.emissive.setHex(origEmissive);
      mat.emissiveIntensity = origIntensity;
    }
  }
  function applyHighlightToPart(partId, hexColor, intensity, onlyChIdx = null) {
    (partGroups.get(partId) || []).forEach((root) => {
      root.traverse((child) => {
        if (!child.isMesh || !child.material?.emissive || child.userData._skipHighlight) return;
        if (onlyChIdx != null && child.userData.chIdx != null && child.userData.chIdx !== onlyChIdx) return;
        if (partId === 'board' && child.userData._skipBoardHighlight) return;
        if (!child.userData._ownMat) {
          if (child.material === mats.petgCut || child.material === mats.petgCutLight) {
            child.userData._isCutMat = true;
          }
          child.material = child.material.clone();
          child.userData._ownMat = true;
        }
        highlightedMeshes.push({
          mat: child.material,
          origEmissive: child.material.emissive.getHex(),
          origIntensity: child.material.emissiveIntensity,
        });
        child.material.emissive.setHex(hexColor);
        child.material.emissiveIntensity = intensity;
      });
    });
  }

  function projectToScreen(worldPos) {
    const v = worldPos.clone().project(camera);
    const w = container.clientWidth || 760;
    const h = container.clientHeight || 500;
    return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, visible: v.z >= -1 && v.z <= 1 };
  }

  function renderCallouts(callouts) {
    if (
      viewState.mode === 'design' ||
      viewState.cameraPreset === 'plunger' ||
      viewState.cameraPreset === 'thrust' ||
      viewState.cameraPreset === 'nozzle'
    ) {
      overlayEl.innerHTML = '';
      return;
    }
    const w = container.clientWidth || 760;
    const h = container.clientHeight || 500;
    overlayEl.innerHTML = callouts
      .map((c) => {
        const pt = projectToScreen(c.worldPos);
        if (!pt.visible) return '';
        const x = Math.max(12, Math.min(w - 210, pt.x + 10));
        const y = Math.max(12, Math.min(h - 34, pt.y - 16));
        return `<div class="mx-iso-pin pin-${c.kind}" style="left:${x.toFixed(0)}px;top:${y.toFixed(0)}px">
          <span class="mx-iso-pin-dot"></span><span>${c.label}</span>
        </div>`;
      })
      .join('');
  }

  function easeInOut(f) {
    return f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2;
  }

  let running = false, rafId = null, t0 = performance.now(), lastNow = performance.now();
  let lastOverlayUpdate = 0, lastUiTick = 0, lastCw = width, lastCh = height;
  let lastCutKey = false;
  let lastPresetForFit = 'whole';

  function tick(now) {
    if (!running) return;
    const dt = Math.min(0.08, (now - lastNow) / 1000);
    lastNow = now;
    const t = (now - t0) / 1000;
    const live = getLiveState ? getLiveState() : {};
    const channels = live.channels || [];
    const cfg = live.config || {};
    const ex = viewState.mode === 'assembly' ? viewState.explode : 0;

    const cw = container.clientWidth || 760;
    const ch = container.clientHeight || 500;
    if (cw !== lastCw || ch !== lastCh) {
      lastCw = cw; lastCh = ch;
      renderer.setSize(cw, ch, false);
      computeAutoFit();
    }

    syncCutawayMaterials(Boolean(viewState.cutaway));
    a1MiniPlateGroup.visible = Boolean(viewState.showA1Plate);

    const cycStage = V1_PLUNGER_CYCLE_STAGES[viewState.cycleStageIdx] || V1_PLUNGER_CYCLE_STAGES[0];
    if (viewState.cyclePlaying && viewState.mode !== 'assembly') {
      viewState.cycleProgress += dt / cycStage.duration;
      if (viewState.cycleProgress >= 1.0) {
        viewState.cycleProgress = 0;
        viewState.cycleStageIdx = (viewState.cycleStageIdx + 1) % V1_PLUNGER_CYCLE_STAGES.length;
      }
    }

    // Crisp industrial 4-phase deltas (+0.45 mm prime, +2.4 mm extrude, dwell, -0.45 mm retract)
    const curStage = V1_PLUNGER_CYCLE_STAGES[viewState.cycleStageIdx] || V1_PLUNGER_CYCLE_STAGES[0];
    const cp = easeInOut(Math.max(0, Math.min(1, viewState.cycleProgress)));
    let cycleCarriageDeltaMm = 0;
    let cyclePlungerDeltaMm = 0;
    let cycleOozeAmt = 0;
    let cycleExtruding = false;
    if (viewState.cyclePlaying || viewState.cycleStageIdx > 0 || viewState.cycleProgress > 0.01) {
      if (curStage.id === 'prime') {
        cycleCarriageDeltaMm = 0.45 * cp;
        cyclePlungerDeltaMm = 0.45 * cp;
      } else if (curStage.id === 'extrude') {
        cycleExtruding = true;
        cycleCarriageDeltaMm = 0.45 + 2.4 * cp;
        cyclePlungerDeltaMm = 0.45 + 2.4 * cp;
      } else if (curStage.id === 'dwell') {
        cycleCarriageDeltaMm = 2.85;
        cyclePlungerDeltaMm = 2.85;
      } else if (curStage.id === 'retract') {
        cycleCarriageDeltaMm = 2.85 - 0.45 * cp;
        if (viewState.slopTest) {
          // 1.2 mm slop swallows 100% of the crisp 0.45 mm retract move!
          cyclePlungerDeltaMm = 2.85;
          cycleOozeAmt = 0.65 + 0.55 * cp;
        } else {
          cyclePlungerDeltaMm = 2.85 - 0.45 * cp;
          cycleOozeAmt = 0;
        }
      }
    }

    if (lastPresetForFit !== viewState.cameraPreset) {
      lastPresetForFit = viewState.cameraPreset;
      computeAutoFit();
    }
    camAnim.target.lerp(camAnim.desiredTarget, 0.14);
    camAnim.halfW += (camAnim.desiredHalfW - camAnim.halfW) * 0.14;
    camAnim.yaw += (viewState.yaw - camAnim.yaw) * 0.18;
    camAnim.pitch += (viewState.pitch - camAnim.pitch) * 0.18;
    camAnim.zoom += (viewState.zoom - camAnim.zoom) * 0.18;
    const aspect = cw / Math.max(ch, 1);
    const hw = camAnim.halfW / camAnim.zoom;
    const hh = hw / aspect;
    camera.left = -hw; camera.right = hw; camera.top = hh; camera.bottom = -hh;
    camera.updateProjectionMatrix();
    const camDir = new THREE.Vector3(
      Math.cos(camAnim.pitch) * Math.sin(camAnim.yaw),
      Math.sin(camAnim.pitch),
      Math.cos(camAnim.pitch) * Math.cos(camAnim.yaw)
    );
    camera.position.copy(camAnim.target).addScaledVector(camDir, 900);
    camera.lookAt(camAnim.target);

    const scaleKey = `${cfg.last_scale_reading_g ?? '0.00'}|${cfg.last_scale_channel_label ?? ''}`;
    if (scaleKey !== lastScaleLcdKey) {
      lastScaleLcdKey = scaleKey;
      scaleLcdMat.map?.dispose();
      scaleLcdMat.map = makeScaleLcdTexture(
        cfg.last_scale_reading_g != null ? `${Number(cfg.last_scale_reading_g).toFixed(2)} g` : '0.00 g',
        cfg.last_scale_channel_label ? `SHOT: ${cfg.last_scale_channel_label}` : '0.01g TARE'
      );
      scaleLcdMat.needsUpdate = true;
    }

    const isArmed = cfg.shed_armed_state === 'armed';
    stop6Cap.position.y = isArmed ? 18.6 : 20.5;
    stop6LedMat.color.setHex(isArmed ? 0x10b981 : cfg.shed_armed_state === 'fault' ? 0xf43f5e : 0x52525b);
    stop6LedMat.emissive.setHex(isArmed ? 0x10b981 : cfg.shed_armed_state === 'fault' ? 0xf43f5e : 0x000000);
    stop6LedMat.emissiveIntensity = isArmed ? 1.1 : cfg.shed_armed_state === 'fault' ? 1.2 : 0.0;

    const wifiUp = cfg.wifi_online !== false;
    wifiRings.forEach((wr, idx) => {
      const f = (t * 0.9 + idx / 3) % 1;
      const sc = 0.6 + f * 2.8;
      wr.mesh.scale.set(sc, sc, 1);
      wr.mesh.position.y = 95 + f * 26;
      wr.mat.color.setHex(wifiUp ? (viewState.stageId === 'wifi' ? 0x38bdf8 : 0x34d399) : 0xf43f5e);
      wr.mat.opacity = wifiUp ? (1 - f) * 0.78 : (Math.sin(t * 9) > 0 ? 0.75 : 0.1);
    });

    const traySlide = viewState.stageId === 'waiting' ? 14 * Math.sin(t * 2) + 16 : ex * 45;
    trayGroup.position.z = SYRINGE_Z + traySlide;

    const blobs = cfg.palette_blobs || [];
    const callouts = [];
    let activeTel = { strokeMm: 0, maxStrokeMm: 75.6, remainingMl: 30, screwTurns: 0 };

    cassettes.forEach((c, i) => {
      const ch = channels[i] || { remaining_pct: 65, phase: 'idle', cap_installed: false, homed: true, pigment: { display_hex: '#d49574' } };
      const hex = ch.pigment?.display_hex || '#d49574';
      const isActive = i === viewState.activeChannelIdx;
      const effectivePhase = ch.phase && ch.phase !== 'idle' ? ch.phase : (isActive && viewState.stageId ? viewState.stageId : 'idle');

      // Exploded mechanical offsets
      c.motorGroup.position.y = 405 + ex * 48;
      c.couplerGroup.position.y = 384.5 + ex * 22;
      c.thrustUpper.group.position.y = 12.5 + ex * 15;
      c.thrustLower.group.position.y = -12.5 - ex * 13;
      c.topBlockGroup.position.y = 348 + ex * 5;
      c.noseGroup.position.y = 148 - ex * 16;
      c.nozzleGroup.position.y = -ex * 18;

      // Lane-safe 95 deg (-1.66 rad) forward-swinging amber quick-release gates!
      const openActive = isActive && viewState.latchesOpen;
      const gateAngle = openActive ? -1.66 : 0;
      c.plungerGatePivot.rotation.y += (gateAngle - c.plungerGatePivot.rotation.y) * 0.2;
      c.barrelGatePivot.rotation.y += (gateAngle - c.barrelGatePivot.rotation.y) * 0.2;
      const targetSyrZ = SYRINGE_Z + (openActive ? 18 : 0) + ex * 16;
      c.syringeGroup.position.z += (targetSyrZ - c.syringeGroup.position.z) * 0.18;
      c.nozzleGroup.position.z = c.syringeGroup.position.z;
      c.cradleGroup.position.z = ex * 10;

      const baseFill = Math.max(0.08, Math.min(0.96, (ch.remaining_pct ?? 65) / 100));
      const baseStroke = isActive && viewState.manualStrokeMm !== null
        ? Math.max(0, Math.min(c.maxStrokeMm, viewState.manualStrokeMm))
        : c.maxStrokeMm * (1 - baseFill);

      const benchDrop = effectivePhase === 'extruding' ? 2.5 * ((Math.sin(t * 3.0) + 1) / 2) : 0;
      const benchLift = effectivePhase === 'retracting' ? -0.45 * ((Math.sin(t * 5.0) + 1) / 2) : 0;

      const carriageStrokeMm = Math.max(
        0,
        Math.min(c.maxStrokeMm, baseStroke + (isActive ? cycleCarriageDeltaMm : 0) + benchDrop + benchLift)
      );
      const plungerStrokeMm = Math.max(
        0,
        Math.min(c.maxStrokeMm, baseStroke + (isActive ? cyclePlungerDeltaMm : 0) + benchDrop + (viewState.slopTest && isActive ? 0 : benchLift))
      );

      const paintHeight = Math.max(0.5, c.maxStrokeMm - plungerStrokeMm);
      const stopperBottomY = PAINT_BOT_Y + paintHeight;
      const carriagePadBottomY = PAINT_BOT_Y + (c.maxStrokeMm - carriageStrokeMm) + c.stemLenMm;

      c.nominalCarriageY = PAINT_BOT_Y + (c.maxStrokeMm - baseStroke) + c.stemLenMm;
      c.paintMat.color.set(hex);
      c.paintCol.scale.y = paintHeight;
      c.paintCol.position.y = PAINT_BOT_Y + paintHeight / 2;
      c.stopperGroup.position.y = stopperBottomY;
      c.carriageGroup.position.y = carriagePadBottomY + ex * 10;

      c.upperCeiling.position.y = c.padThick + (isActive && viewState.slopTest ? 1.20 : 0.08);

      const screwAngle = (carriageStrokeMm / 2.0) * Math.PI * 2;
      c.screwGroup.rotation.y = screwAngle;
      c.couplerGroup.rotation.y = screwAngle;
      c.thrustLower.collarGroup.rotation.y = screwAngle;
      c.thrustUpper.collarGroup.rotation.y = screwAngle;
      c.thrustLower.cageGroup.rotation.y = screwAngle * 0.5;
      c.thrustUpper.cageGroup.rotation.y = screwAngle * 0.5;

      c.esLedMat.emissiveIntensity = carriageStrokeMm < 2.5 ? 1.6 : 0.15;

      const showCap = Boolean(ch.cap_installed) || (viewState.mode === 'troubleshoot' && viewState.faultId === 'forgotten_cap' && isActive);
      c.capGroup.visible = showCap;
      if (showCap) c.capGroup.rotation.y = t * 0.6;

      c.ribbonMat.color.set(hex);
      const showRibbon = ((isActive && cycleExtruding) || effectivePhase === 'extruding') && !showCap && !openActive;
      c.ribbonMesh.visible = showRibbon;

      const showOoze = isActive && viewState.slopTest && cycleOozeAmt > 0.01 && !showCap;
      c.oozeDropMesh.visible = showOoze;
      if (showOoze) {
        c.oozeDropMesh.scale.setScalar(0.55 + cycleOozeAmt * 0.65);
        c.oozeDropMesh.position.y = 54.4 - cycleOozeAmt * 1.4;
      }

      if (isActive) {
        activeTel = {
          strokeMm: Number(carriageStrokeMm.toFixed(2)),
          maxStrokeMm: c.maxStrokeMm,
          remainingMl: Number(((c.maxStrokeMm - plungerStrokeMm) / c.maxStrokeMm * c.maxMl).toFixed(2)),
          screwTurns: Number((carriageStrokeMm / 2.0).toFixed(2)),
        };
      }

      const chBlobs = blobs.filter((b) => Number(b.position) === i + 1);
      const blobEntry = trayBlobs[i];
      if (chBlobs.length > 0 || showRibbon) {
        const vol = chBlobs.reduce((acc, b) => acc + Number(b.volume_ml || 0), 0) || 0.35;
        const sc = Math.max(0.55, Math.min(1.65, 0.55 + vol * 0.7));
        blobEntry.mat.color.set(hex);
        blobEntry.mesh.scale.set(sc, sc * 0.45, sc);
        blobEntry.mesh.visible = true;
      } else {
        blobEntry.mesh.visible = false;
      }

      const drv = driverHeatsinks[i];
      if (drv) {
        if (ch.phase === 'fault' || (showCap && ch.phase !== 'idle')) {
          drv.mat.color.setHex(0xe11d48); drv.mat.emissive.setHex(0xe11d48); drv.mat.emissiveIntensity = 0.5 + 0.5 * Math.sin(t * 9);
        } else if (effectivePhase !== 'idle' && effectivePhase !== 'waiting') {
          drv.mat.color.setHex(0x38bdf8); drv.mat.emissive.setHex(0x0ea5e9); drv.mat.emissiveIntensity = 0.7;
        } else {
          drv.mat.color.setHex(0x2563eb); drv.mat.emissive.setHex(0x000000); drv.mat.emissiveIntensity = 0;
        }
      }

      if (ch.phase === 'fault') {
        const wp = new THREE.Vector3(); c.nozzleGroup.getWorldPosition(wp); wp.y += 58;
        callouts.push({ worldPos: wp, kind: 'err', label: `${c.label}: StallGuard Cap/Clog` });
      } else if (ch.cap_installed && viewState.mode !== 'assembly') {
        const wp = new THREE.Vector3(); c.nozzleGroup.getWorldPosition(wp); wp.y += 58;
        callouts.push({ worldPos: wp, kind: 'warn', label: `${c.label}: Cap On` });
      }
    });

    const showPulse = viewState.stageId === 'power' || viewState.stageId === 'priming' || viewState.stageId === 'extruding' || cfg.shed_armed_state === 'dispensing';
    const activeCurve = cassettes[viewState.activeChannelIdx]?.cableCurve || cassettes[0].cableCurve;
    pulseSpheres.forEach((ps, idx) => {
      ps.mesh.visible = showPulse;
      if (showPulse) {
        const f = 1.0 - ((t * 0.75 + idx / pulseSpheres.length) % 1);
        ps.mesh.position.copy(activeCurve.getPointAt(f));
        ps.mat.color.setHex(viewState.stageId === 'power' ? 0xf59e0b : 0x38bdf8);
      }
    });

    clearHighlights();
    const pulseAmt = 0.42 + 0.30 * Math.sin(t * 7);
    const activeOnly = (viewState.cameraPreset === 'whole' || viewState.cameraPreset === 'electronics') ? null : viewState.activeChannelIdx;

    if (viewState.mode === 'assembly') {
      const st = ASSEMBLY_STEPS[viewState.assemblyStepIdx];
      (st?.highlight || []).forEach((pid) => applyHighlightToPart(pid, 0xd49574, 0.38, activeOnly));
    } else if (viewState.mode === 'design') {
      const dc = V1_DESIGN_CHECKS.find((d) => d.id === viewState.designCheckId);
      (dc?.highlight || []).forEach((pid) => applyHighlightToPart(pid, 0x38bdf8, 0.24, viewState.activeChannelIdx));
    } else if (viewState.mode === 'troubleshoot') {
      const f = FAULT_SCENARIOS.find((x) => x.id === viewState.faultId);
      if (f) {
        const cHex = f.severity === 'error' ? 0xf43f5e : 0xf59e0b;
        const list = viewState.cameraPreset === 'whole' ? f.wholeParts : f.parts;
        list.forEach((pid) => applyHighlightToPart(pid, cHex, pulseAmt, viewState.activeChannelIdx));
      }
    } else if (viewState.stageId) {
      const st = BENCH_PROCESS_STAGES.find((s) => s.id === viewState.stageId);
      (st?.focusParts || []).forEach((pid) => applyHighlightToPart(pid, 0x38bdf8, 0.24, viewState.activeChannelIdx));
    }

    if (!wifiUp) {
      applyHighlightToPart('antenna', 0xf43f5e, pulseAmt);
      const wp = new THREE.Vector3(); anchors.get('antenna').getWorldPosition(wp);
      callouts.push({ worldPos: wp, kind: 'err', label: 'Shed Wi-Fi Offline' });
    }
    if (viewState.selectedPart) {
      applyHighlightToPart(viewState.selectedPart, 0xd49574, 0.30, activeOnly);
    }

    if (lastCutKey !== Boolean(viewState.cutaway)) {
      lastCutKey = Boolean(viewState.cutaway);
      syncCutawayMaterials(lastCutKey);
    } else if (viewState.cutaway) {
      machineRoot.traverse((obj) => {
        if (obj.isMesh && obj.userData._isCutMat && obj.material.opacity !== 0.25) {
          obj.material.transparent = true;
          obj.material.opacity = 0.25;
          obj.material.depthWrite = false;
        }
      });
    }

    renderer.render(scene, camera);

    if (now - lastOverlayUpdate > 65) {
      lastOverlayUpdate = now;
      renderCallouts(callouts);
    }

    if (onStateTick && now - lastUiTick > 80) {
      lastUiTick = now;
      onStateTick({
        cycleStageIdx: viewState.cycleStageIdx,
        strokeMm: activeTel.strokeMm,
        maxStrokeMm: activeTel.maxStrokeMm,
        remainingMl: activeTel.remainingMl,
        screwTurns: activeTel.screwTurns,
        axialPlayMm: viewState.slopTest ? 1.20 : 0.08,
        slopTest: viewState.slopTest,
        motorAxialN: 0,
      });
    }

    rafId = requestAnimationFrame(tick);
  }

  computeAutoFit();
  camAnim.target.copy(camAnim.desiredTarget);
  camAnim.halfW = camAnim.desiredHalfW;

  return {
    state: viewState,
    start() {
      if (running) return;
      running = true;
      t0 = performance.now();
      lastNow = t0;
      computeAutoFit();
      rafId = requestAnimationFrame(tick);
    },
    stop() {
      running = false;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = null;
    },
    destroy() {
      this.stop();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      renderer.dispose();
    },
    setCameraPreset(preset, chIdx = null) {
      viewState.cameraPreset = preset;
      if (chIdx != null) viewState.activeChannelIdx = chIdx;
      viewState.zoom = 1.0;
      computeAutoFit();
    },
    resetOrbit() {
      viewState.yaw = Math.PI * 0.22;
      viewState.pitch = Math.PI * 0.165;
      viewState.zoom = 1.0;
      computeAutoFit();
    },
    jumpToCycleStage(idx) {
      viewState.cycleStageIdx = Math.max(0, Math.min(V1_PLUNGER_CYCLE_STAGES.length - 1, idx));
      viewState.cycleProgress = 0;
    },
    refit() {
      computeAutoFit();
    },
    zoomBy(factor) {
      viewState.zoom = Math.max(0.65, Math.min(3.2, viewState.zoom * factor));
    },
    sync(opts = {}) {
      Object.assign(viewState, opts);
      computeAutoFit();
    },
  };
}
