/**
 * Option 3 — 1-Syringe Captive-Screw Carousel (M1 Proof Rig)
 * Detailed CAD-grade Three.js Orthographic Isometric 3D Model & Concept Animation.
 *
 * Kept strictly separate from ./mixerIsometric.js (the v1 linear 6-channel gantry)
 * so both architectures can be compared side-by-side in Paint Mixer (Beta).
 *
 * Key real-world mechanical geometry solved in 1 unit = 1 mm coordinates:
 *  - Wire-free 174 mm OD PETG drum fits cleanly inside a 180x180 mm Bambu A1 mini bed
 *  - 96 mm ball-bearing Lazy-Susan slewing ring (R=48 mm) sits inside syringe barrels (R=61 mm inner)
 *  - GT2 belt (y=41..47 mm) drives the central spindle 9 mm BELOW the y=56 mm conical tips
 *  - Dual F8-16M thrust bearings trap 100% of 172 N extrusion load inside Slot 1's twin 8 mm rods
 *  - Triple petal-detent V-notches + stationary alignment V-fork block belt twist on engagement
 *  - Spring-loaded telescoping Bendix 3-jaw beveled dog clutch absorbs tip-on-tip landings
 *  - Manta M8P V2.0 bay populates ONLY 3 TMC2209 drivers (5 spare slots) with ZERO wires on drum
 */

import * as THREE from '../assets/vendor/three.module.min.js';

export const OPT3_ANIM_STAGES = [
  {
    id: 'home_drum',
    num: 1,
    duration: 2.3,
    label: 'Spin & Home Drum (STOP2)',
    camera: 'bearing',
    focusParts: ['drum', 'bearing', 'belt_drive', 'motor2', 'stop2'],
    summary: 'MOTOR 2 turns the 6:1 GT2 belt beneath the nozzle plane, spinning the wire-free drum from 120° until Slot 1’s homing fin triggers STOP2 at front 6 o’clock.',
    mechanical: 'Upper clutch teeth stay lifted +8 mm clear above the y=344 mm crests (STOP3 lit). The GT2 belt sits at y=41..47 mm — 9 mm below the conical tips so nothing snags during 360° spin.',
  },
  {
    id: 'drop_clutch',
    num: 2,
    duration: 2.0,
    label: 'Drop Clutch & V-Fork Lock (−17 mm)',
    camera: 'clutch',
    focusParts: ['motor3', 'vfork', 'bendix_spring', 'clutch_head'],
    summary: 'MOTOR 3 drives the short drop-slide −17 mm downward (8 mm air gap + 9 mm full jaw interlock). The stationary V-fork enters the upper ring notch 2 mm before the beveled clutch jaws meet.',
    mechanical: 'If Tip-on-Tip Spring Test is ON, the teeth arrest crest-on-crest at 8 mm and compress the helical Bendix spring 9 mm safely instead of stalling MOTOR 3!',
  },
  {
    id: 'prime_engage',
    num: 3,
    duration: 1.9,
    label: 'Spring Snap & Prime (+0.8 mm)',
    camera: 'clutch',
    focusParts: ['motor1', 'bendix_spring', 'clutch_head', 'leadscrew'],
    summary: 'With both 3-jaw halves interlocked 9 mm deep, MOTOR 1 drives the lower teal hub and TR8×2 screw together (+0.8 mm prime). With Tip-on-Tip ON, the upper jaw first turns 60° so the spring snaps it down into the valleys.',
    mechanical: 'Toggle "Put Cap On CH1" to see forgotten-cap protection: TMC2209 StallGuard halts MOTOR 1 instantly and relieves pressure before anything breaks.',
  },
  {
    id: 'extrude',
    num: 4,
    duration: 2.8,
    label: 'Extrude Into Single Pile',
    camera: 'dropzone',
    focusParts: ['syringe', 'carriage', 'rods', 'thrust', 'nozzle', 'tray'],
    summary: 'MOTOR 1 spins the self-locking TR8×2 screw. The permanently clamped brass nut pushes the plunger down, laying glossy paint directly into ONE coin-sized pile at 6 o’clock.',
    mechanical: 'All 172 N of axial push flows strictly through Slot 1’s twin 8 mm chrome rods and dual F8-16M thrust bearings — 0 N presses down on the Lazy-Susan turntable.',
  },
  {
    id: 'dwell',
    num: 5,
    duration: 1.3,
    label: 'Viscous Dwell (450 ms)',
    camera: 'dropzone',
    focusParts: ['syringe', 'nozzle', 'tray'],
    summary: 'MOTOR 1 holds position for 450 ms while thick shear-thinning oil paste equalizes through the 14G tapered polyethylene nozzle.',
    mechanical: 'Keeps small doses repeatable within ±0.01 g on stiff pigments like Titanium White (PW6).',
  },
  {
    id: 'retract',
    num: 6,
    duration: 1.6,
    label: 'Anti-Ooze Retract (−0.8 mm)',
    camera: 'dropzone',
    focusParts: ['leadscrew', 'carriage', 'cradle', 'nozzle'],
    summary: 'MOTOR 1 reverses sharply to pull the plunger back −0.8 mm. Because the brass nut never unhooks from the plunger, slop stays < 0.15 mm for clean cut-off.',
    mechanical: 'Single-start TR8×2 (Lead 2 mm) is mechanically self-locking so pressurized oil paste cannot push the plunger back upward.',
  },
  {
    id: 'lift_clutch',
    num: 7,
    duration: 1.8,
    label: 'Lift Clutch (+17 mm) — Self-Locked',
    camera: 'clutch',
    focusParts: ['motor3', 'clutch_head', 'thrust'],
    summary: 'MOTOR 3 raises the overhead socket back +17 mm (8 mm above y=344 mm crests) until STOP3 triggers. Completely disconnected, the TR8×2 screw keeps the lower teal clutch and plunger frozen.',
    mechanical: 'Notice the flat top plane: even when CH1 is 25% full and ghost Slots 2–6 are 40–90% full, ALL 6 top drive heads stay flush at y=344 mm forever.',
  },
  {
    id: 'free_spin',
    num: 8,
    duration: 3.4,
    label: 'Wire-Free 360° Free Spin',
    camera: 'whole',
    focusParts: ['drum', 'belt_drive', 'board'],
    summary: 'MOTOR 2 spins the entire drum a full 360° freely past the lifted socket with zero cables, zero slip rings, and zero risk of colliding with high plungers.',
    mechanical: 'Triple V-notches (−3.5°, 0°, +3.5°) also let adjacent colours lay in tiny touching petals around the same pile without dragging a nozzle through tall wet paint.',
  },
];

export const OPT3_LIMITATIONS = [
  {
    id: 'tip_on_tip',
    title: '1. Clutch Teeth Landing Tip-on-Tip',
    severity: 'warn',
    camera: 'clutch',
    highlight: ['bendix_spring', 'clutch_head', 'motor1'],
    animHint: 'tipOnTip',
    problem: 'If two 3-tooth PETG dog-clutch crowns stop point-to-point during the 17 mm drop, a rigid shaft jams MOTOR 3 or grinds the printed tooth tips.',
    fix: '45° beveled curved-sector jaws ride on a telescoping Bendix helical coil spring (visible in 3D). If crests touch at 8 mm, the spring compresses 9 mm safely; turning MOTOR 1 up to 60° snaps the blue jaws 9 mm deep into full lock.',
  },
  {
    id: 'belt_twist',
    title: '2. GT2 Belt Twist Under Torque',
    severity: 'warn',
    camera: 'clutch',
    highlight: ['vfork', 'drum', 'belt_drive'],
    problem: 'Spinning stiff Titanium White creates reaction torque on the drum. A flexible 6 mm GT2 rubber belt alone can stretch slightly, letting the drum shift out of alignment.',
    fix: 'A stationary steel/PETG V-fork bolted to the drop carriage engages a V-notch on the upper drum ring 2 mm BEFORE the clutch teeth touch — grounding torque straight into the 2020 portal.',
  },
  {
    id: 'nozzle_sweep',
    title: '3. Nozzle Dragging Through Wet Paint',
    severity: 'warn',
    camera: 'dropzone',
    highlight: ['nozzle', 'tray', 'drum'],
    problem: 'At 5 mm palette clearance, depositing a tall 1 mL mound first would let the next rotating nozzle smear right through it.',
    fix: 'Software sorts mixes smallest-to-largest (trace tints < 1.8 mm tall go first, bulky base pigment last) and uses triple V-notches (−3.5°, 0°, +3.5°) to lay touching flat petals inside one coin-sized pile.',
  },
  {
    id: 'thrust_isolation',
    title: '4. 172 N Extrusion Force Off Turntable',
    severity: 'info',
    camera: 'dropzone',
    highlight: ['rods', 'thrust', 'cradle', 'bearing'],
    problem: 'In Option 2, pressing downward onto the spinning drum rim bends the turntable bearing under ~17.5 kg of load.',
    fix: 'Here, twin 8 mm chrome rods + dual F8-16M thrust bearings keep 100% of the push/pull loop closed inside Slot 1 itself — 0 N presses down on the 96 mm Lazy-Susan bearing or belt.',
  },
  {
    id: 'a1_mini_bed',
    title: '5. Bambu A1 mini 180×180 mm Fit & Clearances',
    severity: 'info',
    camera: 'bearing',
    highlight: ['drum', 'bearing', 'belt_drive'],
    animHint: 'plate',
    problem: '6 syringes in a tight circle risk colliding with the central bearing, the GT2 belt, or exceeding the A1 mini’s 180 mm print bed.',
    fix: 'Exact CAD envelope: 174 mm OD drum (3 mm margin on the amber 180×180 mm build-plate outline), 96 mm bearing inside the 61 mm barrel wall (13 mm radial gap), and GT2 belt at y=41..47 mm (9 mm below tips).',
  },
  {
    id: 'height_drift',
    title: '6. Flat Top Plane & Tip-Cap Clearance',
    severity: 'info',
    camera: 'whole',
    highlight: ['clutch_head', 'drum', 'nozzle', 'stop3'],
    animHint: 'ghosts',
    problem: 'Mixed 10 mL/20 mL syringes at 25–90% fill have wildly different plunger heights; forgotten crimson tip caps hang ~4 mm lower.',
    fix: 'Toggle "Ghost Slots 2–6" to see all 6 drive heads stay locked flush at y=344 mm forever. Stubby sealing caps sit at y=52 mm (1 mm above the 51 mm tray) and trip StallGuard immediately if left on.',
  },
];

export const OPT3_ASSEMBLY_STEPS = [
  {
    stepNum: 1,
    title: 'Bolt Base H-Frame & Overhead 2020 Portal',
    camera: 'whole',
    explode: 0.22,
    highlight: ['frame'],
    parts: [
      '2× 300 mm 2020 base rails + 2× 250 mm crossbars (floor level, y=0..20 mm)',
      '2× 430 mm rear vertical towers + 290 mm crossbar + 205 mm cantilever arm',
      'Cast 2020 L-brackets + M5 T-nuts (zero cutting or drilling)',
    ],
    tool: 'Metric Allen keys (3 mm / 4 mm)',
    tip: 'Keep the two rear towers at z=−115 mm so the entire 174 mm spinning drum clears them by > 80 mm.',
  },
  {
    stepNum: 2,
    title: 'Central Pedestal, 96 mm Bearing & GT2 Belt',
    camera: 'bearing',
    explode: 0.45,
    highlight: ['bearing', 'belt_drive', 'motor2', 'stop2'],
    parts: [
      'PETG central pedestal riser (with front-left belt window cutout)',
      '96 mm aluminum Lazy-Susan ball-bearing slewing ring (R=48 mm)',
      '120T printed GT2 pulley + 20T pulley + 6 mm GT2 loop + MOTOR 2 + STOP2',
    ],
    tool: 'Allen keys + captive M3/M4 hex nuts',
    tip: 'Confirm the GT2 belt runs at y=41..47 mm — cleanly underneath the y=56 mm conical nozzle sweep plane.',
  },
  {
    stepNum: 3,
    title: 'Print Wire-Free 174 mm Drum Rings (A1 mini)',
    camera: 'whole',
    explode: 0.55,
    highlight: ['drum'],
    parts: [
      'Lower PETG drum collar ring (174 mm OD, 6 bores, homing fin)',
      'Upper PETG flat thrust ring (174 mm OD, triple V-notches per station)',
      '3× rigid PETG spacer pillars linking both rings',
    ],
    tool: 'Bambu A1 mini (fits inside 180×180 mm plate with 3 mm margin!)',
    tip: 'Print flat in PETG (5–6 walls, 35% Gyroid). Zero wires or electronics ever attach to the drum.',
  },
  {
    stepNum: 4,
    title: 'Build Slot 1 Captive-Screw Cassette (M1 Rig)',
    camera: 'dropzone',
    explode: 0.65,
    highlight: ['rods', 'cradle', 'leadscrew', 'carriage', 'thrust', 'syringe', 'nozzle'],
    parts: [
      '2× 8 mm × 195 mm chrome rods + TR8×2 single-start screw + brass nut',
      '2× LM8UU bearings + 2× F8-16M thrust bearings + 2× 8 mm lock collars',
      '20 mL Luer-Lock syringe + 14G green tapered conical tip',
    ],
    tool: '2 mm & 3 mm Allen keys + digital calipers',
    tip: 'Only Slot 1 is populated for M1 testing. Prove 50 Titanium White cycles before ordering Slots 2–6!',
  },
  {
    stepNum: 5,
    title: 'Teal Dog-Clutch Head & Overhead Bendix Tower',
    camera: 'clutch',
    explode: 0.72,
    highlight: ['clutch_head', 'bendix_spring', 'vfork', 'motor1', 'motor3', 'stop3'],
    parts: [
      'PETG teal 45° 3-tooth lower head + blue mating upper socket',
      'Helical stainless compression spring (Bendix) on hex spline shaft',
      'MOTOR 1 (Torque) + MOTOR 3 (Drop Slide) + V-fork + STOP3 endstop',
    ],
    tool: '3 mm Allen key',
    tip: 'Test pressing the blue upper socket upward against the Bendix spring by hand — it should travel 8 mm smoothly and snap back.',
  },
  {
    stepNum: 6,
    title: '3-Driver Manta M8P Bay, Palette Tray & Scale',
    camera: 'whole',
    explode: 0.0,
    highlight: ['board', 'antenna', 'psu', 'tray', 'scale', 'stop6'],
    parts: [
      'BTT Manta M8P V2.0 + CB1 + whip antenna (ONLY 3× TMC2209 installed!)',
      'Sealed 24 V 5 A UK laptop brick + female barrel-to-screw adapter',
      'Single-spot 5 mm waiting palette pedestal + 0.01 g pocket scale + STOP6',
    ],
    tool: 'Small flathead screwdriver for DCIN (+/−)',
    tip: '5 stepper sockets stay completely empty! All 3 motor cables stay 100% stationary on the frame.',
  },
];

export const OPT3_PART_CATALOG = {
  frame: {
    name: '2020 H-Frame Base & Rear Overhead Portal',
    spec: 'Pre-cut 2020 T-slot extrusions (2× 300 mm, 2× 250 mm, 2× 430 mm, 290 mm, 205 mm cantilever)',
    role: 'Base crossbars sit 36 mm below the spinning nozzle tips; rear towers stand 90 mm clear outside the 174 mm drum.',
    limitationId: 'a1_mini_bed',
  },
  drum: {
    name: 'Wire-Free 174 mm OD Circular PETG Drum',
    spec: 'Twin flat-printed 174 mm OD PETG rings + triple V-notches (−3.5°, 0°, +3.5°), fits 180×180 mm A1 mini bed',
    role: 'Holds Slot 1 (plus future Slots 2–6) with ZERO wires, ZERO slip rings, and continuous 360° free spin.',
    limitationId: 'a1_mini_bed',
  },
  bearing: {
    name: '96 mm Aluminum Lazy-Susan Slewing Ring',
    spec: '96 mm OD (R=48 mm) ball-bearing turntable centered at y=114..124 mm',
    role: 'Sits cleanly inside the 61 mm syringe inner barrel wall (13 mm radial gap) and takes 0 N extrusion thrust.',
    limitationId: 'thrust_isolation',
  },
  belt_drive: {
    name: 'Below-Nozzle 6:1 GT2 Belt Reduction',
    spec: '120T printed PETG pulley + 20T aluminum pulley + 6 mm GT2 closed belt (y=41..47 mm)',
    role: 'Runs 9 mm BELOW the y=56 mm conical tips for 360° collision-free carousel indexing.',
    limitationId: 'a1_mini_bed',
  },
  motor2: {
    name: 'MOTOR 2 — Carousel Indexer (NEMA 17)',
    spec: 'Low-profile NEMA 17 outside left-rear drum envelope (R=119 mm), stationary harness',
    role: 'Spins the wire-free drum smoothly via the 6:1 GT2 belt to align any slot under 6 o’clock.',
    limitationId: 'belt_twist',
  },
  stop2: {
    name: 'STOP2 Drum Homing Endstop (LED)',
    spec: 'Red PCB microswitch mounted stationary at (0, 110, +49 mm)',
    role: 'Triggered by Slot 1’s underside homing fin to register 0.0° (front 6 o’clock).',
    limitationId: 'a1_mini_bed',
  },
  motor1: {
    name: 'MOTOR 1 — Overhead “Torque Drill” (NEMA 17)',
    spec: '42-40 stepper (>= 0.42 Nm) coaxial with front 6 o’clock (0, y, +72 mm)',
    role: 'Only ONE extrusion motor drives all 6 future syringes by clicking onto their fixed-height heads.',
    limitationId: 'tip_on_tip',
  },
  motor3: {
    name: 'MOTOR 3 — Short-Stroke Drop Slide (NEMA 17)',
    spec: '17 mm vertical TR8×2 slide (8 mm air gap + 9 mm jaw interlock) + twin 8 mm rods + STOP3',
    role: 'Drops the overhead drill & V-fork 17 mm to lock flank-to-flank, then lifts back +8 mm clear to spin.',
    limitationId: 'tip_on_tip',
  },
  stop3: {
    name: 'STOP3 Upper Clutch-Clearance Switch',
    spec: 'Red PCB microswitch lighting green/red when socket is safely lifted +8 mm above crests',
    role: 'Hardware interlock confirming the upper socket is clear before MOTOR 2 rotates the drum.',
    limitationId: 'height_drift',
  },
  bendix_spring: {
    name: 'Telescoping Bendix Compression Spring',
    spec: 'Stainless helical coil spring on hex spline upper shaft (~9 mm travel)',
    role: 'Absorbs tip-on-tip dog-clutch landings without stalling MOTOR 3; snaps jaws 9 mm deep on first turn.',
    limitationId: 'tip_on_tip',
  },
  clutch_head: {
    name: '3-Jaw Curved-Sector Dog Clutch (“Blender Teeth”)',
    spec: 'PETG teal lower head (fixed at y=344 mm crest) + blue mating upper socket (9 mm interlock)',
    role: 'Self-centers under gentle torque (~1 kg per jaw — above screw’s 4× mechanical advantage!). Both hubs carry chrome set-screw index markers.',
    limitationId: 'tip_on_tip',
  },
  vfork: {
    name: 'Stationary Anti-Twist Alignment V-Fork',
    spec: 'PETG/steel tapered fork descending from drop carriage into drum rim V-notch',
    role: 'Engages 2 mm BEFORE clutch teeth touch, grounding reaction torque straight into the 2020 portal.',
    limitationId: 'belt_twist',
  },
  rods: {
    name: 'Twin 8 mm × 195 mm Hardened Chrome Rods',
    spec: 'Slot 1 captive tension loop linking lower drum ring to upper flat thrust ring',
    role: 'Carries 100% of the 172 N extrusion/retraction load so 0 N hits the Lazy-Susan bearing.',
    limitationId: 'thrust_isolation',
  },
  thrust: {
    name: 'Dual F8-16M Axial Thrust Bearings + Collars',
    spec: 'Sandwiching the y=304..320 mm upper drum ring with zero vertical play',
    role: 'Keeps the TR8×2 screw spinning in place forever so every clutch head stays at y=344 mm.',
    limitationId: 'thrust_isolation',
  },
  leadscrew: {
    name: 'TR8×2 Single-Start Leadscrew + Brass Nut',
    spec: 'Pitch 2 mm, Lead 2 mm (self-locking), permanent captive plunger mount',
    role: 'Holds oil-paint barrel pressure frozen when unpowered and lifted clear — zero back-driving.',
    limitationId: 'thrust_isolation',
  },
  carriage: {
    name: 'PETG Block 2 — Captive Plunger Carriage',
    spec: '2× LM8UU linear sleeves + brass flange nut + thumb-flange keeper',
    role: 'Stays permanently clamped to the plunger from full to empty for < 0.15 mm anti-ooze slop.',
    limitationId: 'height_drift',
  },
  cradle: {
    name: 'PETG Lower Barrel-Flange Cradle (Slot 1)',
    spec: 'Quick-release front keeper locking the syringe barrel into the lower drum ring',
    role: 'Resists upward pull during active −0.8 mm anti-ooze retraction.',
    limitationId: 'thrust_isolation',
  },
  syringe: {
    name: '20 mL Polypropylene Luer-Lock Syringe (CH1)',
    spec: 'Graduated barrel, twin-rib rubber stopper, cruciform plunger (10 mL on future Slots 2–6)',
    role: 'Live paint column drops smoothly as the single overhead drill extrudes into the central pile.',
    limitationId: 'height_drift',
  },
  nozzle: {
    name: '14G (1.6 mm) Tapered Conical Nozzle + Cap',
    spec: 'Low-shear smooth-flow polyethylene tip ending at y=56 mm (5 mm above tray)',
    role: 'Conical taper cuts extrusion force 5–10×; stubby sealing cap clears tray by 1 mm & trips StallGuard.',
    limitationId: 'nozzle_sweep',
  },
  tray: {
    name: 'Single-Spot 5 mm Waiting Palette Pedestal',
    spec: 'Neutral mid-grey (#777777) glass/paper plate at y=51 mm beneath 6 o’clock ONLY',
    role: 'Every rotating syringe lands in ONE coin-sized layered pile instead of 6 spread across 31 cm.',
    limitationId: 'nozzle_sweep',
  },
  scale: {
    name: '0.01 g Digital Pocket Calibration Scale',
    spec: '200 g × 0.01 g stainless pan jewellery scale (mirrors virtual weigh shots)',
    role: 'Verifies repeatable ±0.01 g shots on Slot 1 before printing Slots 2–6.',
    limitationId: null,
  },
  stop6: {
    name: 'Physical STOP6 Illuminated Arm Button',
    spec: '16 mm momentary push button on front-right base rail',
    role: 'Safety interlock before remote dispensing.',
    limitationId: null,
  },
  board: {
    name: 'BTT Manta M8P V2.0 + CB1 (3 Drivers Used!)',
    spec: 'ONLY 3× blue TMC2209 heatsinks populated (M1, M2, M3) — 5 spare slots left empty!',
    role: 'Runs Klipper + Moonraker + outbound shed_agent.py; ZERO moving cables to the drum.',
    limitationId: null,
  },
  antenna: {
    name: 'External 2.4 GHz Wi-Fi Whip Antenna',
    spec: 'SMA black articulated whip on CB1 U.FL pigtail',
    role: 'Links garden shed back to artstudio.cloud.',
    limitationId: null,
  },
  psu: {
    name: 'Sealed 24 V 5 A UK Laptop Power Brick',
    spec: 'Enclosed brick + female 5.5×2.1 mm barrel-to-screw adapter (zero mains wiring)',
    role: 'Safe cold-extruder power for all 3 motors (~18 W peak).',
    limitationId: null,
  },
};

// --- Procedural Canvas Textures ---

function makeSyringeLabelTexture(label, maxMl) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  ctx.strokeStyle = 'rgba(20, 24, 30, 0.85)';
  ctx.fillStyle = 'rgba(20, 24, 30, 0.9)';
  ctx.font = 'bold 18px ui-monospace, Menlo, monospace';
  for (let i = 1; i < 10; i++) {
    const y = 232 - (i / 10) * 204;
    const major = i % 2 === 0;
    ctx.lineWidth = major ? 3 : 1.6;
    ctx.beginPath();
    ctx.moveTo(92, y);
    ctx.lineTo(major ? 148 : 126, y);
    ctx.stroke();
    if (major) ctx.fillText(`${Math.round((i / 10) * maxMl)}`, 154, y + 6);
  }
  ctx.font = 'bold 20px -apple-system, sans-serif';
  ctx.fillText(label, 96, 24);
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
  ctx.fillText(subText || '0.01g TARE', 16, 108);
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
  ctx.font = 'bold 19px ui-monospace, Menlo, monospace';
  ctx.fillText('MANTA M8P V2.0 — OPT 3', 22, 300);
  ctx.font = 'bold 14px ui-monospace, Menlo, monospace';
  ctx.fillText('3x TMC2209 (M1..M3) + 5 SPARE', 22, 36);
  ctx.fillText('CB1 Wi-Fi', 350, 296);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeMotorLabelTexture(text) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#aeb8c4';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#1b1e24';
  ctx.fillRect(10, 38, 108, 52);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 38, 108, 52);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 30px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 64, 65);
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
  ctx.fillStyle = 'rgba(251, 191, 36, 0.95)';
  ctx.font = 'bold 26px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('BAMBU A1 MINI  180 × 180 mm  (3 mm MARGIN)', 256, 42);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// --- Parametric CAD Geometry Builders ---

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

function buildHelixGeometry(radius, length, turns, tubeRadius = 0.72) {
  const pts = [];
  const totalPts = Math.max(80, Math.round(turns * 14));
  for (let i = 0; i <= totalPts; i++) {
    const f = i / totalPts;
    const ang = f * turns * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(ang) * radius, f * length, Math.sin(ang) * radius));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), totalPts, tubeRadius, 6, false);
}

function buildAnnularRingGeometry(outerR, innerR, height, withDetents = false, withSlotHoles = true) {
  const s = new THREE.Shape();
  const segs = 144;
  for (let i = 0; i <= segs; i++) {
    const theta = (i / segs) * Math.PI * 2;
    let r = outerR;
    if (withDetents) {
      // Triple petal-detent V-notches (-3.5°, 0°, +3.5°) around each 60° station!
      for (let st = 0; st < 6; st++) {
        const baseDeg = st * 60 + 90; // station 0 at front +Z (90°)
        for (const off of [-3.5, 0, 3.5]) {
          let diff = ((theta * 180) / Math.PI - (baseDeg + off)) % 360;
          if (diff > 180) diff -= 360;
          if (diff < -180) diff += 360;
          const ad = Math.abs(diff);
          if (ad < 1.35) {
            r = Math.min(r, outerR - (1.35 - ad) * 3.8);
          }
        }
      }
    }
    const px = Math.cos(theta) * r;
    const py = Math.sin(theta) * r;
    if (i === 0) s.moveTo(px, py);
    else s.lineTo(px, py);
  }
  const inner = new THREE.Path();
  inner.absarc(0, 0, innerR, 0, Math.PI * 2, true);
  s.holes.push(inner);

  if (withSlotHoles) {
    // 5 empty circular bores at future Slots 2..6 (Slot 1 sits at +Z -> shape +Y=72)
    for (let st = 1; st < 6; st++) {
      const ang = (st * 60 + 90) * (Math.PI / 180);
      const hole = new THREE.Path();
      hole.absarc(Math.cos(ang) * 72, Math.sin(ang) * 72, 9.5, 0, Math.PI * 2, true);
      s.holes.push(hole);
    }
  }

  const geo = new THREE.ExtrudeGeometry(s, { depth: height, bevelEnabled: true, bevelThickness: 0.6, bevelSize: 0.6, bevelSegments: 1 });
  // Rotate so shape +Y maps to world +Z and depth extrudes upward along +Y
  geo.rotateX(Math.PI / 2);
  geo.translate(0, height, 0);
  return geo;
}

/**
 * Chunky interlocking 3-jaw curved-sector dog clutch puck (jaws point +Y when flipped=false, -Y when flipped=true).
 * Includes a bright chrome set-screw index marker on the hub side so rotation reads unmistakably.
 */
function buildDogClutchGroup({ matBase, matTeeth, radius = 15.2, hubHeight = 6, toothHeight = 10, flipped = false }) {
  const g = new THREE.Group();
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, hubHeight, 32), matBase);
  hub.position.y = hubHeight / 2;
  hub.castShadow = true;
  g.add(hub);

  // Chrome index grub-screw marker on the side of the hub (+X)
  const indexPin = new THREE.Mesh(
    new THREE.CylinderGeometry(2.0, 2.0, 4.4, 14),
    new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.92, roughness: 0.14 })
  );
  indexPin.rotation.z = Math.PI / 2;
  indexPin.position.set(radius - 0.6, hubHeight / 2, 0);
  g.add(indexPin);

  // 3 wide curved-sector jaws (46° span inside 120° pitch -> leaves 74° valley for clean interlock)
  const rIn = 6.8;
  const rOut = radius - 0.2;
  const halfSpan = (23 * Math.PI) / 180;
  const jawShape = new THREE.Shape();
  jawShape.absarc(0, 0, rOut, -halfSpan, halfSpan, false);
  jawShape.absarc(0, 0, rIn, halfSpan, -halfSpan, true);
  jawShape.closePath();

  const bevelT = 0.7;
  const coreDepth = Math.max(2.0, toothHeight - bevelT * 2);
  const jawGeo = new THREE.ExtrudeGeometry(jawShape, {
    depth: coreDepth,
    curveSegments: 16,
    bevelEnabled: true,
    bevelThickness: bevelT,
    bevelSize: 0.65,
    bevelSegments: 2,
  });
  // Map shape XY -> world XZ and extrude cleanly along +Y from [0 .. toothHeight]
  jawGeo.rotateX(-Math.PI / 2);
  jawGeo.translate(0, bevelT, 0);

  for (let i = 0; i < 3; i++) {
    const tWrap = new THREE.Group();
    tWrap.rotation.y = (i / 3) * Math.PI * 2;
    const jaw = new THREE.Mesh(jawGeo, matTeeth);
    // Lower teeth sit flush on hub top (y = hubHeight..hubHeight+toothHeight);
    // upper flipped teeth hang flush from hub bottom (y = -toothHeight..0).
    jaw.position.y = flipped ? -toothHeight : hubHeight;
    jaw.castShadow = true;
    tWrap.add(jaw);
    g.add(tWrap);
  }
  return g;
}

function buildBeltLoopGeometry(p1x, p1z, r1, p2x, p2z, r2, height, yCenter) {
  // Smooth closed tangent loop around 2 pulleys in XZ plane
  const dx = p2x - p1x;
  const dz = p2z - p1z;
  const d = Math.hypot(dx, dz);
  const baseAng = Math.atan2(dz, dx);
  const cosAlpha = Math.max(-0.99, Math.min(0.99, (r2 - r1) / d));
  const alpha = Math.acos(cosAlpha);

  const pts = [];
  // Wrap around pulley 2 (central 120T)
  const start2 = baseAng + alpha - Math.PI;
  const end2 = baseAng - alpha + Math.PI;
  for (let i = 0; i <= 24; i++) {
    const a = baseAng - alpha + (i / 24) * (2 * alpha);
    pts.push(new THREE.Vector3(p2x + Math.cos(a) * r2, yCenter, p2z + Math.sin(a) * r2));
  }
  // Wrap around pulley 1 (MOTOR 2 20T)
  const span1 = 2 * Math.PI - 2 * alpha;
  for (let i = 0; i <= 18; i++) {
    const a = baseAng + alpha + (i / 18) * span1;
    pts.push(new THREE.Vector3(p1x + Math.cos(a) * r1, yCenter, p1z + Math.sin(a) * r1));
  }
  void start2; void end2;
  const curve = new THREE.CatmullRomCurve3(pts, true);
  // Flat vertical belt profile: extrude/scale ribbon
  const geo = new THREE.TubeGeometry(curve, 72, height * 0.5, 6, true);
  return geo;
}

function tagPart(obj, partId, extra = {}) {
  obj.traverse((child) => {
    child.userData.partId = partId;
    Object.assign(child.userData, extra);
  });
  return obj;
}

function easeInOut(f) {
  return f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2;
}

export function createOption3CarouselRenderer({
  container,
  getLiveState,
  onSelect,
  onStateTick,
}) {
  const width = container.clientWidth || 760;
  const height = container.clientHeight || 500;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x181b21);

  const camera = new THREE.OrthographicCamera(-320, 320, 220, -220, -2000, 3000);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.22;
  renderer.domElement.className = 'mx-iso-webgl';
  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  const overlayEl = document.createElement('div');
  overlayEl.className = 'mx-iso-overlay';
  container.appendChild(overlayEl);

  // Studio 3-point lighting rig
  scene.add(new THREE.HemisphereLight(0xf3f6ff, 0x262930, 1.15));
  const keyLight = new THREE.DirectionalLight(0xfff8ee, 1.7);
  keyLight.position.set(240, 580, 380);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.left = -420;
  keyLight.shadow.camera.right = 420;
  keyLight.shadow.camera.top = 500;
  keyLight.shadow.camera.bottom = -380;
  keyLight.shadow.near = 50;
  keyLight.shadow.camera.far = 1400;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.78);
  rimLight.position.set(-340, 340, -280);
  scene.add(rimLight);

  const fillLight = new THREE.DirectionalLight(0xffffff, 0.45);
  fillLight.position.set(0, 180, 420);
  scene.add(fillLight);

  // Workbench surface + mm grid
  const benchMesh = new THREE.Mesh(
    new THREE.BoxGeometry(920, 14, 540),
    new THREE.MeshStandardMaterial({ color: 0x21242b, roughness: 0.88, metalness: 0.05 })
  );
  benchMesh.position.set(40, -7, 15);
  benchMesh.receiveShadow = true;
  scene.add(benchMesh);

  const grid = new THREE.GridHelper(840, 28, 0x383d49, 0x292d36);
  grid.position.set(40, 0.2, 15);
  scene.add(grid);

  // Shared PBR Materials
  const mats = {
    alu: new THREE.MeshStandardMaterial({ color: 0xc2cbd6, metalness: 0.78, roughness: 0.28 }),
    castAlu: new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.65, roughness: 0.42 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xe6edf5, metalness: 0.94, roughness: 0.10 }),
    steelDark: new THREE.MeshStandardMaterial({ color: 0x252830, metalness: 0.62, roughness: 0.38 }),
    petg: new THREE.MeshStandardMaterial({ color: 0x353d4a, metalness: 0.06, roughness: 0.52 }),
    petgTeal: new THREE.MeshStandardMaterial({ color: 0x0f766e, metalness: 0.08, roughness: 0.42 }),
    petgTealBright: new THREE.MeshStandardMaterial({ color: 0x2dd4bf, metalness: 0.08, roughness: 0.34 }),
    petgBlue: new THREE.MeshStandardMaterial({ color: 0x0284c7, metalness: 0.08, roughness: 0.38 }),
    petgBlueBright: new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.08, roughness: 0.32 }),
    petgLight: new THREE.MeshStandardMaterial({ color: 0x4b5563, metalness: 0.08, roughness: 0.48 }),
    brass: new THREE.MeshStandardMaterial({ color: 0xe5b44c, metalness: 0.86, roughness: 0.22 }),
    springSteel: new THREE.MeshStandardMaterial({ color: 0xfde047, metalness: 0.85, roughness: 0.20 }),
    beltAmber: new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.04, roughness: 0.72 }),
    pcbRed: new THREE.MeshStandardMaterial({ color: 0xb91c1c, metalness: 0.15, roughness: 0.40 }),
    pcbMain: new THREE.MeshStandardMaterial({ map: makePcbTexture(), metalness: 0.18, roughness: 0.48 }),
    heatsinkBlue: new THREE.MeshStandardMaterial({ color: 0x2563eb, metalness: 0.76, roughness: 0.28 }),
    heatsinkBlack: new THREE.MeshStandardMaterial({ color: 0x1b1e24, metalness: 0.68, roughness: 0.34 }),
    rubberBlack: new THREE.MeshStandardMaterial({ color: 0x18191c, metalness: 0.02, roughness: 0.82 }),
    plasticWhite: new THREE.MeshStandardMaterial({ color: 0xe8eaed, metalness: 0.02, roughness: 0.36 }),
    tipGreen: new THREE.MeshStandardMaterial({ color: 0x16a34a, metalness: 0.04, roughness: 0.32 }),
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

  // Exact shared constants (1 unit = 1 mm)
  const R_PITCH = 72;        // radial distance of syringe center from drum axis
  const CLUTCH_CREST_Y = 344; // flat constant top plane of ALL 6 dog-clutch heads!
  const TIP_Y = 56;          // bottom of conical 14G tips
  const TRAY_TOP_Y = 51;     // waiting palette top surface (5.0 mm below tip)

  // =========================================================================
  // 1. BASE 2020 H-FRAME & REAR OVERHEAD PORTAL
  // =========================================================================
  const frameGroup = new THREE.Group();
  machineRoot.add(frameGroup);
  registerPart('frame', frameGroup);

  const baseRailGeo = build2020Geometry(300);
  const crossGeo = build2020Geometry(250);
  const towerGeo = build2020Geometry(430);
  const topCrossGeo = build2020Geometry(290);
  const cantGeo = build2020Geometry(142);

  [-135, 135].forEach((x) => {
    // Base side rails along Z (y=10, top=20)
    const rail = new THREE.Mesh(baseRailGeo, mats.alu);
    rail.position.set(x, 10, -15);
    rail.castShadow = true;
    rail.receiveShadow = true;
    frameGroup.add(rail);

    [-166, 136].forEach((z) => {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(20.4, 20.4, 2.5), mats.rubberBlack);
      cap.position.set(x, 10, z);
      frameGroup.add(cap);
    });

    // Rear vertical 430 mm towers (R=177 mm — 90 mm clear outside drum!)
    const tower = new THREE.Mesh(towerGeo, mats.alu);
    tower.rotation.x = Math.PI / 2;
    tower.position.set(x, 235, -115);
    tower.castShadow = true;
    frameGroup.add(tower);

    const tCap = new THREE.Mesh(new THREE.BoxGeometry(20.4, 2.5, 20.4), mats.rubberBlack);
    tCap.position.set(x, 451, -115);
    frameGroup.add(tCap);

    // Base cast L-brackets
    [-1, 1].forEach((dir) => {
      const br = new THREE.Mesh(new THREE.BoxGeometry(18, 22, 22), mats.castAlu);
      br.position.set(x, 31, -115 + dir * 21);
      frameGroup.add(br);
    });
  });

  // Two floor-level transverse crossbars (top y=20 mm -> 36 mm below y=56 nozzle tips!)
  [-24, 24].forEach((z) => {
    const bar = new THREE.Mesh(crossGeo, mats.alu);
    bar.rotation.y = Math.PI / 2;
    bar.position.set(0, 10, z);
    bar.receiveShadow = true;
    frameGroup.add(bar);
  });

  // Upper rear horizontal crossbar + forward cantilever arm over 6 o'clock (0, y, +72)
  const topBar = new THREE.Mesh(topCrossGeo, mats.alu);
  topBar.rotation.y = Math.PI / 2;
  topBar.position.set(0, 430, -115);
  topBar.castShadow = true;
  frameGroup.add(topBar);

  const cantArm = new THREE.Mesh(cantGeo, mats.alu);
  cantArm.position.set(0, 422, -44); // spans z=-115..+27, bolts cleanly into rear of topMount
  cantArm.castShadow = true;
  frameGroup.add(cantArm);

  // Gusset L-brackets bracing cantilever arm
  [-1, 1].forEach((sx) => {
    const gus = new THREE.Mesh(new THREE.BoxGeometry(18, 22, 22), mats.castAlu);
    gus.position.set(sx * 116, 412, -115);
    frameGroup.add(gus);
  });
  const rearGus = new THREE.Mesh(new THREE.BoxGeometry(20, 22, 22), mats.castAlu);
  rearGus.position.set(0, 410, -96);
  frameGroup.add(rearGus);

  tagPart(frameGroup, 'frame');

  // =========================================================================
  // 2. CENTRAL PEDESTAL, 96 mm LAZY-SUSAN BEARING & BELOW-NOZZLE GT2 BELT
  // =========================================================================
  const bearingGroup = new THREE.Group();
  machineRoot.add(bearingGroup);
  registerPart('bearing', bearingGroup);

  // Base flange bolted to y=20 crossbars
  const pedBase = new THREE.Mesh(new THREE.BoxGeometry(78, 14, 72), mats.petg);
  pedBase.position.set(0, 27, 0);
  pedBase.receiveShadow = true;
  bearingGroup.add(pedBase);

  // Open-window fixed pedestal pillars (leaving left-rear gap completely clear for GT2 belt at y=41..47!)
  [35, -35, 145].forEach((deg) => {
    const rad = (deg * Math.PI) / 180;
    const pil = new THREE.Mesh(new THREE.BoxGeometry(11, 80, 11), mats.petgLight);
    pil.position.set(Math.cos(rad) * 32, 74, Math.sin(rad) * 32);
    bearingGroup.add(pil);
  });
  // Stationary bearing cradle plate directly below bearing
  const pedTop = new THREE.Mesh(new THREE.CylinderGeometry(47, 45, 8, 36), mats.petg);
  pedTop.position.set(0, 110, 0);
  bearingGroup.add(pedTop);

  // 96 mm OD (R=48 mm) Aluminum Lazy-Susan Ball-Bearing Slewing Ring (y=114..124)
  const raceBot = new THREE.Mesh(new THREE.CylinderGeometry(48, 48, 3.2, 48), mats.alu);
  raceBot.position.y = 115.6;
  const raceTop = new THREE.Mesh(new THREE.CylinderGeometry(48, 48, 3.2, 48), mats.alu);
  raceTop.position.y = 122.4;
  bearingGroup.add(raceBot, raceTop);
  for (let b = 0; b < 14; b++) {
    const a = (b / 14) * Math.PI * 2;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(2.6, 12, 12), mats.chrome);
    ball.position.set(Math.cos(a) * 41, 119, Math.sin(a) * 41);
    bearingGroup.add(ball);
  }
  tagPart(bearingGroup, 'bearing');
  anchors.set('bearing', raceTop);

  // Stationary STOP2 drum homing endstop (front-inner face, z=+49 -> inside R=61 syringe barrels!)
  const stop2Group = new THREE.Group();
  stop2Group.position.set(0, 108, 49);
  const s2Pcb = new THREE.Mesh(new THREE.BoxGeometry(14, 12, 2.5), mats.pcbRed);
  const s2Body = new THREE.Mesh(new THREE.BoxGeometry(9, 6, 5), mats.rubberBlack);
  s2Body.position.set(0, -1, 3);
  const stop2LedMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 0.25 });
  const s2Led = new THREE.Mesh(new THREE.SphereGeometry(1.8, 10, 10), stop2LedMat);
  s2Led.position.set(4, 3, 2.5);
  stop2Group.add(s2Pcb, s2Body, s2Led);
  tagPart(stop2Group, 'stop2');
  registerPart('stop2', stop2Group);
  machineRoot.add(stop2Group);
  anchors.set('stop2', stop2Group);

  // Below-nozzle 6:1 GT2 Belt Drive (y=41..47 mm -> 9 mm BELOW y=56 nozzle tips!)
  const beltGroup = new THREE.Group();
  machineRoot.add(beltGroup);
  registerPart('belt_drive', beltGroup);

  const m2X = -102;
  const m2Z = -72;
  // Rotating 120T pulley on central drum spindle + 20T pulley on MOTOR 2
  const bigPulley = new THREE.Mesh(new THREE.CylinderGeometry(36, 36, 9, 48), mats.petgTeal);
  bigPulley.position.set(0, 44, 0);
  const bigFlangeT = new THREE.Mesh(new THREE.CylinderGeometry(38.5, 38.5, 1.5, 48), mats.alu);
  bigFlangeT.position.set(0, 49, 0);
  const bigFlangeB = new THREE.Mesh(new THREE.CylinderGeometry(38.5, 38.5, 1.5, 48), mats.alu);
  bigFlangeB.position.set(0, 39, 0);
  const centerSpindle = new THREE.Mesh(new THREE.CylinderGeometry(16, 16, 92, 24), mats.chrome);
  centerSpindle.position.set(0, 80, 0);
  beltGroup.add(bigPulley, bigFlangeT, bigFlangeB, centerSpindle);

  const smallPulley = new THREE.Mesh(new THREE.CylinderGeometry(8.5, 8.5, 10, 24), mats.alu);
  smallPulley.position.set(m2X, 44, m2Z);
  beltGroup.add(smallPulley);

  const gt2BeltMesh = new THREE.Mesh(buildBeltLoopGeometry(m2X, m2Z, 9.2, 0, 0, 36.8, 5.8, 44), mats.beltAmber);
  gt2BeltMesh.castShadow = true;
  beltGroup.add(gt2BeltMesh);
  tagPart(beltGroup, 'belt_drive');
  anchors.set('belt_drive', gt2BeltMesh);

  // MOTOR 2 (Carousel Indexer) bolted outside drum at (-102, 0..38, -72 -> R=125 mm, clear of drum!)
  const motor2Group = new THREE.Group();
  motor2Group.position.set(m2X, 0, m2Z);
  const m2Body = new THREE.Mesh(buildChamferedSquareGeometry(42, 4.5, 34), mats.steelDark);
  m2Body.position.y = 2;
  m2Body.castShadow = true;
  const m2Cap = new THREE.Mesh(buildChamferedSquareGeometry(42.2, 4.5, 5), mats.alu);
  m2Cap.position.y = 33;
  const m2Shaft = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.5, 16, 16), mats.chrome);
  m2Shaft.position.y = 44;
  const m2Lbl = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 24),
    new THREE.MeshBasicMaterial({ map: makeMotorLabelTexture('M2') })
  );
  m2Lbl.rotation.x = -Math.PI / 2;
  m2Lbl.position.set(0, 39, 0);
  m2Lbl.userData._skipHighlight = true;
  motor2Group.add(m2Body, m2Cap, m2Shaft, m2Lbl);
  tagPart(motor2Group, 'motor2');
  registerPart('motor2', motor2Group);
  machineRoot.add(motor2Group);
  anchors.set('motor2', motor2Group);

  // =========================================================================
  // 3. BAMBU A1 MINI 180x180 mm BUILD PLATE OUTLINE (TOGGLEABLE)
  // =========================================================================
  const a1MiniPlateGroup = new THREE.Group();
  a1MiniPlateGroup.position.set(0, 125, 0);
  const plateMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.14, side: THREE.DoubleSide });
  const platePlane = new THREE.Mesh(new THREE.PlaneGeometry(180, 180), plateMat);
  platePlane.rotation.x = -Math.PI / 2;
  a1MiniPlateGroup.add(platePlane);
  // Crisp amber 180x180 border frame
  const bMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  [[-90, 0, 2, 182], [90, 0, 2, 182], [0, -90, 182, 2], [0, 90, 182, 2]].forEach(([bx, bz, bw, bd]) => {
    const edge = new THREE.Mesh(new THREE.BoxGeometry(bw, 1.5, bd), bMat);
    edge.position.set(bx, 0.5, bz);
    a1MiniPlateGroup.add(edge);
  });
  const plateLabel = new THREE.Mesh(
    new THREE.PlaneGeometry(176, 22),
    new THREE.MeshBasicMaterial({ map: makePlateLabelTexture(), transparent: true, side: THREE.DoubleSide })
  );
  plateLabel.rotation.x = -Math.PI / 2;
  plateLabel.position.set(0, 1.8, 102);
  a1MiniPlateGroup.add(plateLabel);
  a1MiniPlateGroup.userData._ignoreBounds = true;
  a1MiniPlateGroup.visible = false;
  machineRoot.add(a1MiniPlateGroup);

  // =========================================================================
  // 4. WIRE-FREE 174 mm OD ROTATING DRUM GROUP (ZERO CABLES ATTACHED!)
  // =========================================================================
  const drumRotGroup = new THREE.Group();
  drumRotGroup.position.set(0, 0, 0);
  machineRoot.add(drumRotGroup);

  const drumFrameGroup = new THREE.Group();
  drumRotGroup.add(drumFrameGroup);

  // Lower PETG drum collar ring (y=126..140, 174 mm OD, bore R=34)
  const lowerRing = new THREE.Mesh(buildAnnularRingGeometry(87, 34, 14, false, true), mats.petgTeal);
  lowerRing.position.y = 126;
  lowerRing.castShadow = true;
  lowerRing.receiveShadow = true;
  drumFrameGroup.add(lowerRing);

  // Underside homing fin that clicks STOP2 at 0 deg (front +Z)
  const homingFin = new THREE.Mesh(new THREE.BoxGeometry(6, 16, 10), mats.petgTealBright);
  homingFin.position.set(0, 118, 41);
  drumFrameGroup.add(homingFin);

  // Upper PETG flat thrust ring (y=304..320, 174 mm OD, triple V-notches around rim!)
  const upperRing = new THREE.Mesh(buildAnnularRingGeometry(87, 46, 16, true, true), mats.petgTeal);
  upperRing.position.y = 304;
  upperRing.castShadow = true;
  upperRing.receiveShadow = true;
  drumFrameGroup.add(upperRing);

  // 3 central PETG spacer pillars connecting lower & upper rings cleanly (clear of all 6 syringes)
  [60, 180, 300].forEach((deg) => {
    const rad = ((deg + 90) * Math.PI) / 180;
    const p = new THREE.Mesh(new THREE.CylinderGeometry(5.5, 5.5, 168, 16), mats.petg);
    p.position.set(Math.cos(rad) * 49, 222, Math.sin(rad) * 49);
    drumFrameGroup.add(p);
  });

  // Subtle S2..S6 station rim badges on the flat top ring
  [1, 2, 3, 4, 5].forEach((st) => {
    const ang = ((st * 60 + 90) * Math.PI) / 180;
    const badge = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 14),
      new THREE.MeshBasicMaterial({ map: makeMotorLabelTexture(`S${st + 1}`) })
    );
    badge.rotation.x = -Math.PI / 2;
    badge.position.set(Math.cos(ang) * 56, 320.8, Math.sin(ang) * 56);
    badge.userData._skipHighlight = true;
    drumFrameGroup.add(badge);
  });

  tagPart(drumFrameGroup, 'drum');
  registerPart('drum', drumFrameGroup);
  anchors.set('drum', upperRing);

  // --- Slot 1 (Front 6 o'clock at rotation.y = 0): Complete 1-Syringe Captive-Screw Cassette ---
  const slot1Group = new THREE.Group();
  slot1Group.position.set(0, 0, R_PITCH);
  drumRotGroup.add(slot1Group);

  // Twin 8 mm x 195 mm hardened chrome steel rods (carry 100% of 172 N extrusion loop!)
  const rodsGroup = new THREE.Group();
  [-19, 19].forEach((rx) => {
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 195, 20), mats.chrome);
    rod.position.set(rx, 223.5, 0);
    rod.castShadow = true;
    rodsGroup.add(rod);
  });
  tagPart(rodsGroup, 'rods');
  registerPart('rods', rodsGroup);
  slot1Group.add(rodsGroup);

  // Quick-release PETG barrel-flange cradle (Block 3) seated right in lower drum ring
  const cradleGroup = new THREE.Group();
  cradleGroup.position.set(0, 126, 0);
  const cBody = new THREE.Mesh(new THREE.BoxGeometry(52, 16, 30), mats.petg);
  cBody.position.y = 7;
  const cKeeper = new THREE.Mesh(new THREE.BoxGeometry(28, 6, 6), mats.petgLight);
  cKeeper.position.set(0, 14, 13);
  cradleGroup.add(cBody, cKeeper);
  tagPart(cradleGroup, 'cradle');
  registerPart('cradle', cradleGroup);
  slot1Group.add(cradleGroup);

  // Dual F8-16M Axial Thrust Bearing Sandwich + 8 mm collars around y=304..320 upper drum ring!
  const thrustGroup = new THREE.Group();
  const buildThrustPack = (yPos, collarOff) => {
    const tg = new THREE.Group();
    tg.position.y = yPos;
    const r1 = new THREE.Mesh(new THREE.CylinderGeometry(8.2, 8.2, 1.4, 24), mats.chrome);
    r1.position.y = -1.6;
    const r2 = new THREE.Mesh(new THREE.CylinderGeometry(8.2, 8.2, 1.4, 24), mats.chrome);
    r2.position.y = 1.6;
    const cage = new THREE.Mesh(new THREE.CylinderGeometry(7.8, 7.8, 1.8, 24), mats.brass);
    tg.add(r1, r2, cage);
    for (let b = 0; b < 8; b++) {
      const a = (b / 8) * Math.PI * 2;
      const ball = new THREE.Mesh(new THREE.SphereGeometry(1.25, 10, 10), mats.chrome);
      ball.position.set(Math.cos(a) * 6.2, 0, Math.sin(a) * 6.2);
      tg.add(ball);
    }
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(7.6, 7.6, 5.2, 20), mats.steelDark);
    collar.position.y = collarOff;
    tg.add(collar);
    return tg;
  };
  const thrustLower = buildThrustPack(301.5, -5.0);
  const thrustUpper = buildThrustPack(322.5, 4.8);
  thrustGroup.add(thrustLower, thrustUpper);
  tagPart(thrustGroup, 'thrust');
  registerPart('thrust', thrustGroup);
  slot1Group.add(thrustGroup);

  // Spinning helical single-start TR8x2 leadscrew (stays locked in place; only rotates!)
  const screwGroup = new THREE.Group();
  screwGroup.position.set(0, 146, 0);
  const screwCore = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 186, 16), mats.chrome);
  screwCore.position.y = 93;
  const screwHelix = new THREE.Mesh(buildHelixGeometry(4.0, 178, 28, 0.72), mats.alu);
  screwGroup.add(screwCore, screwHelix);
  tagPart(screwGroup, 'leadscrew');
  registerPart('leadscrew', screwGroup);
  slot1Group.add(screwGroup);

  // Teal 45° beveled 3-tooth lower dog-clutch head (fixed crest at EXACT y=344 mm!)
  const lowerClutch = buildDogClutchGroup({
    matBase: mats.petgTeal,
    matTeeth: mats.petgTealBright,
    radius: 15,
    hubHeight: 6,
    toothHeight: 10,
    flipped: false,
  });
  lowerClutch.position.set(0, 328, 0); // teeth span 334..344 mm
  tagPart(lowerClutch, 'clutch_head');
  registerPart('clutch_head', lowerClutch);
  slot1Group.add(lowerClutch);
  anchors.set('clutch_head', lowerClutch);

  // Moving Block 2 Captive Plunger Carriage (2x LM8UU + permanently clamped brass TR8x2 nut!)
  const carriageGroup = new THREE.Group();
  carriageGroup.position.set(0, 224, 0);
  const carBody = new THREE.Mesh(new THREE.BoxGeometry(50, 16, 28), mats.petgLight);
  carBody.castShadow = true;
  const brassFlange = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 3.6, 24), mats.brass);
  brassFlange.position.y = 9.5;
  const brassCollar = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 10, 20), mats.brass);
  brassCollar.position.y = 13;
  const latch = new THREE.Mesh(new THREE.BoxGeometry(24, 8, 10), mats.petg);
  latch.position.set(0, -1, 11);
  carriageGroup.add(carBody, brassFlange, brassCollar, latch);
  [-19, 19].forEach((lx) => {
    const lm = new THREE.Mesh(new THREE.CylinderGeometry(7.5, 7.5, 22, 20), mats.alu);
    lm.position.set(lx, 0, 0);
    carriageGroup.add(lm);
  });
  tagPart(carriageGroup, 'carriage');
  registerPart('carriage', carriageGroup);
  slot1Group.add(carriageGroup);

  // Translucent 20 mL Luer-Lock Syringe (CH1, barrel y=98..184)
  const syringeGroup = new THREE.Group();
  const barrelR = 10.6;
  const barrelMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(barrelR, barrelR, 86, 28),
    new THREE.MeshPhysicalMaterial({ color: 0xf4f7fb, roughness: 0.16, transparent: true, opacity: 0.34, depthWrite: false })
  );
  barrelMesh.position.y = 141;
  const barrelFlange = new THREE.Mesh(new THREE.BoxGeometry(barrelR * 3.0, 3.2, barrelR * 1.9), mats.plasticWhite);
  barrelFlange.position.y = 183;
  const scaleWrap = new THREE.Mesh(
    new THREE.CylinderGeometry(barrelR + 0.15, barrelR + 0.15, 74, 28, 1, true),
    new THREE.MeshBasicMaterial({ map: makeSyringeLabelTexture('CH1', 20), transparent: true, opacity: 0.9, depthWrite: false })
  );
  scaleWrap.position.y = 142;
  scaleWrap.rotation.y = -Math.PI * 0.22;
  const paintMat = new THREE.MeshStandardMaterial({ color: 0xf0ece3, roughness: 0.15, metalness: 0.03 });
  const paintCol = new THREE.Mesh(new THREE.CylinderGeometry(barrelR - 0.9, barrelR - 0.9, 1, 24), paintMat);
  paintCol.userData._skipHighlight = true;

  // Twin-rib rubber piston stopper + cruciform plunger rising cleanly above barrel top (y=184) to brass nut carriage
  const stopperGroup = new THREE.Group();
  const rib1 = new THREE.Mesh(new THREE.CylinderGeometry(barrelR - 0.5, barrelR - 0.5, 3, 24), mats.rubberBlack);
  const rib2 = new THREE.Mesh(new THREE.CylinderGeometry(barrelR - 0.5, barrelR - 0.5, 3, 24), mats.rubberBlack);
  rib2.position.y = 4.6;
  const stemA = new THREE.Mesh(new THREE.BoxGeometry(barrelR * 1.0, 78, 2.2), mats.plasticWhite);
  stemA.position.y = 43;
  const stemB = new THREE.Mesh(new THREE.BoxGeometry(2.2, 78, barrelR * 1.0), mats.plasticWhite);
  stemB.position.y = 43;
  const thumbPad = new THREE.Mesh(new THREE.CylinderGeometry(barrelR * 1.05, barrelR * 1.05, 3, 24), mats.plasticWhite);
  thumbPad.position.y = 82;
  stopperGroup.add(rib1, rib2, stemA, stemB, thumbPad);
  syringeGroup.add(barrelMesh, barrelFlange, scaleWrap, paintCol, stopperGroup);
  tagPart(syringeGroup, 'syringe');
  registerPart('syringe', syringeGroup);
  slot1Group.add(syringeGroup);

  // Conical 14G green tapered nozzle ending at EXACT y=56 mm (5 mm above tray!)
  const nozzleGroup = new THREE.Group();
  const luerHub = new THREE.Mesh(new THREE.CylinderGeometry(4.8, 4.4, 9, 18), mats.plasticWhite);
  luerHub.position.y = 93.5;
  const tipCollar = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.0, 6, 18), mats.tipGreen);
  tipCollar.position.y = 86;
  const tipCone = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 1.1, 27, 20), mats.tipGreen);
  tipCone.position.y = 69.5; // 83 -> 56 mm!
  nozzleGroup.add(luerHub, tipCollar, tipCone);

  // Stubby crimson twist-on sealing cap (clears tray y=51 by 1 mm!)
  const capGroup = new THREE.Group();
  const capBody = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 3.8, 12, 16), mats.capRed);
  capBody.position.y = 58; // bottom y=52 mm!
  capGroup.add(capBody);
  capGroup.visible = false;
  nozzleGroup.add(capGroup);

  // Live extruded paste ribbon connecting tip (56) to single tray pile (51)
  const ribbonMat = new THREE.MeshStandardMaterial({ color: 0xf0ece3, roughness: 0.14, metalness: 0.02 });
  const ribbonMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.8, 6.5, 14), ribbonMat);
  ribbonMesh.position.y = 53.5;
  ribbonMesh.visible = false;
  ribbonMesh.userData._skipHighlight = true;
  nozzleGroup.add(ribbonMesh);

  tagPart(nozzleGroup, 'nozzle');
  registerPart('nozzle', nozzleGroup);
  slot1Group.add(nozzleGroup);
  anchors.set('nozzle', tipCone);

  // --- Toggleable Ghost Slots 2..6 (prove ALL 6 screw heads stay flush at y=344 mm!) ---
  const ghostSlotsGroup = new THREE.Group();
  const ghostSpecs = [
    { st: 1, hex: 0x2563eb, fill: 0.90 }, // Ultramarine Blue (high nut)
    { st: 2, hex: 0xca8a04, fill: 0.65 }, // Yellow Ochre
    { st: 3, hex: 0xb91c1c, fill: 0.50 }, // Cadmium Red
    { st: 4, hex: 0x5c3a21, fill: 0.78 }, // Burnt Umber
    { st: 5, hex: 0x1f2937, fill: 0.40 }, // Ivory Black (low nut)
  ];
  ghostSpecs.forEach(({ st, hex, fill }) => {
    const ang = ((st * 60 + 90) * Math.PI) / 180;
    const gg = new THREE.Group();
    gg.position.set(Math.cos(ang) * R_PITCH, 0, Math.sin(ang) * R_PITCH);
    const gShellMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.24, depthWrite: false });
    const gPaintMat = new THREE.MeshStandardMaterial({ color: hex, transparent: true, opacity: 0.68 });
    const gBarrel = new THREE.Mesh(new THREE.CylinderGeometry(8.5, 8.5, 82, 20), gShellMat);
    gBarrel.position.y = 140;
    const ph = 72 * fill;
    const gPaint = new THREE.Mesh(new THREE.CylinderGeometry(7.7, 7.7, ph, 18), gPaintMat);
    gPaint.position.y = 100 + ph / 2;
    const gTip = new THREE.Mesh(new THREE.CylinderGeometry(3.0, 1.0, 26, 14), new THREE.MeshStandardMaterial({ color: 0x22c55e, transparent: true, opacity: 0.55 }));
    gTip.position.y = 69;
    const gScrew = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 184, 12), new THREE.MeshStandardMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.55 }));
    gScrew.position.y = 238;
    const gNut = new THREE.Mesh(new THREE.CylinderGeometry(10.5, 10.5, 5, 18), new THREE.MeshStandardMaterial({ color: 0xe5b44c, transparent: true, opacity: 0.85 }));
    gNut.position.y = 182 + ph; // visibly DIFFERENT brass nut height per syringe!
    const gHead = buildDogClutchGroup({
      matBase: new THREE.MeshStandardMaterial({ color: 0x0f766e, transparent: true, opacity: 0.8 }),
      matTeeth: new THREE.MeshStandardMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.9 }),
      radius: 14,
      hubHeight: 6,
      toothHeight: 10,
      flipped: false,
    });
    gHead.position.y = 328; // EXACT SAME y=344 crest as Slot 1!
    gg.add(gBarrel, gPaint, gTip, gScrew, gNut, gHead);
    ghostSlotsGroup.add(gg);
  });
  ghostSlotsGroup.visible = false;
  drumRotGroup.add(ghostSlotsGroup);

  // =========================================================================
  // 5. STATIONARY OVERHEAD 6 O'CLOCK DROP-CLUTCH TOWER (MOTOR 1 + MOTOR 3 + BENDIX)
  // =========================================================================
  const towerRoot = new THREE.Group();
  towerRoot.position.set(0, 0, R_PITCH);
  machineRoot.add(towerRoot);

  // Fixed upper clamp bracket under cantilever 2020 arm
  const topMount = new THREE.Mesh(new THREE.BoxGeometry(66, 12, 76), mats.petg);
  topMount.position.set(0, 422, -14);
  towerRoot.add(topMount);

  // Twin vertical 8 mm drop-slide guide rods (behind MOTOR 1 at z=-28 relative to slot)
  [-22, 22].forEach((gx) => {
    const gr = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 3.8, 76, 16), mats.chrome);
    gr.position.set(gx, 384, -28);
    towerRoot.add(gr);
  });

  // MOTOR 3 (Drop Slide NEMA 17) fixed on rear side of cantilever arm
  const motor3Group = new THREE.Group();
  motor3Group.position.set(0, 428, -28);
  const m3Body = new THREE.Mesh(buildChamferedSquareGeometry(38, 4, 28), mats.steelDark);
  m3Body.castShadow = true;
  const m3Lbl = new THREE.Mesh(
    new THREE.PlaneGeometry(22, 22),
    new THREE.MeshBasicMaterial({ map: makeMotorLabelTexture('M3') })
  );
  m3Lbl.rotation.x = -Math.PI / 2;
  m3Lbl.position.set(0, 29, 0);
  m3Lbl.userData._skipHighlight = true;
  const m3Screw = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, 62, 14), mats.chrome);
  m3Screw.position.set(0, -34, 0);
  motor3Group.add(m3Body, m3Lbl, m3Screw);
  tagPart(motor3Group, 'motor3');
  registerPart('motor3', motor3Group);
  towerRoot.add(motor3Group);
  anchors.set('motor3', motor3Group);

  // STOP3 Upper Clutch-Clearance PCB Endstop
  const stop3Group = new THREE.Group();
  stop3Group.position.set(-30, 412, -24);
  const s3Pcb = new THREE.Mesh(new THREE.BoxGeometry(14, 10, 2.5), mats.pcbRed);
  const stop3LedMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 1.3 });
  const s3Led = new THREE.Mesh(new THREE.SphereGeometry(1.8, 10, 10), stop3LedMat);
  s3Led.position.set(-4, 2, 2.5);
  stop3Group.add(s3Pcb, s3Led);
  tagPart(stop3Group, 'stop3');
  registerPart('stop3', stop3Group);
  towerRoot.add(stop3Group);

  // Moving Drop Carriage (y=0 when lifted +10 mm clear; moves to y=-10 mm when engaged!)
  const dropCarriageGroup = new THREE.Group();
  towerRoot.add(dropCarriageGroup);

  const dropPlate = new THREE.Mesh(new THREE.BoxGeometry(62, 8, 72), mats.petgLight);
  dropPlate.position.set(0, 404, -14);
  dropPlate.castShadow = true;
  dropCarriageGroup.add(dropPlate);

  // MOTOR 1 ("Torque Drill" NEMA 17) positioned so the Bendix spring stays cleanly visible even at full 9 mm compression!
  const motor1Group = new THREE.Group();
  motor1Group.position.set(0, 403, 0);
  const m1Body = new THREE.Mesh(buildChamferedSquareGeometry(42, 4.5, 26), mats.steelDark);
  m1Body.position.y = -15;
  m1Body.castShadow = true;
  const m1Bot = new THREE.Mesh(buildChamferedSquareGeometry(42.2, 4.5, 4.5), mats.alu);
  m1Bot.position.y = -18.5;
  const m1Lbl = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 24),
    new THREE.MeshBasicMaterial({ map: makeMotorLabelTexture('M1') })
  );
  m1Lbl.rotation.x = -Math.PI / 2;
  m1Lbl.position.set(0, 12.2, 0);
  m1Lbl.userData._skipHighlight = true;
  const m1Shaft = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 30, 16), mats.chrome);
  m1Shaft.position.y = -29;
  motor1Group.add(m1Body, m1Bot, m1Lbl, m1Shaft);
  tagPart(motor1Group, 'motor1');
  registerPart('motor1', motor1Group);
  dropCarriageGroup.add(motor1Group);
  anchors.set('motor1', motor1Group);

  // Stationary Alignment V-Fork (enters rim V-notch at drop=6 mm -> 2 mm BEFORE teeth kiss at drop=8 mm!)
  const vforkGroup = new THREE.Group();
  const vfArm = new THREE.Mesh(new THREE.BoxGeometry(10, 62, 7), mats.petgBlue);
  vfArm.position.set(0, 373, 22);
  const vfTip = new THREE.Mesh(new THREE.ConeGeometry(5.5, 16, 4), mats.petgBlueBright);
  vfTip.rotation.x = Math.PI;
  vfTip.rotation.y = Math.PI / 4;
  vfTip.position.set(0, 334, 16.5); // bottom at y=326 -> enters y=320 notch at drop=6 mm, seats y=309 at drop=17 mm
  vforkGroup.add(vfArm, vfTip);
  tagPart(vforkGroup, 'vfork');
  registerPart('vfork', vforkGroup);
  dropCarriageGroup.add(vforkGroup);
  anchors.set('vfork', vfTip);

  // Telescoping Bendix Spring-Loaded Upper Socket (spans y=368..384.5 at rest; compresses to y=377..384.5 at 9 mm)
  const bendixSpringGroup = new THREE.Group();
  const springCoilGeo = buildHelixGeometry(7.8, 16.5, 5, 1.45);
  const bendixSpringMesh = new THREE.Mesh(springCoilGeo, mats.springSteel);
  bendixSpringMesh.position.set(0, 368, 0);
  bendixSpringGroup.add(bendixSpringMesh);
  tagPart(bendixSpringGroup, 'bendix_spring');
  registerPart('bendix_spring', bendixSpringGroup);
  dropCarriageGroup.add(bendixSpringGroup);
  anchors.set('bendix_spring', bendixSpringMesh);

  const upperSocketGroup = new THREE.Group();
  const upperClutchMesh = buildDogClutchGroup({
    matBase: mats.petgBlue,
    matTeeth: mats.petgBlueBright,
    radius: 15.2,
    hubHeight: 6,
    toothHeight: 10,
    flipped: true,
  });
  // At rest (drop=0, springComp=0): hub bottom y=362, jaws descend 352..362 (+8 mm clear above 344!).
  // At full drop (drop=17): hub bottom y=345, jaws descend 335..345 (9 mm deep inside 334..344 teal valleys!).
  upperClutchMesh.position.y = 362;
  upperSocketGroup.add(upperClutchMesh);
  tagPart(upperSocketGroup, 'clutch_head');
  dropCarriageGroup.add(upperSocketGroup);

  // =========================================================================
  // 6. SINGLE-SPOT 5 mm WAITING PALETTE, SCALE, STOP6 & 3-DRIVER MANTA M8P
  // =========================================================================
  const trayGroup = new THREE.Group();
  trayGroup.position.set(0, 0, R_PITCH);
  machineRoot.add(trayGroup);
  const trayBase = new THREE.Mesh(new THREE.BoxGeometry(82, 47.5, 72), mats.petg);
  trayBase.position.y = 23.75;
  trayBase.castShadow = true;
  trayBase.receiveShadow = true;
  const palettePlate = new THREE.Mesh(new THREE.BoxGeometry(74, 3.5, 64), mats.paletteMidGrey);
  palettePlate.position.y = 49.25; // top face EXACTLY y=51.0 mm (5 mm below y=56 tip!)
  palettePlate.receiveShadow = true;
  const trayHandle = new THREE.Mesh(new THREE.BoxGeometry(44, 8, 9), mats.petgLight);
  trayHandle.position.set(0, 22, 40);
  trayGroup.add(trayBase, palettePlate, trayHandle);

  // ONE single combined multi-colour layered oil-paint pile (touching petal dabs at 6 o'clock!)
  const pileGroup = new THREE.Group();
  pileGroup.position.set(0, TRAY_TOP_Y, 0);
  const pileColors = [
    { hex: 0x2563eb, x: -4.5, z: -2.0, s: 0.72 },
    { hex: 0xca8a04, x: 4.5, z: -1.8, s: 0.68 },
    { hex: 0xb91c1c, x: 0.0, z: 3.8, s: 0.62 },
    { hex: 0xf0ece3, x: 0.0, z: 0.0, s: 1.05 }, // Titanium White base
  ];
  const pileMeshes = pileColors.map((pc) => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(8.5, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.55),
      new THREE.MeshStandardMaterial({ color: pc.hex, roughness: 0.14, metalness: 0.03 })
    );
    m.scale.set(pc.s, pc.s * 0.45, pc.s);
    m.position.set(pc.x, 0, pc.z);
    m.userData._skipHighlight = true;
    pileGroup.add(m);
    return m;
  });
  trayGroup.add(pileGroup);
  tagPart(trayGroup, 'tray');
  registerPart('tray', trayGroup);
  anchors.set('tray', palettePlate);

  // 0.01 g Digital Pocket Scale (Front-Left)
  const scaleGroup = new THREE.Group();
  scaleGroup.position.set(-215, 0, 62);
  machineRoot.add(scaleGroup);
  const scBody = new THREE.Mesh(new THREE.BoxGeometry(68, 16, 100), mats.steelDark);
  scBody.position.y = 8;
  const scPan = new THREE.Mesh(new THREE.BoxGeometry(58, 3, 58), mats.alu);
  scPan.position.set(0, 17.5, -13);
  const scaleLcdMat = new THREE.MeshBasicMaterial({ map: makeScaleLcdTexture('0.00 g', '0.01g TARE') });
  const scLcd = new THREE.Mesh(new THREE.PlaneGeometry(50, 22), scaleLcdMat);
  scLcd.rotation.x = -Math.PI / 2;
  scLcd.position.set(0, 16.3, 32);
  scaleGroup.add(scBody, scPan, scLcd);
  tagPart(scaleGroup, 'scale');
  registerPart('scale', scaleGroup);
  anchors.set('scale', scPan);

  // STOP6 Arm Push Button (front of right 2020 base rail)
  const stop6Group = new THREE.Group();
  stop6Group.position.set(135, 20, 114);
  machineRoot.add(stop6Group);
  const pod = new THREE.Mesh(new THREE.BoxGeometry(26, 14, 26), mats.petg);
  pod.position.y = 7;
  const bezel = new THREE.Mesh(new THREE.CylinderGeometry(10, 11, 4, 24), mats.chrome);
  bezel.position.y = 16;
  const stop6LedMat = new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10b981, emissiveIntensity: 1.0, roughness: 0.25 });
  const stop6Cap = new THREE.Mesh(new THREE.CylinderGeometry(8.2, 8.2, 5, 24), stop6LedMat);
  stop6Cap.position.y = 18.5;
  stop6Group.add(pod, bezel, stop6Cap);
  tagPart(stop6Group, 'stop6');
  registerPart('stop6', stop6Group);

  // Right-Side Electronics Bay: Manta M8P + ONLY 3 TMC2209s + 5 empty spare sockets!
  const electronicsRoot = new THREE.Group();
  electronicsRoot.position.set(245, 0, -25);
  machineRoot.add(electronicsRoot);
  const boardGroup = new THREE.Group();
  boardGroup.position.set(0, 44, 0);
  boardGroup.rotation.x = 0.34;
  electronicsRoot.add(boardGroup);
  const stand = new THREE.Mesh(new THREE.BoxGeometry(152, 12, 96), mats.petg);
  stand.position.y = -8;
  const pcb = new THREE.Mesh(new THREE.BoxGeometry(146, 2.5, 90), mats.pcbMain);
  boardGroup.add(stand, pcb);

  const driverHeatsinks = [];
  for (let d = 0; d < 8; d++) {
    const dx = -56 + d * 16;
    const sock = new THREE.Mesh(new THREE.BoxGeometry(12.5, 3, 20), mats.rubberBlack);
    sock.position.set(dx, 2.5, -24);
    boardGroup.add(sock);
    if (d < 3) {
      const hs = new THREE.Group();
      hs.position.set(dx, 7.2, -24);
      const hm = mats.heatsinkBlue.clone();
      hs.add(new THREE.Mesh(new THREE.BoxGeometry(10, 3, 14), hm));
      for (let f = -4; f <= 4; f += 2.6) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(10, 6.8, 1.1), hm);
        fin.position.set(0, 4, f);
        hs.add(fin);
      }
      hs.traverse((o) => { o.userData._skipBoardHighlight = true; });
      boardGroup.add(hs);
      driverHeatsinks.push(hm);
    }
  }
  const cb1 = new THREE.Mesh(new THREE.BoxGeometry(54, 3, 38), mats.steelDark);
  cb1.position.set(32, 6, 15);
  const cb1Hs = new THREE.Mesh(new THREE.BoxGeometry(44, 10, 30), mats.heatsinkBlack);
  cb1Hs.position.set(32, 12, 15);
  const dcinTerm = new THREE.Mesh(new THREE.BoxGeometry(18, 10, 12), mats.termGreen);
  dcinTerm.position.set(-54, 6, 31);
  const bladeFuse = new THREE.Mesh(new THREE.BoxGeometry(14, 10, 4.5), mats.fuseYellow);
  bladeFuse.position.set(-34, 7, 31);
  boardGroup.add(cb1, cb1Hs, dcinTerm, bladeFuse);
  tagPart(boardGroup, 'board');
  registerPart('board', boardGroup);
  anchors.set('board', pcb);

  // External Wi-Fi Whip Antenna
  const antennaGroup = new THREE.Group();
  antennaGroup.position.set(66, 60, -2);
  electronicsRoot.add(antennaGroup);
  const whip = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 3.5, 86, 16), mats.rubberBlack);
  whip.position.y = 48;
  antennaGroup.add(new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 8, 6), mats.brass), whip);
  tagPart(antennaGroup, 'antenna');
  registerPart('antenna', antennaGroup);
  anchors.set('antenna', whip);

  // Sealed 24V 5A Power Brick
  const psuGroup = new THREE.Group();
  psuGroup.position.set(-4, 0, 104);
  electronicsRoot.add(psuGroup);
  const brick = new THREE.Mesh(new THREE.BoxGeometry(102, 24, 46), mats.rubberBlack);
  brick.position.y = 12;
  psuGroup.add(brick);
  tagPart(psuGroup, 'psu');
  registerPart('psu', psuGroup);

  // 3 Stationary Cables ONLY (M1, M2, M3 -> ZERO cables on spinning drum!)
  const cablePaths = [
    [new THREE.Vector3(189, 54, -49), new THREE.Vector3(145, 210, -120), new THREE.Vector3(135, 430, -120), new THREE.Vector3(0, 435, 36), new THREE.Vector3(0, 405, 72)],
    [new THREE.Vector3(205, 54, -49), new THREE.Vector3(110, 18, -142), new THREE.Vector3(-102, 18, -135), new THREE.Vector3(-102, 18, -94)],
    [new THREE.Vector3(221, 54, -49), new THREE.Vector3(152, 225, -122), new THREE.Vector3(135, 432, -120), new THREE.Vector3(0, 444, 44)],
  ];
  cablePaths.forEach((pts) => {
    const cMesh = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 28, 1.5, 6, false), mats.cableBlack);
    machineRoot.add(cMesh);
  });

  // =========================================================================
  // INTERACTIVE STATE, CAMERA AUTO-FIT & ANIMATION ENGINE
  // =========================================================================
  const viewState = {
    mode: 'animate',       // 'animate' | 'limitations' | 'assembly'
    cameraPreset: 'whole', // 'whole' | 'clutch' | 'bearing' | 'dropzone'
    playing: true,
    stageIdx: 0,
    stageProgress: 0,
    tipOnTipDemo: false,
    showGhosts: false,
    showA1Plate: false,
    capInstalled: false,
    manualDrumDeg: null,   // non-null when user drags Drum Angle slider
    manualClutchMm: null,  // non-null when user drags Clutch Drop slider
    limitationId: 'tip_on_tip',
    assemblyStepIdx: 0,
    explode: 0.0,
    selectedPart: null,
    yaw: Math.PI * 0.21,
    pitch: Math.PI * 0.165,
    zoom: 1.0,
    // Live telemetry mirrored back to UI
    liveDrumDeg: 0,
    liveClutchMm: 0,
    liveSpringMm: 0,
    livePilePct: 0.25,
    fillFrac: 0.65,
  };

  const camAnim = {
    target: new THREE.Vector3(25, 195, 10),
    desiredTarget: new THREE.Vector3(25, 195, 10),
    halfW: 360,
    desiredHalfW: 360,
    yaw: viewState.yaw,
    pitch: viewState.pitch,
    zoom: 1.0,
  };

  function getFocusBounds() {
    if (viewState.cameraPreset === 'clutch') {
      return new THREE.Box3(new THREE.Vector3(-72, 295, 12), new THREE.Vector3(72, 430, 124));
    }
    if (viewState.cameraPreset === 'bearing') {
      return new THREE.Box3(new THREE.Vector3(-148, 0, -120), new THREE.Vector3(110, 168, 105));
    }
    if (viewState.cameraPreset === 'dropzone') {
      return new THREE.Box3(new THREE.Vector3(-68, 22, 16), new THREE.Vector3(68, 290, 122));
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
    const pad = 1.12;
    camAnim.desiredTarget.copy(center);
    camAnim.desiredHalfW = Math.max((maxX - minX) * 0.5 * pad, (maxY - minY) * 0.5 * pad * aspect);
  }

  // Drag-to-orbit + pinch/wheel zoom + click/tap part inspector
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
    viewState.pitch = Math.max(0.08, Math.min(1.25, viewState.pitch + dy * 0.006));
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
      const hit = raycaster.intersectObjects(machineRoot.children, true).find((h) => h.object.userData?.partId);
      if (hit) {
        viewState.selectedPart = hit.object.userData.partId;
        if (onSelect) onSelect({ partId: viewState.selectedPart });
      }
    }
  };
  const onWheel = (e) => {
    e.preventDefault();
    viewState.zoom = Math.max(0.65, Math.min(3.0, viewState.zoom * (e.deltaY > 0 ? 0.92 : 1.09)));
  };

  renderer.domElement.style.cursor = 'grab';
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

  // Highlights & floating 3D callouts
  const highlightedMeshes = [];
  function clearHighlights() {
    while (highlightedMeshes.length) {
      const { mat, origEmissive, origIntensity } = highlightedMeshes.pop();
      mat.emissive.setHex(origEmissive);
      mat.emissiveIntensity = origIntensity;
    }
  }
  function applyHighlightToPart(partId, hexColor, intensity) {
    (partGroups.get(partId) || []).forEach((root) => {
      root.traverse((child) => {
        if (!child.isMesh || !child.material?.emissive || child.userData._skipHighlight) return;
        if (partId === 'board' && child.userData._skipBoardHighlight) return;
        if (!child.userData._ownMat) { child.material = child.material.clone(); child.userData._ownMat = true; }
        highlightedMeshes.push({ mat: child.material, origEmissive: child.material.emissive.getHex(), origIntensity: child.material.emissiveIntensity });
        child.material.emissive.setHex(hexColor);
        child.material.emissiveIntensity = intensity;
      });
    });
  }

  function renderCallouts() {
    // Intentionally cleared: floating pills over the 3D canvas obstructed the clutch & drop animation on mobile.
    overlayEl.innerHTML = '';
  }

  // Main 60fps render & kinematics loop
  let running = false, rafId = null, lastNow = performance.now(), tElapsed = 0, lastOverlay = 0, lastUiTick = 0;
  let lastCw = width, lastCh = height;
  let lastScaleKey = '';

  function tick(now) {
    if (!running) return;
    const dt = Math.min(0.08, (now - lastNow) / 1000);
    lastNow = now;
    tElapsed += dt;

    const live = getLiveState ? getLiveState() : {};
    const cfg = live.config || {};
    const ch1 = (live.channels || [])[0] || { remaining_pct: 65, cap_installed: false, pigment: { display_hex: '#f0ece3' } };

    // Integer container resize guard
    const cw = container.clientWidth || 760;
    const ch = container.clientHeight || 500;
    if (cw !== lastCw || ch !== lastCh) {
      lastCw = cw; lastCh = ch;
      renderer.setSize(cw, ch, false);
      computeAutoFit();
    }

    // Advance concept animation timeline when playing
    const stage = OPT3_ANIM_STAGES[viewState.stageIdx] || OPT3_ANIM_STAGES[0];
    if (viewState.mode === 'animate' && viewState.playing && viewState.manualDrumDeg === null && viewState.manualClutchMm === null) {
      viewState.stageProgress += dt / stage.duration;
      if (viewState.stageProgress >= 1.0) {
        viewState.stageProgress = 0;
        viewState.stageIdx = (viewState.stageIdx + 1) % OPT3_ANIM_STAGES.length;
      }
    }

    // Compute kinematics from current stage or manual scrub sliders
    const activeStage = OPT3_ANIM_STAGES[viewState.stageIdx] || OPT3_ANIM_STAGES[0];
    const p = easeInOut(Math.max(0, Math.min(1, viewState.stageProgress)));
    let drumDeg = 0;
    let clutchMm = 0;      // 0 = lifted +10 mm clear, 10 = fully dropped
    let springCompMm = 0;  // 0 = extended, up to 6 mm compressed on tip-on-tip landing
    let upperRotRad = 0;
    let screwRotRad = 0;
    let extruding = false;
    let showCapFault = false;
    let fillOffset = 0;

    if (viewState.mode === 'assembly') {
      drumDeg = 0;
      clutchMm = 0;
    } else if (viewState.manualDrumDeg !== null || viewState.manualClutchMm !== null) {
      drumDeg = viewState.manualDrumDeg ?? 0;
      clutchMm = viewState.manualClutchMm ?? 0;
      if (viewState.tipOnTipDemo && clutchMm > 8) {
        springCompMm = Math.min(9, clutchMm - 8);
      }
    } else if (viewState.mode === 'animate') {
      const tipOffset = viewState.tipOnTipDemo ? Math.PI / 3 : 0;
      switch (activeStage.id) {
        case 'home_drum':
          drumDeg = 120 * (1 - p);
          clutchMm = 0;
          screwRotRad = 0;
          upperRotRad = 0;
          fillOffset = 0;
          break;
        case 'drop_clutch':
          drumDeg = 0;
          clutchMm = 17 * p;
          if (viewState.tipOnTipDemo && clutchMm > 8) {
            springCompMm = Math.min(9, clutchMm - 8); // arrests at y=344 crest-on-crest instead of stalling M3!
          }
          screwRotRad = 0;
          upperRotRad = 0;
          fillOffset = 0;
          break;
        case 'prime_engage':
          drumDeg = 0;
          clutchMm = 17;
          if (viewState.capInstalled) {
            showCapFault = true;
            screwRotRad = 0;
            upperRotRad = 0;
            if (viewState.tipOnTipDemo) springCompMm = 9;
          } else if (viewState.tipOnTipDemo) {
            if (p < 0.42) {
              // Upper blue jaw rotates 60° from crest-on-crest (0°) to valley-aligned (+PI/3)
              upperRotRad = (p / 0.42) * (Math.PI / 3);
              springCompMm = p < 0.34 ? 9 : 9 * (1 - (p - 0.34) / 0.14);
              screwRotRad = 0;
            } else {
              const sp = (p - 0.42) / 0.58;
              springCompMm = 0;
              screwRotRad = sp * 1.6;
              upperRotRad = Math.PI / 3 + screwRotRad;
              fillOffset = -0.025 * sp;
            }
          } else {
            screwRotRad = p * 1.6;
            upperRotRad = screwRotRad;
            fillOffset = -0.025 * p;
          }
          break;
        case 'extrude':
          drumDeg = 0;
          clutchMm = 17;
          if (viewState.capInstalled) {
            showCapFault = true;
            screwRotRad = 0;
            upperRotRad = tipOffset;
          } else {
            extruding = true;
            screwRotRad = 1.6 + p * 8.4; // smooth 1.6 -> 10.0 rad (~1.34 turns)
            upperRotRad = tipOffset + screwRotRad;
            fillOffset = -0.025 - 0.155 * p;
            viewState.livePilePct = Math.min(1.0, 0.3 + 0.7 * p);
          }
          break;
        case 'dwell':
          drumDeg = 0;
          clutchMm = 17;
          screwRotRad = 10.0;
          upperRotRad = tipOffset + 10.0;
          fillOffset = -0.18;
          break;
        case 'retract':
          drumDeg = 0;
          clutchMm = 17;
          screwRotRad = 10.0 - p * 2.4; // reverses together 10.0 -> 7.6 rad
          upperRotRad = tipOffset + screwRotRad;
          fillOffset = -0.18 + 0.03 * p;
          break;
        case 'lift_clutch':
          drumDeg = 0;
          clutchMm = 17 * (1 - p);
          screwRotRad = 7.6; // self-locking screw freezes lower clutch & plunger!
          upperRotRad = tipOffset + 7.6;
          fillOffset = -0.15;
          break;
        case 'free_spin':
          drumDeg = 360 * p;
          clutchMm = 0;
          screwRotRad = 7.6;
          upperRotRad = tipOffset + 7.6;
          fillOffset = -0.15;
          break;
        default:
          break;
      }
    }

    // Apply transforms & exploded view offsets
    const ex = viewState.mode === 'assembly' ? viewState.explode : 0;
    drumRotGroup.rotation.y = (drumDeg * Math.PI) / 180;
    bigPulley.rotation.y = drumRotGroup.rotation.y;
    smallPulley.rotation.y = drumRotGroup.rotation.y * 6.0; // true 6:1 reduction!

    // Upper tower & drop carriage kinematics
    towerRoot.position.y = ex * 38;
    dropCarriageGroup.position.y = -clutchMm;
    // Upper socket alignment: +60° (PI/3) centers blue jaws cleanly over teal valleys;
    // when tipOnTipDemo is ON, 0° lands crest-on-crest and compresses the Bendix spring 9 mm!
    const restRot = viewState.tipOnTipDemo ? 0 : Math.PI / 3;
    upperSocketGroup.position.y = springCompMm;
    upperSocketGroup.rotation.y = restRot + upperRotRad;
    bendixSpringMesh.scale.y = Math.max(0.42, (16.5 - springCompMm) / 16.5);
    bendixSpringMesh.position.y = 368 + springCompMm;
    lowerClutch.position.y = 328 + ex * 26;
    thrustUpper.position.y = 322.5 + ex * 16;
    thrustLower.position.y = 301.5 - ex * 12;
    upperRing.position.y = 304 + ex * 10;
    nozzleGroup.position.y = -ex * 18;
    syringeGroup.position.z = ex * 16;
    cradleGroup.position.z = ex * 14;
    trayGroup.position.z = R_PITCH + ex * 36;

    // Syringe fill level & carriage tracking (stem length = 82 mm so pad stays above barrel top y=184!)
    const baseFill = Math.max(0.12, Math.min(0.92, ((ch1.remaining_pct ?? 65) / 100)));
    const curFill = Math.max(0.1, Math.min(0.94, baseFill + fillOffset));
    const paintH = 74 * curFill;
    paintMat.color.set(ch1.pigment?.display_hex || '#f0ece3');
    ribbonMat.color.set(ch1.pigment?.display_hex || '#f0ece3');
    paintCol.scale.y = paintH;
    paintCol.position.y = 100 + paintH / 2;
    stopperGroup.position.y = 100 + paintH;
    carriageGroup.position.y = 100 + paintH + 82;
    // Lower teal dog-clutch hub is rigidly keyed to the TR8x2 leadscrew -> always co-rotates!
    screwGroup.rotation.y = screwRotRad;
    lowerClutch.rotation.y = screwRotRad;

    // Toggles
    ghostSlotsGroup.visible = Boolean(viewState.showGhosts);
    a1MiniPlateGroup.visible = Boolean(viewState.showA1Plate);
    capGroup.visible = Boolean(viewState.capInstalled);
    ribbonMesh.visible = extruding && !viewState.capInstalled;
    const pileScale = 0.65 + 0.55 * viewState.livePilePct;
    pileMeshes.forEach((m, i) => {
      const base = pileColors[i].s;
      m.scale.set(base * pileScale, base * pileScale * 0.45, base * pileScale);
    });

    // LEDs (STOP2 Drum Home, STOP3 Upper Socket Clear, STOP6 Arm)
    const drumHomed = Math.abs(drumDeg % 360) < 4 || Math.abs(drumDeg % 360) > 356;
    stop2LedMat.emissiveIntensity = drumHomed ? 1.5 : 0.12;
    stop3LedMat.emissiveIntensity = clutchMm < 1.2 ? 1.4 : 0.12;
    const armed = cfg.shed_armed_state !== 'disarmed';
    stop6LedMat.color.setHex(showCapFault ? 0xf43f5e : armed ? 0x10b981 : 0x52525b);
    stop6LedMat.emissive.setHex(showCapFault ? 0xf43f5e : armed ? 0x10b981 : 0x000000);

    // 3 TMC2209 driver live states (M1 Torque, M2 Carousel, M3 Drop)
    driverHeatsinks[0]?.color.setHex(showCapFault ? 0xe11d48 : (extruding || activeStage.id === 'prime_engage' || activeStage.id === 'retract') ? 0x38bdf8 : 0x2563eb);
    driverHeatsinks[1]?.color.setHex((activeStage.id === 'home_drum' || activeStage.id === 'free_spin') && viewState.playing ? 0x38bdf8 : 0x2563eb);
    driverHeatsinks[2]?.color.setHex((activeStage.id === 'drop_clutch' || activeStage.id === 'lift_clutch') && viewState.playing ? 0x38bdf8 : 0x2563eb);

    // Live 0.01 g pocket scale LCD
    const sk = `${cfg.last_scale_reading_g ?? '0.00'}|${cfg.last_scale_channel_label ?? ''}`;
    if (sk !== lastScaleKey) {
      lastScaleKey = sk;
      scaleLcdMat.map?.dispose();
      scaleLcdMat.map = makeScaleLcdTexture(
        cfg.last_scale_reading_g != null ? `${Number(cfg.last_scale_reading_g).toFixed(2)} g` : '0.00 g',
        'SLOT 1 CHECK'
      );
      scaleLcdMat.needsUpdate = true;
    }

    // Store live telemetry for UI readouts
    viewState.liveDrumDeg = Math.round(((drumDeg % 360) + 360) % 360);
    viewState.liveClutchMm = Number(clutchMm.toFixed(1));
    viewState.liveSpringMm = Number(springCompMm.toFixed(1));

    // Camera interpolation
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

    // Highlighting (no floating overlay pills over the 3D canvas)
    clearHighlights();
    const pulse = 0.4 + 0.35 * Math.sin(tElapsed * 6.5);

    if (viewState.mode === 'limitations') {
      const lim = OPT3_LIMITATIONS.find((l) => l.id === viewState.limitationId);
      if (lim) {
        const col = lim.severity === 'warn' ? 0xf59e0b : 0x38bdf8;
        lim.highlight.forEach((pid) => applyHighlightToPart(pid, col, pulse));
      }
    } else if (viewState.mode === 'assembly') {
      const st = OPT3_ASSEMBLY_STEPS[viewState.assemblyStepIdx];
      (st?.highlight || []).forEach((pid) => applyHighlightToPart(pid, 0xd49574, 0.38));
    } else if (activeStage) {
      activeStage.focusParts.forEach((pid) => applyHighlightToPart(pid, 0x38bdf8, 0.22));
    }

    if (viewState.selectedPart) applyHighlightToPart(viewState.selectedPart, 0xd49574, 0.28);

    renderer.render(scene, camera);

    if (now - lastOverlay > 70) {
      lastOverlay = now;
      renderCallouts();
    }
    if (onStateTick && now - lastUiTick > 140) {
      lastUiTick = now;
      onStateTick({
        stageIdx: viewState.stageIdx,
        drumDeg: viewState.liveDrumDeg,
        clutchMm: viewState.liveClutchMm,
        springMm: viewState.liveSpringMm,
        playing: viewState.playing,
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
      lastNow = performance.now();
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
    setCameraPreset(preset) {
      viewState.cameraPreset = preset;
      viewState.zoom = 1.0;
      computeAutoFit();
    },
    resetOrbit() {
      viewState.yaw = Math.PI * 0.21;
      viewState.pitch = Math.PI * 0.165;
      viewState.zoom = 1.0;
      computeAutoFit();
    },
    zoomBy(factor) {
      viewState.zoom = Math.max(0.65, Math.min(3.0, viewState.zoom * factor));
    },
    jumpToStage(idx) {
      viewState.stageIdx = ((idx % OPT3_ANIM_STAGES.length) + OPT3_ANIM_STAGES.length) % OPT3_ANIM_STAGES.length;
      viewState.stageProgress = 0;
      viewState.manualDrumDeg = null;
      viewState.manualClutchMm = null;
      viewState.cameraPreset = OPT3_ANIM_STAGES[viewState.stageIdx].camera;
      computeAutoFit();
    },
    sync(opts = {}) {
      Object.assign(viewState, opts);
      computeAutoFit();
    },
  };
}
