/**
 * Detailed CAD-grade Three.js Orthographic Isometric 3D Model of the 6-Channel Oil Paint Mixer.
 *
 * Designed as the live visual accompaniment to the Virtual Shed Bench, supporting:
 *  - Auto-fit orthographic framing (never clips on any viewport or aspect ratio) + drag orbit & zoom
 *  - True-scale 3D parts: grooved 2020 T-slot extrusions + L-brackets, 6 NEMA 17 steppers,
 *    5x8 mm red-spider plum couplers, F8-16M thrust bearing sandwiches with visible steel balls,
 *    helical TR8x2 leadscrews + brass flange nuts, LM8UU bearings, sculpted PETG Blocks 1-3,
 *    graduated translucent Luer-Lock syringes with live oil-paint levels & cruciform plungers,
 *    conical 14G tips + animated twist-on red sealing caps, glossy 3D paint mounds on the
 *    4-6 mm waiting palette tray, digital 0.01 g pocket scale with live LCD, BIGTREETECH Manta M8P
 *    + 6 finned blue TMC2209s + CB1 heatsink + external Wi-Fi whip antenna, STOP6 arm button,
 *    and sealed 24V 5A UK power brick + barrel-to-screw adapter.
 *  - Synchronized Bench Step-Through mode, 7-step Exploded Assembly Guide, Troubleshooting
 *    error spotlighting directly on physical parts, and click-to-inspect part raycasting.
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
    label: 'Phase 1: Prime (+0.8 mm)',
    camera: 'cassette',
    focusParts: ['motor', 'coupler', 'thrust', 'leadscrew', 'rods'],
    summary: 'The NEMA 17 spins the red-spider plum jaw coupler and TR8×2 leadscrew to recover prior retraction distance and pressurize the paste to yield stress.',
    mechanical: 'Up to 200 N of reaction load flows through the F8-16M thrust bearing sandwich into PETG Block 1 and the twin 8 mm steel rods—keeping 0 N axial force off the stepper shaft.',
  },
  {
    id: 'extruding',
    label: 'Phase 2: Metered Extrude',
    camera: 'cassette',
    focusParts: ['carriage', 'lm8uu', 'syringe', 'nozzle'],
    summary: 'Guided by two LM8UU linear bearings, the carriage drives the plunger down while thick oil paint extrudes through the 14G (1.6 mm) conical plastic tip onto the 4–6 mm waiting palette tray.',
    mechanical: 'Conical tips reduce paste extrusion pressure 5–10× vs blunt needles, and the 4–6 mm tray clearance lets even 0.02 mL ribbons touch down cleanly without manual wiping.',
  },
  {
    id: 'dwelling',
    label: 'Phase 3: Dwell (450 ms)',
    camera: 'cassette',
    focusParts: ['syringe', 'nozzle'],
    summary: 'The leadscrew pauses for 450 ms while barrel compliance and shear-thinning paste pressure equalize across the tapered nozzle.',
    mechanical: 'Prevents slight under-dosing on stiff artist paints like Titanium White (PW6) and Raw Umber.',
  },
  {
    id: 'retracting',
    label: 'Phase 4: Anti-Ooze Retract (−0.8 mm)',
    camera: 'cassette',
    focusParts: ['leadscrew', 'carriage', 'cradle', 'nozzle'],
    summary: 'The TR8×2 screw reverses sharply. The captive thumb-flange clip pulls the plunger upward while Block 3 locks the barrel collar—cutting off drool immediately (< 2 mg).',
    mechanical: 'Because single-start TR8×2 (Lead 2 mm) is mechanically self-locking, the driver cuts power without pressurized oil paint back-driving the screw.',
  },
  {
    id: 'waiting',
    label: 'Waiting on Palette',
    camera: 'whole',
    focusParts: ['tray', 'stop6', 'antenna'],
    summary: 'Measured paint mounds sit cleanly spaced 62 mm apart on the neutral grey tray. The shed agent sleeps so artstudio.cloud scales to zero until you collect the palette.',
    mechanical: 'Slide the waiting tray out when you arrive in the shed and blend the pre-measured piles with a palette knife.',
  },
];

export const ASSEMBLY_STEPS = [
  {
    id: 'frame',
    stepNum: 1,
    title: 'Bolt Together the 2020 Aluminum Frame',
    camera: 'whole',
    explode: 0.25,
    highlight: ['frame'],
    parts: [
      '4× 500 mm 2020 T-slot aluminum extrusions (crossbars)',
      '4× 300 mm 2020 T-slot aluminum extrusions (uprights + feet)',
      'Cast 2020 L-brackets + M5 T-nuts & socket cap bolts',
    ],
    tool: 'Metric Allen key (3 mm / 4 mm) — zero metal cutting or drilling',
    tip: 'Tighten the cast L-brackets on a flat workbench so both base feet sit level with >= 50 mm open space under the nozzles.',
  },
  {
    id: 'rods-cradle',
    stepNum: 2,
    title: 'Twin 8 mm Chrome Rods & Bottom Syringe Cradle',
    camera: 'cassette',
    explode: 0.45,
    highlight: ['rods', 'cradle'],
    parts: [
      '2× 8 mm × 250 mm hardened chrome steel smooth rods',
      'PETG Block 3 (Bottom Syringe Collar Cradle)',
      'M3/M4 stainless bolts + captive hex nuts (no soldering-iron inserts)',
    ],
    tool: 'Metric Allen keys — press M3/M4 hex nuts straight into printed hex slots',
    tip: 'Print Block 3 flat in PETG (5–6 walls on your Bambu A1 mini) so clamping bolts squeeze continuous perimeter loops.',
  },
  {
    id: 'carriage',
    stepNum: 3,
    title: 'Plunger Carriage (2× LM8UU + TR8×2 Brass Nut)',
    camera: 'cassette',
    explode: 0.52,
    highlight: ['carriage', 'lm8uu', 'leadscrew'],
    parts: [
      'PETG Block 2 (Captive Plunger Carriage)',
      '2× LM8UU linear ball bearings (8×15×24 mm)',
      'TR8×2 single-start leadscrew (Pitch 2mm, Lead 2mm) + brass flange nut',
    ],
    tool: '4× M3 bolts + hex nuts',
    tip: 'CRITICAL CHECK: Screw must be Pitch 2mm, Lead 2mm (1-start). A standard 3D-printer Lead 8mm screw has 4× less thrust and stalls on Titanium White.',
  },
  {
    id: 'thrust',
    stepNum: 4,
    title: 'Top Block & F8-16M Thrust Bearing Sandwich',
    camera: 'cassette',
    explode: 0.65,
    highlight: ['topblock', 'thrust'],
    parts: [
      'PETG Block 1 (Top Drive Block)',
      '2× F8-16M axial thrust ball bearings (8×16×5 mm)',
      '2× 8 mm set-screw shaft locking collars',
    ],
    tool: '2 mm Allen key for collar grub screws',
    tip: 'Snug both 8 mm collars evenly against the upper and lower F8-16M bearings so there is zero vertical screw play and 0 N reaches the motor shaft.',
  },
  {
    id: 'motor-endstop',
    stepNum: 5,
    title: 'NEMA 17 Motor, Red-Spider Coupler & LED Endstop',
    camera: 'cassette',
    explode: 0.42,
    highlight: ['motor', 'coupler', 'endstop'],
    parts: [
      'NEMA 17 (42-40, >= 0.42 Nm) with 1 m pre-crimped JST cable',
      '5×8 mm 3-piece Plum Jaw Coupler (red spider insert)',
      'Red PCB mechanical endstop switch with onboard LED + 3-pin cable',
    ],
    tool: 'M3 bolts + Allen keys',
    tip: 'Never use a springy spiral-slit aluminum coupler—it stretches under 170 N. Test that the red endstop LED lights when pressed by hand.',
  },
  {
    id: 'electronics',
    stepNum: 6,
    title: 'Manta M8P + CB1, TMC2209s & Safe 24V Brick',
    camera: 'electronics',
    explode: 0.25,
    highlight: ['board', 'antenna', 'psu', 'barrel', 'cables', 'stop6'],
    parts: [
      'BIGTREETECH Manta M8P + snap-on CB1 + black heatsink + external whip antenna',
      '6× TMC2209 UART drivers + blue heatsinks + 1 UART jumper cap each',
      'Sealed 24V 5A UK laptop brick + female 5.5×2.1 mm barrel-to-screw adapter',
    ],
    tool: 'Small flathead screwdriver (only for the two 24V DCIN screw terminals)',
    tip: 'SAFETY: Always unplug the 24V brick and wait 10 s until LEDs go dark before plugging/unplugging any motor cable. Verify Red (+) / Black (−) polarity once.',
  },
  {
    id: 'syringe-tray',
    stepNum: 7,
    title: 'Syringes, 14G Tapered Tips & 4–6 mm Waiting Tray',
    camera: 'whole',
    explode: 0.0,
    highlight: ['syringes', 'nozzles', 'tray', 'scale'],
    parts: [
      '10 mL Luer-Lock syringes (20 mL optional on CH1 White)',
      '14G (1.6 mm) tapered smooth-flow plastic tips + twist-on red caps',
      'PETG clip-in 4–6 mm waiting palette elevation tray + 0.01 g pocket scale',
    ],
    tool: 'Female-to-female Luer coupler for air-free paint loading',
    tip: 'Capture BOTH the barrel flange in Block 3 and the plunger thumb-pad in Block 2 so active retraction relieves pressure cleanly.',
  },
];

export const FAULT_SCENARIOS = [
  {
    id: 'forgotten_cap',
    severity: 'error',
    title: 'StallGuard Fault: Forgotten Cap or Skinned Nozzle',
    camera: 'cassette',
    parts: ['nozzle', 'board'],
    wholeParts: ['nozzles', 'board'],
    symptom: 'Dispense stops immediately during priming with "Blocked nozzle / forgotten tip cap".',
    causes: [
      'Twist-on crimson Luer-Lock tip cap was left installed before arming the shed.',
      'Fast-drying umber/earth paint skinned inside the tip after >12 h uncapped.',
      'Narrow cylindrical metal needle was fitted instead of a 14G (1.6 mm) tapered plastic cone.',
    ],
    fix: 'Remove the red tip cap (or twist on a fresh 14G conical tip), run a 0.05 mL Test Shot in Syringe Rack, and re-arm.',
  },
  {
    id: 'motor_buzz',
    severity: 'warn',
    title: 'Motor Buzzes / Vibrates Without Spinning',
    camera: 'cassette',
    parts: ['motor', 'cables'],
    wholeParts: ['motors', 'cables'],
    symptom: 'NEMA 17 hums or chatters in place when jogged instead of rotating.',
    causes: [
      'Coil pairs on pins 2 & 3 of the 4-pin JST motor cable are swapped relative to the Manta M8P header.',
    ],
    fix: 'UNPLUG 24V POWER and wait 10 seconds until all LEDs fade out. Lift the two plastic tabs on pins 2 & 3 of the white JST plug with fine tweezers and swap those two wires.',
  },
  {
    id: 'ooze',
    severity: 'warn',
    title: 'Paint Oozes / Drools After Dispense Finishes',
    camera: 'cassette',
    parts: ['nozzle', 'syringe', 'carriage', 'cradle'],
    wholeParts: ['nozzles', 'syringes'],
    symptom: 'More than ~2 mg of oil paste creeps out of the nozzle during the 5 min after retraction.',
    causes: [
      'Compressed air bubble trapped inside the syringe barrel.',
      'Slop (> 0.15 mm) in the captive plunger thumb-pad clip or barrel collar latch.',
      'retract_mm is too small for this pigment viscosity.',
    ],
    fix: 'Purge trapped air vertically via Luer coupler, confirm snug captive latches, and bump retract_mm by +0.25 mm in Calibration.',
  },
  {
    id: 'backlash',
    severity: 'warn',
    title: 'Inconsistent Small Shots / Springy Backlash',
    camera: 'cassette',
    parts: ['coupler', 'thrust'],
    wholeParts: ['motors'],
    symptom: 'Repeated 0.05 mL shots vary by > 0.02 g on the 0.01 g pocket scale.',
    causes: [
      'An 8 mm shaft collar slipped, leaving axial play across the F8-16M thrust bearing sandwich.',
      'Spiral-slit flexible coupler used instead of a rigid 5×8 mm red-spider jaw coupler.',
    ],
    fix: 'Re-tighten both 8 mm lock collars snugly against the F8-16M thrust bearings (zero up/down play, spins freely) and confirm red-spider plum coupler.',
  },
  {
    id: 'wrong_screw',
    severity: 'error',
    title: 'Motor Stalls on Titanium White or Creeps When Idle',
    camera: 'cassette',
    parts: ['leadscrew', 'motor'],
    wholeParts: ['syringes', 'motors'],
    symptom: 'Skips steps extruding stiff Titanium White (PW6) or back-drives when motor disables.',
    causes: [
      '4-start TR8×8 (Lead 8 mm) screw installed instead of single-start TR8×2 (Lead 2 mm).',
      'Missing UART jumper cap under TMC2209 or run_current < 0.8 A.',
    ],
    fix: 'Check the screw end: single-start TR8×2 has exactly 1 thread helix (2 mm/rev) and is self-locking. Confirm 1 UART jumper under every TMC2209.',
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
      'External U.FL Wi-Fi whip antenna unseated or tucked behind metal 2020 extrusion.',
      'shed_agent.py is sleeping (normal when disarmed!) or device token was rotated.',
    ],
    fix: 'Keep the external whip antenna vertical & clear of aluminum rails, press STOP6 / start shed_agent.py, and check your Shed Device Token.',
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
    fix: 'Unplug the UK brick, verify center-positive Red → DCIN (+) and Black → DCIN (−), check the yellow blade fuse, and remove the USB-power jumper.',
  },
  {
    id: 'endstop',
    severity: 'warn',
    title: 'Homing Fails / Limit Switch Never Triggers',
    camera: 'cassette',
    parts: ['endstop', 'cables'],
    wholeParts: ['board', 'cables'],
    symptom: 'Carriage hits Block 1 without stopping when running Home.',
    causes: [
      '3-pin endstop plug seated in wrong STOP header or reversed S/G/V orientation.',
      'Carriage striker misses the steel switch lever.',
    ],
    fix: 'Press the switch arm with your finger—the onboard red PCB LED must light up. Confirm cable lands in matching M1_STOP..M6_STOP.',
  },
];

export const PART_CATALOG = {
  frame: {
    name: '2020 T-Slot Aluminum Extrusion Gantry',
    spec: '4× 500 mm + 4× 300 mm 2020 profiles, cast corner L-brackets & M5 T-nuts',
    role: 'Zero-cut bolt-together benchtop frame spacing all 6 syringe cassettes 62 mm apart with clear palette access underneath.',
    faultId: null,
  },
  board: {
    name: 'BIGTREETECH Manta M8P V2.0 + Snap-On CB1',
    spec: '8-slot TMC2209 UART board (6 blue heatsinks populated + 2 spare v2 slots) + finned black CB1 Linux compute module',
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
    role: 'Press once on your way out of the shed after uncapping tips and seating the tray to arm remote dispensing.',
    faultId: 'wifi_drop',
  },
  tray: {
    name: 'Clip-In 4–6 mm Waiting Palette Elevation Tray',
    spec: 'PETG spacer tray + neutral mid-grey (#777777) glass/paper palette plate',
    role: 'Holds the palette 5 mm beneath the tips so extruded ribbons anchor untended during remote dispenses.',
    faultId: 'ooze',
  },
  scale: {
    name: '0.01 g Digital Pocket Calibration Scale',
    spec: '200 g × 0.01 g stainless pan jewellery scale (live LCD mirrors Virtual Scale shots)',
    role: 'Weighs 0.05 / 0.20 / 0.50 mL calibration shots to fit exact mL/mm, paint density, and anti-ooze retract.',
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
    role: 'Independent torque drive per paint channel producing ~275 N linear thrust via TR8×2 screws.',
    faultId: 'motor_buzz',
  },
  motor: {
    name: 'NEMA 17 Stepper Motor (42-40)',
    spec: '200 full steps/rev (16× microstepping), 5 mm D-shaft, rear PH2.0 JST plug',
    role: 'Supplies pure rotational torque into the plum coupler while taking 0 N axial load.',
    faultId: 'motor_buzz',
  },
  coupler: {
    name: '5×8 mm Plum / Spider Jaw Shaft Coupler',
    spec: '3-piece aluminum jaw coupling (D20 L25) with red polyurethane elastomer spider',
    role: 'Zero axial spring compression under 200 N paste extrusion loads.',
    faultId: 'backlash',
  },
  topblock: {
    name: 'PETG Block 1 — Top Drive & Thrust Housing',
    spec: 'Bambu A1 mini PETG print (6 walls, captive M3/M4 hex nuts, < 75 mm)',
    role: 'Bolts to upper 2020 rail and anchors the NEMA 17, twin steel rods, endstop, and thrust bearing pocket.',
    faultId: 'backlash',
  },
  thrust: {
    name: 'F8-16M Axial Thrust Bearing Sandwich + 8 mm Collars',
    spec: '2× F8-16M (8×16×5 mm) steel ball thrust bearings + 2× 8 mm set-screw lock collars',
    role: 'Absorbs all 100–200 N push & pull reaction force directly into Block 1 & the twin steel rods.',
    faultId: 'backlash',
  },
  rods: {
    name: 'Twin 8 mm × 250 mm Chrome Linear Shafts',
    spec: 'Pre-cut hardened chrome-plated 8 mm smooth steel rods',
    role: 'Carry the full structural tension loop between Block 1 and Block 3 while guiding the carriage.',
    faultId: null,
  },
  leadscrew: {
    name: 'TR8×2 Single-Start Leadscrew + Brass Flange Nut',
    spec: '8 mm × 250 mm Pitch 2 mm, Lead 2 mm (1-start) + machined brass T-flange nut',
    role: '4× thrust vs TR8×8 (~275 N), 0.010 mm/full-step resolution, self-locking when unpowered.',
    faultId: 'wrong_screw',
  },
  carriage: {
    name: 'PETG Block 2 — Bi-Directional Plunger Carriage',
    spec: 'Bambu A1 mini PETG print with front C-slot & quick-latch thumb-flange keeper',
    role: 'Captures the syringe plunger thumb-pad top and bottom for both extruding (+Z) and active retracting (−Z).',
    faultId: 'ooze',
  },
  lm8uu: {
    name: '2× LM8UU Linear Ball Bearings',
    spec: '8 mm ID × 15 mm OD × 24 mm steel linear bearings with rubber dust seals',
    role: 'Eliminate carriage twist and plunger side-loading under thick oil paint pressure.',
    faultId: 'backlash',
  },
  endstop: {
    name: 'Red PCB Mechanical Endstop Switch (with LED)',
    spec: 'Pre-soldered microswitch PCB, roller lever, onboard red status LED, 3-pin JST',
    role: 'Repeatable 0.0 mm top home reference preventing empty-syringe crashes.',
    faultId: 'endstop',
  },
  cradle: {
    name: 'PETG Block 3 — Adjustable Syringe Collar Cradle',
    spec: 'Printed flat in PETG (6 walls) clamping onto twin 8 mm rods + barrel finger-flanges',
    role: 'Locks the syringe barrel collar rigidly against both extrusion push and retraction pull.',
    faultId: 'ooze',
  },
  syringe: {
    name: '10 mL / 20 mL Polypropylene Luer-Lock Syringe',
    spec: 'Graduated polypropylene barrel, cruciform plunger, twin-rib rubber stopper, Luer-Lock collar',
    role: 'Refillable oil-paint reservoir resistant to linseed oil & odourless mineral spirits.',
    faultId: 'ooze',
  },
  syringes: {
    name: '6× Refillable Luer-Lock Oil Paint Syringes',
    spec: 'CH1 Titanium White (20 mL) + CH2–CH6 artist primaries & earths (10 mL)',
    role: 'Live paint levels update automatically with every dispense and refill.',
    faultId: 'ooze',
  },
  nozzle: {
    name: '14G (1.6 mm) Tapered Conical Plastic Tip',
    spec: 'Smooth-flow conical polyethylene Luer-Lock tip + crimson twist-on idle sealing cap',
    role: 'Low-shear tapered geometry drops stiff paste extrusion pressure by 5–10×.',
    faultId: 'forgotten_cap',
  },
  nozzles: {
    name: '6× Conical Tapered Dispensing Nozzles',
    spec: '12G–14G tapered plastic Luer-Lock tips spaced 62 mm apart',
    role: 'Deposit clean individual ribbons 5 mm above the waiting palette tray.',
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

  ctx.strokeStyle = 'rgba(20, 24, 30, 0.82)';
  ctx.fillStyle = 'rgba(20, 24, 30, 0.88)';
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
      const ml = Math.round((i / steps) * maxMl);
      ctx.fillText(`${ml}`, 154, y + 6);
    }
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

  // Subtle gold/copper PCB trace lines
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
  // White silkscreen markings
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.45)';
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, 492, 300);
  ctx.fillStyle = 'rgba(241, 245, 249, 0.85)';
  ctx.font = 'bold 20px ui-monospace, Menlo, monospace';
  ctx.fillText('BTT MANTA M8P V2.0', 24, 300);
  ctx.font = 'bold 14px ui-monospace, Menlo, monospace';
  ctx.fillText('TMC2209 UART (M1..M6 + 2x v2)', 24, 36);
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

// --- True 2020 T-Slot Extrusion Geometry ---

function build2020Geometry(length) {
  const s = new THREE.Shape();
  const h = 10; // half of 20 mm
  const c = 1.6; // corner chamfer
  const sw = 3.0; // half of 6 mm slot opening
  const sd = 4.6; // slot depth
  const iw = 5.2; // inner T-slot half width

  s.moveTo(-h + c, h);
  s.lineTo(-sw, h);
  s.lineTo(-sw, h - 1.8);
  s.lineTo(-iw, h - 1.8);
  s.lineTo(-iw, h - sd);
  s.lineTo(iw, h - sd);
  s.lineTo(iw, h - 1.8);
  s.lineTo(sw, h - 1.8);
  s.lineTo(sw, h);
  s.lineTo(h - c, h);
  s.lineTo(h, h - c);

  // Right face slot
  s.lineTo(h, sw);
  s.lineTo(h - 1.8, sw);
  s.lineTo(h - 1.8, iw);
  s.lineTo(h - sd, iw);
  s.lineTo(h - sd, -iw);
  s.lineTo(h - 1.8, -iw);
  s.lineTo(h - 1.8, -sw);
  s.lineTo(h, -sw);
  s.lineTo(h, -h + c);
  s.lineTo(h - c, -h);

  // Bottom face slot
  s.lineTo(sw, -h);
  s.lineTo(sw, -h + 1.8);
  s.lineTo(iw, -h + 1.8);
  s.lineTo(iw, -h + sd);
  s.lineTo(-iw, -h + sd);
  s.lineTo(-iw, -h + 1.8);
  s.lineTo(-sw, -h + 1.8);
  s.lineTo(-sw, -h);
  s.lineTo(-h + c, -h);
  s.lineTo(-h, -h + c);

  // Left face slot
  s.lineTo(-h, -sw);
  s.lineTo(-h + 1.8, -sw);
  s.lineTo(-h + 1.8, -iw);
  s.lineTo(-h + sd, -iw);
  s.lineTo(-h + sd, iw);
  s.lineTo(-h + 1.8, iw);
  s.lineTo(-h + 1.8, sw);
  s.lineTo(-h, sw);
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
  const h = size / 2;
  const c = chamfer;
  const s = new THREE.Shape();
  s.moveTo(-h + c, h);
  s.lineTo(h - c, h);
  s.lineTo(h, h - c);
  s.lineTo(h, -h + c);
  s.lineTo(h - c, -h);
  s.lineTo(-h + c, -h);
  s.lineTo(-h, -h + c);
  s.lineTo(-h, h - c);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: height, bevelEnabled: true, bevelThickness: 0.6, bevelSize: 0.6, bevelSegments: 2 });
  geo.rotateX(-Math.PI / 2);
  return geo;
}

function buildHelixGeometry(radius, length, turns) {
  const pts = [];
  const totalPts = Math.max(80, Math.round(turns * 14));
  for (let i = 0; i <= totalPts; i++) {
    const f = i / totalPts;
    const ang = f * turns * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(ang) * radius, f * length, Math.sin(ang) * radius));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, totalPts, 0.72, 5, false);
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
}) {
  const width = container.clientWidth || 760;
  const height = container.clientHeight || 480;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1b1d22);

  // Orthographic camera for authentic distortion-free CAD isometric projection
  const camera = new THREE.OrthographicCamera(-350, 350, 220, -220, -2000, 3000);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;
  renderer.domElement.className = 'mx-iso-webgl';
  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  // HTML overlay layer for crisp 3D-projected floating error / process callouts
  const overlayEl = document.createElement('div');
  overlayEl.className = 'mx-iso-overlay';
  container.appendChild(overlayEl);

  // Studio 3-point lighting rig
  scene.add(new THREE.HemisphereLight(0xf3f6ff, 0x262930, 1.1));

  const keyLight = new THREE.DirectionalLight(0xfff8ee, 1.65);
  keyLight.position.set(280, 560, 340);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.left = -450;
  keyLight.shadow.camera.right = 450;
  keyLight.shadow.camera.top = 450;
  keyLight.shadow.camera.bottom = -450;
  keyLight.shadow.camera.near = 50;
  keyLight.shadow.camera.far = 1400;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.72);
  rimLight.position.set(-360, 300, -260);
  scene.add(rimLight);

  const fillLight = new THREE.DirectionalLight(0xffffff, 0.45);
  fillLight.position.set(0, 160, 420);
  scene.add(fillLight);

  // Studio Workbench surface + subtle mm architectural grid
  const benchMat = new THREE.MeshStandardMaterial({ color: 0x22252b, roughness: 0.88, metalness: 0.05 });
  const benchMesh = new THREE.Mesh(new THREE.BoxGeometry(1100, 14, 520), benchMat);
  benchMesh.position.set(65, -7, 25);
  benchMesh.receiveShadow = true;
  scene.add(benchMesh);

  const grid = new THREE.GridHelper(960, 32, 0x383c47, 0x2a2d35);
  grid.position.set(65, 0.2, 25);
  scene.add(grid);

  // Shared PBR materials
  const mats = {
    alu: new THREE.MeshStandardMaterial({ color: 0xc2cbd6, metalness: 0.78, roughness: 0.30 }),
    castAlu: new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.65, roughness: 0.42 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xe6edf5, metalness: 0.94, roughness: 0.10 }),
    steelDark: new THREE.MeshStandardMaterial({ color: 0x252830, metalness: 0.62, roughness: 0.40 }),
    petg: new THREE.MeshStandardMaterial({ color: 0x353b46, metalness: 0.06, roughness: 0.54 }),
    petgLight: new THREE.MeshStandardMaterial({ color: 0x4b5362, metalness: 0.08, roughness: 0.50 }),
    brass: new THREE.MeshStandardMaterial({ color: 0xdca43b, metalness: 0.86, roughness: 0.22 }),
    redSpider: new THREE.MeshStandardMaterial({ color: 0xe11d48, metalness: 0.05, roughness: 0.36 }),
    pcbRed: new THREE.MeshStandardMaterial({ color: 0xb91c1c, metalness: 0.15, roughness: 0.40 }),
    pcbMain: new THREE.MeshStandardMaterial({ map: makePcbTexture(), metalness: 0.18, roughness: 0.48 }),
    heatsinkBlue: new THREE.MeshStandardMaterial({ color: 0x2563eb, metalness: 0.76, roughness: 0.28 }),
    heatsinkBlack: new THREE.MeshStandardMaterial({ color: 0x1b1e24, metalness: 0.68, roughness: 0.34 }),
    rubberBlack: new THREE.MeshStandardMaterial({ color: 0x18191c, metalness: 0.02, roughness: 0.82 }),
    plasticWhite: new THREE.MeshStandardMaterial({ color: 0xe8eaed, metalness: 0.02, roughness: 0.38 }),
    tipGreen: new THREE.MeshStandardMaterial({ color: 0x16a34a, metalness: 0.04, roughness: 0.32 }),
    tipWhite: new THREE.MeshStandardMaterial({ color: 0xdedad0, metalness: 0.04, roughness: 0.32 }),
    capRed: new THREE.MeshStandardMaterial({ color: 0xe11d48, metalness: 0.05, roughness: 0.30 }),
    cableBlack: new THREE.MeshStandardMaterial({ color: 0x1f2229, metalness: 0.05, roughness: 0.72 }),
    wireRed: new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 }),
    fuseYellow: new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.25 }),
    termGreen: new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.4 }),
    paletteMidGrey: new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.52, metalness: 0.04 }),
  };

  const machineRoot = new THREE.Group();
  scene.add(machineRoot);

  // Track named 3D groups for raycasting, highlighting, explosion, and callout anchors
  const partGroups = new Map(); // partId -> THREE.Object3D[]
  const anchors = new Map(); // key -> THREE.Object3D

  function registerPart(partId, obj) {
    if (!partGroups.has(partId)) partGroups.set(partId, []);
    partGroups.get(partId).push(obj);
    return obj;
  }

  // =========================================================================
  // 1. 2020 T-SLOT ALUMINUM EXTRUSION GANTRY FRAME
  // =========================================================================
  const frameGroup = new THREE.Group();
  machineRoot.add(frameGroup);
  registerPart('frame', frameGroup);

  const footGeo = build2020Geometry(220);
  const uprightGeo = build2020Geometry(315);
  const crossbarGeo = build2020Geometry(460);

  // Left & Right 2020 Stabilizer Feet (along Z)
  [-210, 210].forEach((x) => {
    const foot = new THREE.Mesh(footGeo, mats.alu);
    foot.position.set(x, 10, 10);
    foot.castShadow = true;
    foot.receiveShadow = true;
    frameGroup.add(foot);

    // Rubber foot end-caps
    [-111, 111].forEach((z) => {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(20.4, 20.4, 2.5), mats.rubberBlack);
      cap.position.set(x, 10, 10 + z);
      frameGroup.add(cap);
    });

    // Vertical 315 mm uprights
    const up = new THREE.Mesh(uprightGeo, mats.alu);
    up.rotation.x = Math.PI / 2;
    up.position.set(x, 177.5, -45);
    up.castShadow = true;
    frameGroup.add(up);

    // Top black end-cap
    const topCap = new THREE.Mesh(new THREE.BoxGeometry(20.4, 2.5, 20.4), mats.rubberBlack);
    topCap.position.set(x, 336, -45);
    frameGroup.add(topCap);

    // Cast 2020 L-brackets joining upright to base foot (front & rear)
    [-1, 1].forEach((dir) => {
      const br = new THREE.Mesh(new THREE.BoxGeometry(18, 22, 22), mats.castAlu);
      br.position.set(x, 31, -45 + dir * 21);
      frameGroup.add(br);
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 4, 12), mats.chrome);
      bolt.position.set(x, 22, -45 + dir * 24);
      frameGroup.add(bolt);
    });
  });

  // Lower & Upper Rear 500 mm Horizontal Crossbars (along X)
  [105, 285].forEach((y) => {
    const bar = new THREE.Mesh(crossbarGeo, mats.alu);
    bar.rotation.y = Math.PI / 2;
    bar.position.set(0, y, -45);
    bar.castShadow = true;
    frameGroup.add(bar);

    // Cast L-brackets at each end
    [-190, 190].forEach((x) => {
      const br = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 18), mats.castAlu);
      br.position.set(x, y - 20, -45);
      frameGroup.add(br);
    });
  });
  tagPart(frameGroup, 'frame');

  // =========================================================================
  // 2. SIX DETAILED MODULAR SYRINGE CASSETTES (CH1..CH6)
  // =========================================================================
  const cassettes = [];
  const channelXs = [-155, -93, -31, 31, 93, 155];
  const motorGeo = buildChamferedSquareGeometry(42, 4.5, 40);
  const motorEndGeo = buildChamferedSquareGeometry(42.2, 4.5, 7);
  const leadscrewHelixGeo = buildHelixGeometry(4.0, 175, 28);

  for (let i = 0; i < 6; i++) {
    const cx = channelXs[i];
    const chLabel = `CH${i + 1}`;
    const isWhiteCh = i === 0;
    const barrelRadius = isWhiteCh ? 10.6 : 8.4;
    const maxMl = isWhiteCh ? 20 : 10;

    const cassetteGroup = new THREE.Group();
    cassetteGroup.position.set(cx, 0, 0);
    machineRoot.add(cassetteGroup);

    // --- Twin 8 mm x 250 mm Hardened Chrome Steel Linear Rods ---
    const rodsGroup = new THREE.Group();
    [-21, 21].forEach((rx) => {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 200, 20), mats.chrome);
      rod.position.set(rx, 195, 0);
      rod.castShadow = true;
      rodsGroup.add(rod);
    });
    tagPart(rodsGroup, 'rods', { chIdx: i });
    registerPart('rods', rodsGroup);
    cassetteGroup.add(rodsGroup);

    // --- PETG Block 3: Bottom Syringe Collar Cradle ---
    const cradleGroup = new THREE.Group();
    cradleGroup.position.set(0, 105, 0);
    const cradleBody = new THREE.Mesh(new THREE.BoxGeometry(58, 16, 36), mats.petg);
    cradleBody.castShadow = true;
    cradleGroup.add(cradleBody);
    // Rear mounting neck to lower 2020 bar
    const cradleMount = new THREE.Mesh(new THREE.BoxGeometry(28, 18, 22), mats.petg);
    cradleMount.position.set(0, 0, -25);
    cradleGroup.add(cradleMount);
    // Captive hex nuts & M4 pinch bolts on rod clamps
    [-25, 25].forEach((bx) => {
      const nut = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 3.8, 3.2, 6), mats.chrome);
      nut.rotation.x = Math.PI / 2;
      nut.position.set(bx, 0, 18.5);
      cradleGroup.add(nut);
    });
    // Quick-release front barrel-flange keeper bar
    const keeper = new THREE.Mesh(new THREE.BoxGeometry(28, 5, 6), mats.petgLight);
    keeper.position.set(0, 8.5, 13);
    cradleGroup.add(keeper);
    tagPart(cradleGroup, 'cradle', { chIdx: i });
    registerPart('cradle', cradleGroup);
    cassetteGroup.add(cradleGroup);

    // --- PETG Block 1: Top Drive & Thrust Housing + Open-Front NEMA 17 Motor Cage ---
    const topBlockGroup = new THREE.Group();
    topBlockGroup.position.set(0, 285, 0);
    const topBody = new THREE.Mesh(new THREE.BoxGeometry(58, 18, 40), mats.petg);
    topBody.castShadow = true;
    topBlockGroup.add(topBody);
    const topMount = new THREE.Mesh(new THREE.BoxGeometry(28, 20, 22), mats.petg);
    topMount.position.set(0, 0, -26);
    topBlockGroup.add(topMount);
    [-25, 25].forEach((bx) => {
      const nut = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 3.8, 3.2, 6), mats.chrome);
      nut.rotation.x = Math.PI / 2;
      nut.position.set(bx, 0, 20.5);
      topBlockGroup.add(nut);
    });
    // Twin side pillars + rear spine supporting the NEMA 17 faceplate (leaving front window open to inspect coupler!)
    [-19, 19].forEach((px) => {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(6.5, 42, 22), mats.petg);
      pillar.position.set(px, 28, -5);
      pillar.castShadow = true;
      topBlockGroup.add(pillar);
    });
    const motorPlate = new THREE.Mesh(new THREE.BoxGeometry(45, 5, 44), mats.petgLight);
    motorPlate.position.set(0, 48.5, 0);
    motorPlate.castShadow = true;
    topBlockGroup.add(motorPlate);
    tagPart(topBlockGroup, 'topblock', { chIdx: i });
    registerPart('topblock', topBlockGroup);
    cassetteGroup.add(topBlockGroup);

    // --- Dual F8-16M Axial Thrust Bearing Sandwich + 8 mm Shaft Lock Collars ---
    const thrustGroup = new THREE.Group();
    thrustGroup.position.set(0, 285, 0);
    const buildThrustUnit = (yOff, collarDir) => {
      const g = new THREE.Group();
      g.position.y = yOff;
      const race1 = new THREE.Mesh(new THREE.CylinderGeometry(8.2, 8.2, 1.4, 24), mats.chrome);
      race1.position.y = -1.8;
      const race2 = new THREE.Mesh(new THREE.CylinderGeometry(8.2, 8.2, 1.4, 24), mats.chrome);
      race2.position.y = 1.8;
      const cage = new THREE.Mesh(new THREE.CylinderGeometry(7.8, 7.8, 2.0, 24), mats.brass);
      g.add(race1, race2, cage);
      // 8 tiny visible steel thrust balls
      for (let b = 0; b < 8; b++) {
        const ang = (b / 8) * Math.PI * 2;
        const ball = new THREE.Mesh(new THREE.SphereGeometry(1.3, 10, 10), mats.chrome);
        ball.position.set(Math.cos(ang) * 6.2, 0, Math.sin(ang) * 6.2);
        g.add(ball);
      }
      // 8 mm Set-Screw Shaft Locking Collar
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(7.6, 7.6, 6.0, 20), mats.steelDark);
      collar.position.y = collarDir * 5.6;
      const grub = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 3, 8), mats.chrome);
      grub.rotation.z = Math.PI / 2;
      grub.position.set(7.4, collarDir * 5.6, 0);
      g.add(collar, grub);
      return g;
    };
    const thrustLower = buildThrustUnit(-11.5, -1);
    const thrustUpper = buildThrustUnit(11.5, 1);
    thrustGroup.add(thrustLower, thrustUpper);
    tagPart(thrustGroup, 'thrust', { chIdx: i });
    registerPart('thrust', thrustGroup);
    cassetteGroup.add(thrustGroup);

    // --- Red PCB Mechanical Endstop Switch (with Live Emissive LED) ---
    const endstopGroup = new THREE.Group();
    endstopGroup.position.set(-22, 270, 17);
    const esPcb = new THREE.Mesh(new THREE.BoxGeometry(16, 12, 2), mats.pcbRed);
    const esBody = new THREE.Mesh(new THREE.BoxGeometry(11, 6, 5), mats.rubberBlack);
    esBody.position.set(0, -2, 3);
    const esLever = new THREE.Mesh(new THREE.BoxGeometry(12, 1.2, 3), mats.chrome);
    esLever.position.set(2, -6, 3);
    esLever.rotation.z = -0.22;
    const esLedMat = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 0.25 });
    const esLed = new THREE.Mesh(new THREE.SphereGeometry(1.6, 10, 10), esLedMat);
    esLed.position.set(-5, 3, 2);
    endstopGroup.add(esPcb, esBody, esLever, esLed);
    tagPart(endstopGroup, 'endstop', { chIdx: i });
    registerPart('endstop', endstopGroup);
    cassetteGroup.add(endstopGroup);

    // --- 5x8 mm Plum / Spider Jaw Coupler (Red Polyurethane Spider) ---
    const couplerGroup = new THREE.Group();
    couplerGroup.position.set(0, 316, 0);
    const hubLow = new THREE.Mesh(new THREE.CylinderGeometry(10, 10, 8.5, 24), mats.alu);
    hubLow.position.y = -7.5;
    const spider = new THREE.Mesh(new THREE.CylinderGeometry(10.2, 10.2, 6.5, 6), mats.redSpider);
    const hubHi = new THREE.Mesh(new THREE.CylinderGeometry(10, 10, 8.5, 24), mats.alu);
    hubHi.position.y = 7.5;
    couplerGroup.add(hubLow, spider, hubHi);
    tagPart(couplerGroup, 'coupler', { chIdx: i });
    registerPart('coupler', couplerGroup);
    cassetteGroup.add(couplerGroup);

    // --- Authentic 3-Stack NEMA 17 Stepper Motor (42x42x40 mm) ---
    const motorGroup = new THREE.Group();
    motorGroup.position.set(0, 336, 0);
    const motStack = new THREE.Mesh(motorGeo, mats.steelDark);
    motStack.castShadow = true;
    const motBotBell = new THREE.Mesh(motorEndGeo, mats.alu);
    const motTopBell = new THREE.Mesh(motorEndGeo, mats.alu);
    motTopBell.position.y = 33.5;
    const motPilot = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 2.5, 24), mats.alu);
    motPilot.position.y = -1.2;
    const motShaft = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.5, 16, 16), mats.chrome);
    motShaft.position.y = -8;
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
    // 4 stainless corner M3 bolts
    [[-15.5, -15.5], [15.5, -15.5], [-15.5, 15.5], [15.5, 15.5]].forEach(([bx, bz]) => {
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 3, 12), mats.chrome);
      bolt.position.set(bx, 41.2, bz);
      motorGroup.add(bolt);
    });
    tagPart(motorGroup, 'motor', { chIdx: i });
    registerPart('motor', motorGroup);
    registerPart('motors', motorGroup);
    cassetteGroup.add(motorGroup);

    // --- Single-Start TR8x2 Leadscrew (Spinning Helix) ---
    const screwGroup = new THREE.Group();
    screwGroup.position.set(0, 130, 0);
    const screwCore = new THREE.Mesh(new THREE.CylinderGeometry(3.3, 3.3, 178, 16), mats.chrome);
    screwCore.position.y = 89;
    const screwHelix = new THREE.Mesh(leadscrewHelixGeo, mats.alu);
    screwGroup.add(screwCore, screwHelix);
    tagPart(screwGroup, 'leadscrew', { chIdx: i });
    registerPart('leadscrew', screwGroup);
    cassetteGroup.add(screwGroup);

    // --- Moving Plunger Carriage (Block 2 + 2x LM8UU + Brass TR8x2 Nut + Captive Latch) ---
    const carriageGroup = new THREE.Group();
    carriageGroup.position.set(0, 215, 0);
    const carBody = new THREE.Mesh(new THREE.BoxGeometry(56, 20, 34), mats.petgLight);
    carBody.castShadow = true;
    carriageGroup.add(carBody);

    // Gold-Brass TR8x2 Flange Nut bolted on top of carriage
    const brassCollar = new THREE.Mesh(new THREE.CylinderGeometry(5.8, 5.8, 11, 20), mats.brass);
    brassCollar.position.y = 14;
    const brassFlange = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 3.5, 24), mats.brass);
    brassFlange.position.y = 11.5;
    carriageGroup.add(brassCollar, brassFlange);

    // 2x LM8UU Linear Ball Bearings on twin rods
    const lmGroup = new THREE.Group();
    [-21, 21].forEach((lx) => {
      const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(7.6, 7.6, 25, 22), mats.alu);
      sleeve.position.set(lx, 0, 0);
      const sealTop = new THREE.Mesh(new THREE.CylinderGeometry(7.8, 7.8, 2.2, 22), mats.rubberBlack);
      sealTop.position.set(lx, 12.2, 0);
      const sealBot = new THREE.Mesh(new THREE.CylinderGeometry(7.8, 7.8, 2.2, 22), mats.rubberBlack);
      sealBot.position.set(lx, -12.2, 0);
      lmGroup.add(sleeve, sealTop, sealBot);
    });
    tagPart(lmGroup, 'lm8uu', { chIdx: i });
    registerPart('lm8uu', lmGroup);
    carriageGroup.add(lmGroup);

    // Front captive thumb-flange C-clamp gripping plunger disc cleanly
    const latch = new THREE.Mesh(new THREE.BoxGeometry(26, 9, 12), mats.petg);
    latch.position.set(0, 0, 14);
    carriageGroup.add(latch);
    tagPart(carriageGroup, 'carriage', { chIdx: i });
    registerPart('carriage', carriageGroup);
    cassetteGroup.add(carriageGroup);

    // --- Refillable Translucent Luer-Lock Syringe + Dynamic Paint Column + Plunger ---
    const syringeGroup = new THREE.Group();
    syringeGroup.position.set(0, 105, 0);

    // Oval polypropylene barrel finger-flanges locked into Block 3
    const flange = new THREE.Mesh(new THREE.BoxGeometry(barrelRadius * 3.1, 3.2, barrelRadius * 2.0), mats.plasticWhite);
    flange.position.y = 8.5;
    syringeGroup.add(flange);

    // Threaded Luer-Lock bottom collar
    const luerHub = new THREE.Mesh(new THREE.CylinderGeometry(4.8, 4.4, 8, 18), mats.plasticWhite);
    luerHub.position.y = -11;
    syringeGroup.add(luerHub);

    // Translucent frosted polypropylene outer barrel (y = -7 .. +78 -> height 85 mm)
    const barrelMat = new THREE.MeshPhysicalMaterial({
      color: 0xf4f7fb,
      roughness: 0.16,
      metalness: 0.0,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    const barrelMesh = new THREE.Mesh(new THREE.CylinderGeometry(barrelRadius, barrelRadius, 86, 28), barrelMat);
    barrelMesh.position.y = 36;
    syringeGroup.add(barrelMesh);

    // Printed graduation markings wrap
    const scaleWrapMat = new THREE.MeshBasicMaterial({
      map: makeSyringeLabelTexture(chLabel, maxMl),
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    const scaleWrap = new THREE.Mesh(new THREE.CylinderGeometry(barrelRadius + 0.15, barrelRadius + 0.15, 76, 28, 1, true), scaleWrapMat);
    scaleWrap.position.y = 38;
    scaleWrap.rotation.y = -Math.PI * 0.22;
    syringeGroup.add(scaleWrap);

    // Live glossy wet oil-paint column inside barrel (scales dynamically in Y!)
    const paintMat = new THREE.MeshStandardMaterial({ color: 0xd49574, roughness: 0.16, metalness: 0.04 });
    const paintCol = new THREE.Mesh(new THREE.CylinderGeometry(barrelRadius - 0.9, barrelRadius - 0.9, 1, 24), paintMat);
    paintCol.position.y = -6;
    paintCol.userData._skipHighlight = true;
    syringeGroup.add(paintCol);

    // Twin-rib black rubber piston stopper + cruciform (+) white plunger shaft
    const stopperGroup = new THREE.Group();
    const rib1 = new THREE.Mesh(new THREE.CylinderGeometry(barrelRadius - 0.6, barrelRadius - 0.6, 3.2, 24), mats.rubberBlack);
    const rib2 = new THREE.Mesh(new THREE.CylinderGeometry(barrelRadius - 0.6, barrelRadius - 0.6, 3.2, 24), mats.rubberBlack);
    rib2.position.y = 5.2;
    const ribCore = new THREE.Mesh(new THREE.CylinderGeometry(barrelRadius - 1.6, barrelRadius - 1.6, 5.2, 20), mats.rubberBlack);
    ribCore.position.y = 2.6;
    // Cruciform + stem
    const stemA = new THREE.Mesh(new THREE.BoxGeometry(barrelRadius * 1.1, 66, 2.2), mats.plasticWhite);
    stemA.position.y = 39;
    const stemB = new THREE.Mesh(new THREE.BoxGeometry(2.2, 66, barrelRadius * 1.1), mats.plasticWhite);
    stemB.position.y = 39;
    const thumbPad = new THREE.Mesh(new THREE.CylinderGeometry(barrelRadius * 1.05, barrelRadius * 1.05, 3.2, 24), mats.plasticWhite);
    thumbPad.position.y = 72;
    stopperGroup.add(rib1, rib2, ribCore, stemA, stemB, thumbPad);
    syringeGroup.add(stopperGroup);

    tagPart(syringeGroup, 'syringe', { chIdx: i });
    registerPart('syringe', syringeGroup);
    registerPart('syringes', syringeGroup);
    cassetteGroup.add(syringeGroup);

    // --- Conical Tapered 14G (Green) / 12G (Ivory) Nozzle + Twist-On Crimson Tip Cap ---
    const nozzleGroup = new THREE.Group();
    nozzleGroup.position.set(0, 90, 0);
    const tipMat = isWhiteCh ? mats.tipWhite : mats.tipGreen;
    const tipCollar = new THREE.Mesh(new THREE.CylinderGeometry(4.8, 4.4, 7, 18), tipMat);
    tipCollar.position.y = -3.5;
    const tipCone = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 1.1, 24, 20), tipMat);
    tipCone.position.y = -19;
    nozzleGroup.add(tipCollar, tipCone);

    // Crimson Luer-Lock Sealing Cap (visible when cap_installed === true)
    const capGroup = new THREE.Group();
    capGroup.position.y = -30;
    const capBody = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 3.6, 14, 16), mats.capRed);
    const capGrip = new THREE.Mesh(new THREE.CylinderGeometry(5.2, 5.2, 4, 8), mats.capRed);
    capGrip.position.y = -5;
    capGroup.add(capBody, capGrip);
    capGroup.visible = false;
    nozzleGroup.add(capGroup);

    // Live glossy extruded paste ribbon touching down neatly onto waiting palette mound
    const ribbonMat = new THREE.MeshStandardMaterial({ color: 0xd49574, roughness: 0.14, metalness: 0.02 });
    const ribbonMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.8, 13.5, 14), ribbonMat);
    ribbonMesh.position.y = -36.5;
    ribbonMesh.visible = false;
    ribbonMesh.userData._skipHighlight = true;
    nozzleGroup.add(ribbonMesh);

    tagPart(nozzleGroup, 'nozzle', { chIdx: i });
    registerPart('nozzle', nozzleGroup);
    registerPart('nozzles', nozzleGroup);
    cassetteGroup.add(nozzleGroup);

    // Stepper harness cable routed neatly along upper rear 2020 rail & right upright into its TMC2209 socket
    const drvWorldX = 310 + (-56 + i * 16);
    const cableCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(cx, 346, -24),
      new THREE.Vector3(cx, 336, -54 - i * 1.2),
      new THREE.Vector3(cx + 18, 288, -58 - i * 1.2),
      new THREE.Vector3(222, 282, -56 - i * 1.1),
      new THREE.Vector3(228, 145, -52 - i * 1.1),
      new THREE.Vector3(drvWorldX, 58, -44),
    ]);
    const cableMesh = new THREE.Mesh(new THREE.TubeGeometry(cableCurve, 28, 1.6, 8, false), mats.cableBlack);
    tagPart(cableMesh, 'cables', { chIdx: i });
    registerPart('cables', cableMesh);
    machineRoot.add(cableMesh);

    cassettes.push({
      index: i,
      label: chLabel,
      group: cassetteGroup,
      rodsGroup,
      cradleGroup,
      topBlockGroup,
      thrustGroup,
      thrustLower,
      thrustUpper,
      endstopGroup,
      esLedMat,
      couplerGroup,
      motorGroup,
      screwGroup,
      carriageGroup,
      syringeGroup,
      paintCol,
      paintMat,
      stopperGroup,
      nozzleGroup,
      capGroup,
      ribbonMesh,
      ribbonMat,
      cableCurve,
    });
  }

  // =========================================================================
  // 3. CLIP-IN 4–6 mm WAITING PALETTE TRAY + LIVE 3D GLOSSY PAINT MOUNDS
  // =========================================================================
  const trayGroup = new THREE.Group();
  trayGroup.position.set(0, 0, 12);
  machineRoot.add(trayGroup);

  const trayBase = new THREE.Mesh(new THREE.BoxGeometry(395, 44, 96), mats.petg);
  trayBase.position.set(0, 22, 0);
  trayBase.castShadow = true;
  trayBase.receiveShadow = true;
  trayGroup.add(trayBase);

  // Front ergonomic finger pull handle
  const trayHandle = new THREE.Mesh(new THREE.BoxGeometry(88, 10, 12), mats.petgLight);
  trayHandle.position.set(0, 24, 52);
  trayGroup.add(trayHandle);

  // Neutral mid-grey (#777777) glass/paper palette plate sitting 5 mm below the nozzle tips (y=46..48, tips at y=59!)
  const palettePlate = new THREE.Mesh(new THREE.BoxGeometry(378, 3.5, 84), mats.paletteMidGrey);
  palettePlate.position.set(0, 45.8, 0);
  palettePlate.receiveShadow = true;
  trayGroup.add(palettePlate);

  // 4 stainless corner retainer clips
  [[-184, -38], [184, -38], [-184, 38], [184, 38]].forEach(([px, pz]) => {
    const clip = new THREE.Mesh(new THREE.BoxGeometry(10, 4, 8), mats.chrome);
    clip.position.set(px, 47.6, pz);
    trayGroup.add(clip);
  });

  // 6 dynamic 3D glossy oil-paint mounds (one per nozzle position, scaled by deposited volume!)
  const trayBlobs = [];
  for (let i = 0; i < 6; i++) {
    const bMat = new THREE.MeshStandardMaterial({ color: 0xd49574, roughness: 0.14, metalness: 0.03 });
    const bMesh = new THREE.Mesh(new THREE.SphereGeometry(12, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.55), bMat);
    bMesh.scale.set(1, 0.52, 1);
    bMesh.position.set(channelXs[i], 47.4, -12);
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
  // 4. DIGITAL 0.01 g POCKET CALIBRATION SCALE (Front-Left Studio Bench)
  // =========================================================================
  const scaleGroup = new THREE.Group();
  scaleGroup.position.set(-285, 0, 55);
  machineRoot.add(scaleGroup);

  const scaleBody = new THREE.Mesh(new THREE.BoxGeometry(74, 16, 108), mats.steelDark);
  scaleBody.position.y = 8;
  scaleBody.castShadow = true;
  scaleGroup.add(scaleBody);

  const scalePan = new THREE.Mesh(new THREE.BoxGeometry(62, 3, 62), mats.alu);
  scalePan.position.set(0, 17.5, -14);
  scaleGroup.add(scalePan);

  let lastScaleLcdKey = '';
  const scaleLcdMat = new THREE.MeshBasicMaterial({ map: makeScaleLcdTexture('0.00 g', '0.01g TARE') });
  const scaleLcd = new THREE.Mesh(new THREE.PlaneGeometry(54, 24), scaleLcdMat);
  scaleLcd.rotation.x = -Math.PI / 2;
  scaleLcd.position.set(0, 16.3, 35);
  scaleGroup.add(scaleLcd);

  tagPart(scaleGroup, 'scale');
  registerPart('scale', scaleGroup);
  anchors.set('scale', scalePan);

  // =========================================================================
  // 5. PHYSICAL STOP6 ILLUMINATED ARM BUTTON (Front-Right Frame Foot)
  // =========================================================================
  const stop6Group = new THREE.Group();
  stop6Group.position.set(210, 20, 92);
  machineRoot.add(stop6Group);

  const pod = new THREE.Mesh(new THREE.BoxGeometry(28, 16, 28), mats.petg);
  pod.position.y = 8;
  const bezel = new THREE.Mesh(new THREE.CylinderGeometry(10.5, 11.5, 4, 24), mats.chrome);
  bezel.position.y = 17;
  const stop6LedMat = new THREE.MeshStandardMaterial({
    color: 0x10b981,
    emissive: 0x10b981,
    emissiveIntensity: 0.9,
    roughness: 0.25,
  });
  const stop6Cap = new THREE.Mesh(new THREE.CylinderGeometry(8.5, 8.5, 5, 24), stop6LedMat);
  stop6Cap.position.y = 20;
  stop6Group.add(pod, bezel, stop6Cap);
  tagPart(stop6Group, 'stop6');
  registerPart('stop6', stop6Group);
  anchors.set('stop6', stop6Cap);

  // =========================================================================
  // 6. ANGLED ELECTRONICS BAY: BIGTREETECH MANTA M8P + CB1 + WI-FI WHIP + 24V BRICK
  // =========================================================================
  const electronicsRoot = new THREE.Group();
  electronicsRoot.position.set(310, 0, -15);
  machineRoot.add(electronicsRoot);

  // Angled PETG mounting cradle + Manta M8P PCB
  const boardGroup = new THREE.Group();
  boardGroup.position.set(0, 46, 0);
  boardGroup.rotation.x = 0.34; // tilted cleanly toward the viewer!
  electronicsRoot.add(boardGroup);

  const boardStand = new THREE.Mesh(new THREE.BoxGeometry(156, 12, 98), mats.petg);
  boardStand.position.y = -8;
  boardStand.castShadow = true;
  boardGroup.add(boardStand);

  const pcbMesh = new THREE.Mesh(new THREE.BoxGeometry(150, 2.5, 92), mats.pcbMain);
  pcbMesh.castShadow = true;
  boardGroup.add(pcbMesh);

  // 6x Plug-In TMC2209 Stepper Drivers with Finned Blue Aluminum Heatsinks (plus 2 spare v2 sockets!)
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
      const base = new THREE.Mesh(new THREE.BoxGeometry(10.5, 3, 14), hsMat);
      hsGroup.add(base);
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

  // Snap-On CB1 Wi-Fi Linux Module + Finned Black Heatsink
  const cb1Pcb = new THREE.Mesh(new THREE.BoxGeometry(56, 3, 40), mats.steelDark);
  cb1Pcb.position.set(32, 6, 16);
  boardGroup.add(cb1Pcb);
  const cb1HsBase = new THREE.Mesh(new THREE.BoxGeometry(46, 3, 32), mats.heatsinkBlack);
  cb1HsBase.position.set(32, 9, 16);
  boardGroup.add(cb1HsBase);
  for (let f = -18; f <= 18; f += 5) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(2.2, 9, 32), mats.heatsinkBlack);
    fin.position.set(32 + f, 14, 16);
    boardGroup.add(fin);
  }

  // Green DCIN (+ / -) Screw Terminal + Yellow 15A Automotive Blade Fuse + Status LEDs
  const dcinTerm = new THREE.Mesh(new THREE.BoxGeometry(18, 10, 12), mats.termGreen);
  dcinTerm.position.set(-56, 6, 32);
  const bladeFuse = new THREE.Mesh(new THREE.BoxGeometry(15, 11, 4.5), mats.fuseYellow);
  bladeFuse.position.set(-34, 7, 32);
  const pwrLedMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 1.4 });
  const pwrLed = new THREE.Mesh(new THREE.SphereGeometry(2.2, 10, 10), pwrLedMat);
  pwrLed.position.set(-16, 4, 34);
  pwrLed.userData._skipBoardHighlight = true;
  boardGroup.add(dcinTerm, bladeFuse, pwrLed);

  tagPart(boardGroup, 'board');
  registerPart('board', boardGroup);
  anchors.set('board', pcbMesh);

  // External 2.4 GHz Whip Wi-Fi Antenna rising vertically from CB1 SMA jack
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

  // Animated 3D Wi-Fi Signal Rings around antenna tip (excluded from auto-fit bounds so camera never wobbles)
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

  // Sealed 24V 5A UK Laptop Power Brick + Female Barrel-to-Screw Adapter
  const psuGroup = new THREE.Group();
  psuGroup.position.set(-10, 0, 114);
  electronicsRoot.add(psuGroup);

  const brick = new THREE.Mesh(new THREE.BoxGeometry(106, 26, 48), mats.rubberBlack);
  brick.position.y = 13;
  brick.castShadow = true;
  const brickBand = new THREE.Mesh(new THREE.BoxGeometry(107, 3, 49), mats.steelDark);
  brickBand.position.y = 13;
  const brickLedMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 1.5 });
  const brickLed = new THREE.Mesh(new THREE.SphereGeometry(2.0, 10, 10), brickLedMat);
  brickLed.position.set(-34, 26.5, 10);
  brickLed.userData._skipHighlight = true;
  psuGroup.add(brick, brickBand, brickLed);
  tagPart(psuGroup, 'psu');
  registerPart('psu', psuGroup);
  anchors.set('psu', brick);

  // Female 5.5x2.1 mm Barrel-to-Screw Adapter + Clearly Visible Red (+24V) / Black (GND) 16AWG Wires
  const barrelGroup = new THREE.Group();
  barrelGroup.position.set(-56, 12, 72);
  electronicsRoot.add(barrelGroup);
  const barrelPlug = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, 16, 16), mats.rubberBlack);
  barrelPlug.rotation.x = Math.PI / 2;
  const barrelTerm = new THREE.Mesh(new THREE.BoxGeometry(14, 10, 11), mats.termGreen);
  barrelTerm.position.z = -12;
  barrelGroup.add(barrelPlug, barrelTerm);

  const dcLeadCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-48, 13, 92),
    new THREE.Vector3(-56, 12, 82),
  ]);
  electronicsRoot.add(new THREE.Mesh(new THREE.TubeGeometry(dcLeadCurve, 10, 2.4, 8, false), mats.cableBlack));

  const redWireCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-52, 13, 56),
    new THREE.Vector3(-52, 34, 52),
    new THREE.Vector3(-52, 46, 38),
    new THREE.Vector3(-52, 42, 31),
  ]);
  const blkWireCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-60, 13, 56),
    new THREE.Vector3(-60, 32, 52),
    new THREE.Vector3(-60, 44, 38),
    new THREE.Vector3(-60, 42, 31),
  ]);
  const redWire = new THREE.Mesh(new THREE.TubeGeometry(redWireCurve, 18, 1.8, 8, false), mats.wireRed);
  const blkWire = new THREE.Mesh(new THREE.TubeGeometry(blkWireCurve, 18, 1.8, 8, false), mats.cableBlack);
  redWire.userData._skipHighlight = true;
  blkWire.userData._skipHighlight = true;
  electronicsRoot.add(redWire, blkWire);
  tagPart(barrelGroup, 'barrel');
  registerPart('barrel', barrelGroup);
  anchors.set('barrel', barrelTerm);

  // Glowing 3D Energy / Data Pulse Spheres (travel along cables during power/dispense!)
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
  // INTERACTIVE CAMERA (AUTO-FIT BOUNDING BOX — NEVER CUTS OFF!)
  // =========================================================================
  const viewState = {
    mode: 'bench', // 'bench' | 'assembly' | 'troubleshoot'
    cameraPreset: 'whole', // 'whole' | 'cassette' | 'electronics'
    stageId: null, // active bench/step stage ('wifi','power','priming','extruding','dwelling','retracting','waiting')
    activeChannelIdx: 0,
    assemblyStepIdx: 0,
    explode: 0.0,
    faultId: 'forgotten_cap',
    selectedPart: null,
    yaw: Math.PI * 0.22, // Classic 40° isometric azimuth
    pitch: Math.PI * 0.175, // Classic ~31.5° isometric elevation
    zoom: 1.0,
  };

  // Smooth interpolated camera state
  const camAnim = {
    target: new THREE.Vector3(60, 165, 10),
    desiredTarget: new THREE.Vector3(60, 165, 10),
    halfW: 440,
    desiredHalfW: 440,
    yaw: viewState.yaw,
    pitch: viewState.pitch,
    zoom: 1.0,
  };

  function getFocusObject() {
    if (viewState.cameraPreset === 'cassette') {
      return cassettes[viewState.activeChannelIdx]?.group || cassettes[0].group;
    }
    if (viewState.cameraPreset === 'electronics') {
      return electronicsRoot;
    }
    return machineRoot;
  }

  function computeStaticBounds(root) {
    const box = new THREE.Box3();
    const meshBox = new THREE.Box3();
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (obj.userData?._ignoreBounds) return;
      if (!obj.isMesh || !obj.geometry) return;
      if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
      meshBox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
      box.union(meshBox);
    });
    return box;
  }

  const fitProbe = new THREE.OrthographicCamera(-1, 1, 1, -1, -2000, 3000);

  function computeAutoFit() {
    const targetObj = getFocusObject();
    const box = computeStaticBounds(targetObj);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());

    // Measure exact projected extents from an isolated probe camera (never mutating live camera!)
    const dist = 900;
    const dir = new THREE.Vector3(
      Math.cos(viewState.pitch) * Math.sin(viewState.yaw),
      Math.sin(viewState.pitch),
      Math.cos(viewState.pitch) * Math.cos(viewState.yaw)
    );
    fitProbe.position.copy(center).addScaledVector(dir, dist);
    fitProbe.lookAt(center);
    fitProbe.updateMatrixWorld(true);

    const inv = fitProbe.matrixWorldInverse;
    const corners = [
      new THREE.Vector3(box.min.x, box.min.y, box.min.z),
      new THREE.Vector3(box.min.x, box.min.y, box.max.z),
      new THREE.Vector3(box.min.x, box.max.y, box.min.z),
      new THREE.Vector3(box.min.x, box.max.y, box.max.z),
      new THREE.Vector3(box.max.x, box.min.y, box.min.z),
      new THREE.Vector3(box.max.x, box.min.y, box.max.z),
      new THREE.Vector3(box.max.x, box.max.y, box.min.z),
      new THREE.Vector3(box.max.x, box.max.y, box.max.z),
    ];

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    corners.forEach((pt) => {
      pt.applyMatrix4(inv);
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    });

    const cw = container.clientWidth || 760;
    const ch = container.clientHeight || 480;
    const aspect = cw / Math.max(ch, 1);
    const pad = 1.12; // Guaranteed breathing room on all 4 sides including Wi-Fi rings
    const needHalfW = ((maxX - minX) * 0.5) * pad;
    const needHalfH = ((maxY - minY) * 0.5) * pad;

    camAnim.desiredTarget.copy(center);
    camAnim.desiredHalfW = Math.max(needHalfW, needHalfH * aspect);
  }

  // Drag-to-orbit + scroll-to-zoom + click raycast part inspector
  let dragging = false;
  let movedPx = 0;
  let lastX = 0;
  let lastY = 0;
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  const onPointerDown = (e) => {
    dragging = true;
    movedPx = 0;
    lastX = e.clientX;
    lastY = e.clientY;
    renderer.domElement.style.cursor = 'grabbing';
  };

  const onPointerMove = (e) => {
    if (dragging) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      movedPx += Math.hypot(dx, dy);
      lastX = e.clientX;
      lastY = e.clientY;
      viewState.yaw -= dx * 0.007;
      viewState.pitch = Math.max(0.08, Math.min(1.25, viewState.pitch + dy * 0.006));
      computeAutoFit();
    }
  };

  const onPointerUp = (e) => {
    if (!dragging) return;
    dragging = false;
    renderer.domElement.style.cursor = 'grab';
    if (movedPx < 6) {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(machineRoot.children, true);
      const hit = hits.find((h) => h.object.userData?.partId);
      if (hit) {
        viewState.selectedPart = hit.object.userData.partId;
        if (hit.object.userData.chIdx != null) {
          viewState.activeChannelIdx = hit.object.userData.chIdx;
        }
        if (onSelect) onSelect({ partId: viewState.selectedPart, chIdx: hit.object.userData.chIdx });
      }
    }
  };

  const onWheel = (e) => {
    e.preventDefault();
    viewState.zoom = Math.max(0.7, Math.min(2.8, viewState.zoom * (e.deltaY > 0 ? 0.92 : 1.09)));
  };

  renderer.domElement.style.cursor = 'grab';
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

  // Emissive highlight tracking
  const highlightedMeshes = [];
  function clearHighlights() {
    while (highlightedMeshes.length) {
      const { mat, origEmissive, origIntensity } = highlightedMeshes.pop();
      mat.emissive.setHex(origEmissive);
      mat.emissiveIntensity = origIntensity;
    }
  }

  function applyHighlightToPart(partId, hexColor, intensity, onlyChIdx = null) {
    const objs = partGroups.get(partId) || [];
    objs.forEach((root) => {
      root.traverse((child) => {
        if (!child.isMesh || !child.material || !child.material.emissive) return;
        if (child.userData._skipHighlight) return;
        if (onlyChIdx != null && child.userData.chIdx != null && child.userData.chIdx !== onlyChIdx) return;
        if (partId === 'board' && child.userData._skipBoardHighlight) return;
        // Clone shared materials lazily once per mesh when highlighting if needed
        if (!child.userData._ownMat) {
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
    const h = container.clientHeight || 480;
    return {
      x: (v.x * 0.5 + 0.5) * w,
      y: (-v.y * 0.5 + 0.5) * h,
      visible: v.z >= -1 && v.z <= 1,
    };
  }

  function renderCallouts(callouts) {
    const w = container.clientWidth || 760;
    const h = container.clientHeight || 480;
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

  // Main 60fps animation loop
  let running = false;
  let rafId = null;
  let t0 = performance.now();
  let lastOverlayUpdate = 0;
  let lastCw = width;
  let lastCh = height;

  function tick(now) {
    if (!running) return;
    const t = (now - t0) / 1000;
    const live = getLiveState ? getLiveState() : {};
    const channels = live.channels || [];
    const cfg = live.config || {};
    const ex = viewState.mode === 'assembly' ? viewState.explode : 0;

    // Resize ONLY when integer container dimensions actually change (avoids fractional-DPR resize loops!)
    const cw = container.clientWidth || 760;
    const ch = container.clientHeight || 480;
    if (cw !== lastCw || ch !== lastCh) {
      lastCw = cw;
      lastCh = ch;
      renderer.setSize(cw, ch, false);
      computeAutoFit();
    }

    // Smoothly interpolate camera framing
    camAnim.target.lerp(camAnim.desiredTarget, 0.14);
    camAnim.halfW += (camAnim.desiredHalfW - camAnim.halfW) * 0.14;
    camAnim.yaw += (viewState.yaw - camAnim.yaw) * 0.18;
    camAnim.pitch += (viewState.pitch - camAnim.pitch) * 0.18;
    camAnim.zoom += (viewState.zoom - camAnim.zoom) * 0.18;

    const aspect = cw / Math.max(ch, 1);
    const hw = camAnim.halfW / camAnim.zoom;
    const hh = hw / aspect;
    camera.left = -hw;
    camera.right = hw;
    camera.top = hh;
    camera.bottom = -hh;
    camera.updateProjectionMatrix();

    const dir = new THREE.Vector3(
      Math.cos(camAnim.pitch) * Math.sin(camAnim.yaw),
      Math.sin(camAnim.pitch),
      Math.cos(camAnim.pitch) * Math.cos(camAnim.yaw)
    );
    camera.position.copy(camAnim.target).addScaledVector(dir, 900);
    camera.lookAt(camAnim.target);

    // Update live 0.01 g pocket scale LCD texture if reading changed
    const scaleKey = `${cfg.last_scale_reading_g ?? '0.00'}|${cfg.last_scale_channel_label ?? ''}`;
    if (scaleKey !== lastScaleLcdKey) {
      lastScaleLcdKey = scaleKey;
      const gTxt = cfg.last_scale_reading_g != null ? `${Number(cfg.last_scale_reading_g).toFixed(2)} g` : '0.00 g';
      scaleLcdMat.map?.dispose();
      scaleLcdMat.map = makeScaleLcdTexture(gTxt, cfg.last_scale_channel_label ? `SHOT: ${cfg.last_scale_channel_label}` : '0.01g TARE');
      scaleLcdMat.needsUpdate = true;
    }

    // Update STOP6 Arm push-button glow & physical depression
    const isArmed = cfg.shed_armed_state === 'armed';
    stop6Cap.position.y = isArmed ? 18.6 : 20.5;
    stop6LedMat.color.setHex(isArmed ? 0x10b981 : cfg.shed_armed_state === 'fault' ? 0xf43f5e : 0x52525b);
    stop6LedMat.emissive.setHex(isArmed ? 0x10b981 : cfg.shed_armed_state === 'fault' ? 0xf43f5e : 0x000000);
    stop6LedMat.emissiveIntensity = isArmed ? 1.1 : cfg.shed_armed_state === 'fault' ? 1.2 : 0.0;

    // Update Wi-Fi antenna rings
    const wifiUp = cfg.wifi_online !== false;
    wifiRings.forEach((wr, idx) => {
      const f = (t * 0.9 + idx / 3) % 1;
      const sc = 0.6 + f * 2.8;
      wr.mesh.scale.set(sc, sc, 1);
      wr.mesh.position.y = 95 + f * 26;
      wr.mat.color.setHex(wifiUp ? (viewState.stageId === 'wifi' ? 0x38bdf8 : 0x34d399) : 0xf43f5e);
      wr.mat.opacity = wifiUp ? (1 - f) * 0.78 : (Math.sin(t * 9) > 0 ? 0.75 : 0.1);
    });

    // Waiting Palette Tray position (slides gently forward when collecting or exploded)
    const traySlide = viewState.stageId === 'waiting' ? 14 * Math.sin(t * 2) + 16 : ex * 45;
    trayGroup.position.z = 12 + traySlide;

    // Update each of the 6 Syringe Cassettes from live state + exploded offsets + active process stage!
    const blobs = cfg.palette_blobs || [];
    const callouts = [];

    cassettes.forEach((c, i) => {
      const ch = channels[i] || { remaining_pct: 80, phase: 'idle', cap_installed: false, homed: true, pigment: { display_hex: '#d49574' } };
      const hex = ch.pigment?.display_hex || '#d49574';
      const isActiveBenchCh = i === viewState.activeChannelIdx && viewState.stageId;
      const effectivePhase = ch.phase && ch.phase !== 'idle' ? ch.phase : (isActiveBenchCh ? viewState.stageId : 'idle');

      // Exploded-view smooth mechanical separation along true assembly axes
      c.motorGroup.position.y = 336 + ex * 68;
      c.couplerGroup.position.y = 316 + ex * 22;
      c.thrustUpper.position.y = 11.5 + ex * 15;
      c.thrustLower.position.y = -11.5 - ex * 13;
      c.topBlockGroup.position.y = 285 + ex * 6;
      c.nozzleGroup.position.y = 90 - ex * 22;
      c.cradleGroup.position.z = ex * 16;
      c.syringeGroup.position.z = ex * 16;
      c.nozzleGroup.position.z = ex * 16;

      // Paint fill level & stopper/carriage travel
      const baseFill = Math.max(0.08, Math.min(0.95, (ch.remaining_pct ?? 80) / 100));
      const animDrop = effectivePhase === 'extruding' ? 0.12 * ((Math.sin(t * 3.0) + 1) / 2) : 0;
      const retractLift = effectivePhase === 'retracting' ? 0.045 * ((Math.sin(t * 5.0) + 1) / 2) : 0;
      const fillFrac = Math.max(0.08, Math.min(0.96, baseFill - animDrop + retractLift));
      const paintHeight = 76 * fillFrac;

      c.paintMat.color.set(hex);
      c.paintCol.scale.y = paintHeight;
      c.paintCol.position.y = -6 + paintHeight / 2;
      c.stopperGroup.position.y = -6 + paintHeight;
      c.carriageGroup.position.y = 105 + (-6 + paintHeight + 72) + ex * 12;

      // Spin leadscrew & plum coupler during active motor phases
      if (effectivePhase === 'priming' || effectivePhase === 'extruding') {
        c.screwGroup.rotation.y = t * 5.5;
        c.couplerGroup.rotation.y = t * 5.5;
      } else if (effectivePhase === 'retracting') {
        c.screwGroup.rotation.y = -t * 8.5;
        c.couplerGroup.rotation.y = -t * 8.5;
      }

      // Red endstop LED glows bright when homed or near top
      c.esLedMat.emissiveIntensity = ch.homed || fillFrac > 0.9 ? 1.5 : 0.15;

      // Red twist-on sealing cap visibility
      const showCap = Boolean(ch.cap_installed) || (viewState.mode === 'troubleshoot' && viewState.faultId === 'forgotten_cap' && i === viewState.activeChannelIdx);
      c.capGroup.visible = showCap;
      if (showCap) {
        c.capGroup.rotation.y = t * 0.6;
      }

      // Live extruded ribbon & 3D glossy oil-paint mound on waiting tray
      c.ribbonMat.color.set(hex);
      c.ribbonMesh.visible = effectivePhase === 'extruding' && !showCap;

      const chBlobs = blobs.filter((b) => Number(b.position) === i + 1);
      const blobEntry = trayBlobs[i];
      if (chBlobs.length > 0 || (effectivePhase === 'extruding' && !showCap)) {
        const vol = chBlobs.reduce((acc, b) => acc + Number(b.volume_ml || 0), 0) || 0.35;
        const sc = Math.max(0.55, Math.min(1.65, 0.55 + vol * 0.7));
        blobEntry.mat.color.set(hex);
        blobEntry.mesh.scale.set(sc, sc * 0.52, sc);
        blobEntry.mesh.visible = true;
      } else {
        blobEntry.mesh.visible = false;
      }

      // TMC2209 driver heatsink colour reflects active / faulted channel right on the Manta M8P!
      const drv = driverHeatsinks[i];
      if (drv) {
        if (ch.phase === 'fault' || (showCap && ch.phase !== 'idle')) {
          drv.mat.color.setHex(0xe11d48);
          drv.mat.emissive.setHex(0xe11d48);
          drv.mat.emissiveIntensity = 0.5 + 0.5 * Math.sin(t * 9);
        } else if (effectivePhase !== 'idle' && effectivePhase !== 'waiting') {
          drv.mat.color.setHex(0x38bdf8);
          drv.mat.emissive.setHex(0x0ea5e9);
          drv.mat.emissiveIntensity = 0.7;
        } else {
          drv.mat.color.setHex(0x2563eb);
          drv.mat.emissive.setHex(0x000000);
          drv.mat.emissiveIntensity = 0;
        }
      }

      // Live cap / fault callouts directly on the physical nozzle!
      if (ch.phase === 'fault') {
        const wp = new THREE.Vector3();
        c.nozzleGroup.getWorldPosition(wp);
        wp.y -= 24;
        callouts.push({ worldPos: wp, kind: 'err', label: `${c.label}: StallGuard Cap/Clog Fault` });
      } else if (ch.cap_installed && viewState.mode !== 'assembly') {
        const wp = new THREE.Vector3();
        c.nozzleGroup.getWorldPosition(wp);
        wp.y -= 26;
        callouts.push({ worldPos: wp, kind: 'warn', label: `${c.label}: Cap On` });
      } else if (
        viewState.mode !== 'assembly' &&
        (effectivePhase === 'priming' || effectivePhase === 'extruding' || effectivePhase === 'dwelling' || effectivePhase === 'retracting')
      ) {
        const wp = new THREE.Vector3();
        c.carriageGroup.getWorldPosition(wp);
        const tagText = {
          priming: `${c.label}: Priming (+0.8 mm)`,
          extruding: `${c.label}: Extruding onto Tray`,
          dwelling: `${c.label}: Viscous Dwell`,
          retracting: `${c.label}: Anti-Ooze Retract (−0.8 mm)`,
        }[effectivePhase];
        callouts.push({ worldPos: wp, kind: 'info', label: tagText });
      }
    });

    // Animated power / signal pulses along the 3D cable loom
    const showPulse = viewState.stageId === 'power' || viewState.stageId === 'priming' || viewState.stageId === 'extruding' || cfg.shed_armed_state === 'dispensing';
    const activeCurve = cassettes[viewState.activeChannelIdx]?.cableCurve || cassettes[0].cableCurve;
    pulseSpheres.forEach((ps, idx) => {
      ps.mesh.visible = showPulse;
      if (showPulse) {
        const f = 1.0 - ((t * 0.75 + idx / pulseSpheres.length) % 1); // flows from Manta M8P up to NEMA 17!
        ps.mesh.position.copy(activeCurve.getPointAt(f));
        ps.mat.color.setHex(viewState.stageId === 'power' ? 0xf59e0b : 0x38bdf8);
      }
    });

    // Part Emissive Highlighting (Step Focus / Assembly / Troubleshooting / Selected Part)
    clearHighlights();
    const pulseAmt = 0.45 + 0.35 * Math.sin(t * 7);

    if (viewState.mode === 'assembly') {
      const st = ASSEMBLY_STEPS[viewState.assemblyStepIdx];
      const filterCh = viewState.cameraPreset === 'cassette' ? viewState.activeChannelIdx : null;
      (st?.highlight || []).forEach((pid) => applyHighlightToPart(pid, 0xd49574, 0.42, filterCh));
    } else if (viewState.mode === 'troubleshoot') {
      const f = FAULT_SCENARIOS.find((x) => x.id === viewState.faultId);
      if (f) {
        const cHex = f.severity === 'error' ? 0xf43f5e : 0xf59e0b;
        const list = viewState.cameraPreset === 'whole' ? f.wholeParts : f.parts;
        list.forEach((pid) => applyHighlightToPart(pid, cHex, pulseAmt, viewState.activeChannelIdx));
        // Add crisp fault callout on primary faulty component (skip if live per-channel fault pin already shown)
        const hasLiveFaultPin = callouts.some((c) => c.kind === 'err');
        if (!hasLiveFaultPin) {
          const primary = list[0];
          const partsList = partGroups.get(primary) || [];
          const anchorObj = anchors.get(primary) || partsList[viewState.activeChannelIdx] || partsList[0];
          if (anchorObj) {
            const wp = new THREE.Vector3();
            anchorObj.getWorldPosition(wp);
            callouts.push({ worldPos: wp, kind: f.severity === 'error' ? 'err' : 'warn', label: f.title });
          }
        }
      }
    } else if (viewState.stageId) {
      const st = BENCH_PROCESS_STAGES.find((s) => s.id === viewState.stageId);
      (st?.focusParts || []).forEach((pid) => applyHighlightToPart(pid, 0x38bdf8, 0.24, viewState.activeChannelIdx));
    }

    if (!wifiUp) {
      applyHighlightToPart('antenna', 0xf43f5e, pulseAmt);
      const wp = new THREE.Vector3();
      anchors.get('antenna').getWorldPosition(wp);
      callouts.push({ worldPos: wp, kind: 'err', label: 'Shed Wi-Fi Offline' });
    }

    if (viewState.selectedPart) {
      applyHighlightToPart(viewState.selectedPart, 0xd49574, 0.28);
    }

    renderer.render(scene, camera);

    // Update HTML callouts at ~15fps to keep DOM overhead negligible
    if (now - lastOverlayUpdate > 65) {
      lastOverlayUpdate = now;
      renderCallouts(callouts);
    }

    rafId = requestAnimationFrame(tick);
  }

  computeAutoFit();
  // Snap immediately on first mount so there's zero initial fly-in clipping
  camAnim.target.copy(camAnim.desiredTarget);
  camAnim.halfW = camAnim.desiredHalfW;

  return {
    state: viewState,
    start() {
      if (running) return;
      running = true;
      t0 = performance.now();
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
      viewState.pitch = Math.PI * 0.175;
      viewState.zoom = 1.0;
      computeAutoFit();
    },
    zoomBy(factor) {
      viewState.zoom = Math.max(0.7, Math.min(2.8, viewState.zoom * factor));
    },
    sync(opts = {}) {
      Object.assign(viewState, opts);
      computeAutoFit();
    },
  };
}
