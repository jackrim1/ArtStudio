/**
 * Paint Mixer tab controller for Art Studio (artstudio.cloud).
 * Zero-build ES module reusing ./color.js OKLCH math + FastAPI /api/mixer/* backend
 * + Three.js CAD Isometric 3D machine (./mixerIsometric.js) unified with the Virtual Shed Bench.
 */

import { hexToOklch, oklchToHex } from './color.js';
import {
  ASSEMBLY_STEPS,
  BENCH_PROCESS_STAGES,
  FAULT_SCENARIOS,
  PART_CATALOG,
  V1_DESIGN_CHECKS,
  V1_PLUNGER_CYCLE_STAGES,
  createIsometricBlueprintRenderer,
} from './mixerIsometric.js';
import {
  OPT3_ANIM_STAGES,
  OPT3_ASSEMBLY_STEPS,
  OPT3_LIMITATIONS,
  OPT3_PART_CATALOG,
  createOption3CarouselRenderer,
} from './mixerOption3Carousel.js';
import * as api from './api.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function nowHms() {
  return new Date().toTimeString().slice(0, 8);
}

export function createPaintMixerController({ mountEl, onJobStateChange } = {}) {
  const mState = {
    initialized: false,
    authenticated: false,
    subTab: 'studio', // 'studio' | 'simulator' | 'rack' | 'calibration' | 'recipes'
    calTab: 'gravimetric', // 'gravimetric' | 'tinting' | 'spectral'
    targetHex: '#C89275',
    volumeMl: 1.0,
    illuminant: 'D65',
    recipe: null,
    activeSession: null,
    banner: null,
    freshToken: null,
    config: null,
    pigments: [],
    channels: [],
    sessions: [],
    calibrations: [],
    selectedCalChannelId: null,
    previewTimer: null,
    agentPollTimer: null,
    dispensingLocal: false,
    abortLocal: false,
    samplerImage: null,
    samplerAperture: 5,

    // Unified Virtual Shed Bench + 3D Isometric CAD & Plunger-Drive Lab (v1)
    isoMode: 'bench', // 'bench' | 'design' | 'assembly' | 'troubleshoot'
    isoCamera: 'whole', // 'whole' | 'plunger' | 'thrust' | 'nozzle' | 'cassette' | 'electronics'
    isoChannelIdx: 0,
    isoDesignCheckId: 'offset_moment',
    isoAssemblyStep: 0,
    isoExplode: 0.0,
    isoFaultId: 'forgotten_cap',
    isoSelectedPart: null,
    isoCutaway: false,
    isoLatchesOpen: false,
    isoSlopTest: false,
    isoShowA1Plate: false,
    isoCyclePlaying: false,
    isoCycleStageIdx: 0,
    isoManualStrokeMm: null,
    isoLiveStrokeMm: 26.0,
    isoLiveMaxStrokeMm: 75.6,
    isoLiveRemainingMl: 19.5,
    isoLiveScrewTurns: 13.0,
    isoLivePlayMm: 0.08,

    // Interactive Step-Through Runner on Virtual Shed Bench
    benchRunMode: 'step', // 'step' | 'continuous'
    stepQueue: [], // [{ stageId, channelId?, channelIdx?, item?, label, camera }]
    stepCursor: -1,
    stepAutoFollowCam: true,
    stepWifiDroppedMidway: false,

    // Option 3 Alternative View (1-Syringe Captive-Screw Carousel 3D Concept)
    opt3Mode: 'animate', // 'animate' | 'limitations' | 'assembly'
    opt3Camera: 'whole', // 'whole' | 'clutch' | 'bearing' | 'dropzone'
    opt3Playing: true,
    opt3StageIdx: 0,
    opt3TipOnTip: false,
    opt3ShowGhosts: false,
    opt3ShowA1Plate: false,
    opt3CapInstalled: false,
    opt3ManualDrumDeg: null,
    opt3ManualClutchMm: null,
    opt3LimitationId: 'tip_on_tip',
    opt3AssemblyStep: 0,
    opt3Explode: 0.0,
    opt3SelectedPart: null,
    opt3LiveDrumDeg: 0,
    opt3LiveClutchMm: 0,
    opt3LiveSpringMm: 0,
  };

  let isoRenderer = null;
  let isoHostEl = null;
  let opt3Renderer = null;
  let opt3HostEl = null;
  let agentPollInFlight = false;
  let wasServerDispensing = false;

  function setBanner(kind, text) {
    mState.banner = text ? { kind, text } : null;
  }

  function pushLocalWireLog(dir, msg) {
    if (!mState.config) return;
    mState.config.wire_log = [...(mState.config.wire_log || []), { ts: nowHms(), dir, msg }].slice(-60);
  }

  function applyStatePayload(data) {
    if (!data) return;
    mState.authenticated = Boolean(data.authenticated);
    mState.config = data.config;
    mState.pigments = data.pigments || [];
    mState.channels = data.channels || [];
    mState.sessions = data.sessions || [];
    mState.calibrations = data.calibrations || [];
    if (!mState.selectedCalChannelId && mState.channels.length) {
      mState.selectedCalChannelId = mState.channels[0].id;
    }
    if (!mState.activeSession && mState.sessions.length) {
      mState.activeSession = mState.sessions[0];
    } else if (mState.activeSession) {
      const match = mState.sessions.find((s) => s.id === mState.activeSession.id);
      if (match) mState.activeSession = match;
    }
    syncAgentPolling();
  }

  function syncAgentPolling() {
    if (mState.agentPollTimer) {
      clearInterval(mState.agentPollTimer);
      mState.agentPollTimer = null;
    }
    const isDispensing = Boolean(
      mState.config?.shed_armed_state === 'dispensing' ||
        mState.activeSession?.status === 'dispensing'
    );
    const isQueuedAgent = Boolean(
      mState.config?.adapter_type === 'shed_agent' &&
        mState.activeSession?.status === 'queued_for_agent'
    );
    if (wasServerDispensing && !isDispensing && mState.authenticated) {
      const ses = mState.activeSession;
      if (ses?.status === 'faulted') {
        setBanner('err', ses.fault_message || 'Dispense faulted.');
      } else if (ses?.status === 'aborted') {
        setBanner('err', ses.fault_message || 'Dispense aborted via Emergency Stop.');
      } else if (ses?.status === 'waiting_on_palette') {
        setBanner('ok', 'Dispense complete — measured oil paint is waiting on the 4–6 mm palette tray.');
      }
      onJobStateChange?.({ active: false });
    }
    wasServerDispensing = isDispensing;

    if (mState.authenticated && (isDispensing || isQueuedAgent)) {
      const intervalMs = isDispensing ? 450 : 2000;
      mState.agentPollTimer = setInterval(async () => {
        if (agentPollInFlight) return;
        agentPollInFlight = true;
        try {
          const data = await api.fetchMixerBootstrap();
          applyStatePayload(data);
          refreshUI();
        } catch {
          // ignore transient poll hiccup
        } finally {
          agentPollInFlight = false;
        }
      }, intervalMs);
    }
  }

  async function refreshBootstrap() {
    const data = await api.fetchMixerBootstrap();
    applyStatePayload(data);
    await refreshPreview();
  }

  async function refreshPreview() {
    try {
      mState.recipe = await api.previewMixerRecipe({
        targetHex: mState.targetHex,
        volumeMl: mState.volumeMl,
        illuminant: mState.illuminant,
      });
    } catch (err) {
      setBanner('err', err.message || 'Could not solve colour recipe.');
    }
    refreshUI();
  }

  function schedulePreview(delay = 140) {
    if (mState.previewTimer) clearTimeout(mState.previewTimer);
    mState.previewTimer = setTimeout(() => refreshPreview(), delay);
  }

  // --- Step-Through Bench Process Engine (Drives Both Bench Controls & 3D Isometric Model!) ---

  function buildBenchStepQueue() {
    const items = (mState.recipe?.items || []).filter((it) => Number(it.volume_ml) > 0);
    const steps = [
      { stageId: 'wifi', label: '1. Receive Wi-Fi Command', camera: 'electronics', channelIdx: 0 },
      { stageId: 'power', label: '2. Energize 24V & TMC2209', camera: 'electronics', channelIdx: 0 },
    ];
    let n = 3;
    items.forEach((it) => {
      const chIdx = Math.max(0, mState.channels.findIndex((c) => c.id === it.channel_id));
      const chObj = mState.channels[chIdx];
      steps.push({
        stageId: 'priming',
        label: `${n++}. ${it.channel_label} Prime (+${Number(chObj?.prime_mm ?? 0.45).toFixed(2)} mm)`,
        camera: 'cassette',
        channelId: it.channel_id,
        channelIdx: chIdx,
        item: it,
      });
      steps.push({
        stageId: 'extruding',
        label: `${n++}. ${it.channel_label} Extrude (${Number(it.volume_ml).toFixed(2)} mL)`,
        camera: 'cassette',
        channelId: it.channel_id,
        channelIdx: chIdx,
        item: it,
      });
      steps.push({
        stageId: 'dwelling',
        label: `${n++}. ${it.channel_label} Dwell (450 ms)`,
        camera: 'cassette',
        channelId: it.channel_id,
        channelIdx: chIdx,
        item: it,
      });
      steps.push({
        stageId: 'retracting',
        label: `${n++}. ${it.channel_label} Anti-Ooze Retract`,
        camera: 'cassette',
        channelId: it.channel_id,
        channelIdx: chIdx,
        item: it,
      });
    });
    steps.push({ stageId: 'waiting', label: `${n}. Waiting on Palette Tray`, camera: 'whole', channelIdx: 0 });
    return steps;
  }

  function clearChannelPhases() {
    mState.channels.forEach((c) => {
      if (c.phase !== 'fault') c.phase = 'idle';
    });
  }

  function startBenchStepThrough() {
    const cfg = mState.config;
    if (!cfg.wifi_online) {
      setBanner('err', 'Shed Wi-Fi is OFFLINE! Look at the flashing red antenna on the 3D machine — click Restore Wi-Fi to run.');
      mState.isoMode = 'troubleshoot';
      mState.isoFaultId = 'wifi_drop';
      mState.isoCamera = 'electronics';
      syncIsoState();
      refreshUI();
      return;
    }
    if (cfg.shed_armed_state !== 'armed') {
      setBanner('warn', `Shed is currently "${cfg.shed_armed_state}". Press the green STOP6 Arm Button on the bench first.`);
      refreshUI();
      return;
    }
    if (!mState.recipe?.items?.length) {
      setBanner('warn', 'No active channels in the current colour recipe.');
      refreshUI();
      return;
    }

    mState.isoMode = 'bench';
    mState.stepQueue = buildBenchStepQueue();
    mState.stepCursor = -1;
    mState.stepWifiDroppedMidway = false;
    mState.channels.forEach((c) => {
      c.phase = 'idle';
    });
    cfg.shed_armed_state = 'dispensing';
    setBanner('ok', `Step-Through started for ${mState.recipe.target_hex} (${mState.recipe.requested_volume_ml} mL). Click "Next Step →" to walk every physical phase.`);
    advanceBenchStep();
  }

  function advanceBenchStep() {
    if (!mState.stepQueue.length) {
      startBenchStepThrough();
      return;
    }
    const nextIdx = mState.stepCursor + 1;
    if (nextIdx >= mState.stepQueue.length) {
      mState.stepCursor = -1;
      mState.stepQueue = [];
      clearChannelPhases();
      syncIsoState();
      refreshUI();
      return;
    }

    const step = mState.stepQueue[nextIdx];
    const cfg = mState.config;
    clearChannelPhases();

    // Check Wi-Fi online during initial command stage
    if (step.stageId === 'wifi' && !cfg.wifi_online) {
      setBanner('err', 'Wi-Fi offline — shed antenna cannot receive the command!');
      mState.isoMode = 'troubleshoot';
      mState.isoFaultId = 'wifi_drop';
      mState.isoCamera = 'electronics';
      syncIsoState();
      refreshUI();
      return;
    }

    mState.stepCursor = nextIdx;
    mState.isoChannelIdx = step.channelIdx ?? 0;
    if (mState.stepAutoFollowCam) {
      mState.isoCamera = step.camera;
    }

    const ch = step.channelId ? mState.channels.find((c) => c.id === step.channelId) : null;

    if (step.stageId === 'wifi') {
      pushLocalWireLog('TX', `HTTPS -> CB1: DISPENSE_JOB target=${mState.recipe.target_hex} vol=${mState.recipe.requested_volume_ml}mL`);
    } else if (step.stageId === 'power') {
      pushLocalWireLog('TX', 'Manta M8P: 24V DCIN OK -> TMC2209 UART run_current=0.90A');
    } else if (ch && step.stageId === 'priming') {
      ch.phase = 'priming';
      pushLocalWireLog('TX', `DISPENSE_CHANNEL ${ch.label} PRIME_MM=${ch.prime_mm}`);
      // Live forgotten-cap StallGuard fault right during step-through!
      if (ch.cap_installed) {
        ch.phase = 'fault';
        cfg.shed_armed_state = 'fault';
        const msg = `StallGuard Fault on ${ch.label}: Forgotten crimson tip cap blocked extrusion! Pressure relieved.`;
        pushLocalWireLog('ERR', msg);
        setBanner('err', msg);
        mState.stepQueue = [];
        mState.stepCursor = -1;
        mState.isoMode = 'troubleshoot';
        mState.isoFaultId = 'forgotten_cap';
        mState.isoCamera = 'cassette';
        syncIsoState();
        refreshUI();
        return;
      }
    } else if (ch && step.stageId === 'extruding') {
      ch.phase = 'extruding';
      const vol = Number(step.item.volume_ml);
      const stroke = Number(step.item.stroke_mm);
      ch.current_position_mm = Number(Math.min(ch.max_stroke_mm, ch.current_position_mm + stroke).toFixed(3));
      const used = Math.max(0, (ch.current_position_mm - ch.primed_origin_mm) * ch.ml_per_mm);
      ch.remaining_ml = Number(Math.max(0, ch.syringe_capacity_ml - used).toFixed(3));
      ch.remaining_pct = Number(Math.max(0, Math.min(100, (ch.remaining_ml / ch.syringe_capacity_ml) * 100)).toFixed(1));
      cfg.palette_blobs = [
        ...(cfg.palette_blobs || []),
        {
          channel_label: ch.label,
          position: ch.position,
          pigment_name: step.item.pigment_name,
          hex: step.item.display_hex,
          volume_ml: Number(vol.toFixed(3)),
          dispensed_at: nowHms(),
        },
      ].slice(-18);
      pushLocalWireLog('RX', `${ch.label} EXTRUDE ${vol.toFixed(3)} mL (${stroke.toFixed(2)} mm) -> mound deposited on tray`);
    } else if (ch && step.stageId === 'dwelling') {
      ch.phase = 'dwelling';
      if (!cfg.wifi_online) mState.stepWifiDroppedMidway = true;
      pushLocalWireLog('RX', `${ch.label} DWELL ${ch.dwell_ms} ms (barrel pressure equalizing)`);
    } else if (ch && step.stageId === 'retracting') {
      ch.phase = 'retracting';
      if (!cfg.wifi_online) mState.stepWifiDroppedMidway = true;
      pushLocalWireLog('RX', `${ch.label} RETRACT -${ch.retract_mm} mm (anti-ooze cutoff, hold_current -> 0A)`);
      if (mState.stepWifiDroppedMidway) {
        const msg = `Wi-Fi dropped mid-job — ${ch.label} safely completed on-device anti-ooze retraction and halted remaining channels!`;
        pushLocalWireLog('SYS', msg);
        setBanner('warn', msg);
        cfg.shed_armed_state = 'fault';
        mState.stepQueue = [];
        mState.stepCursor = -1;
        syncIsoState();
        refreshUI();
        return;
      }
    } else if (step.stageId === 'waiting') {
      cfg.shed_armed_state = 'waiting_on_palette';
      pushLocalWireLog('SYS', 'All active channels complete -> Mix Waiting on 4–6 mm Palette Tray; agent sleeping.');
      setBanner('ok', 'Step-Through complete! All measured blobs are sitting on the neutral grey tray.');
    }

    syncIsoState();
    refreshUI();
  }

  function resetBenchStepThrough() {
    mState.stepQueue = [];
    mState.stepCursor = -1;
    mState.stepWifiDroppedMidway = false;
    mState.channels.forEach((c) => {
      c.phase = 'idle';
    });
    if (mState.config && (mState.config.shed_armed_state === 'dispensing' || mState.config.shed_armed_state === 'fault')) {
      mState.config.shed_armed_state = 'armed';
    }
    syncIsoState();
    refreshUI();
  }

  // --- Continuous Dispense Animation ---

  async function animateLocalSimDispense(mode = 'remote_tray', stepOnly = false) {
    const cfg = mState.config;
    if (!cfg.wifi_online) {
      setBanner('err', 'Simulated shed Wi-Fi is offline. Restore Wi-Fi in Virtual Shed Bench.');
      refreshUI();
      return;
    }
    if (mode === 'remote_tray' && cfg.shed_armed_state !== 'armed') {
      setBanner('warn', `Shed is not armed for remote dispensing (state: ${cfg.shed_armed_state}). Press STOP6 Arm Shed first.`);
      refreshUI();
      return;
    }
    if (!mState.recipe?.items?.length) return;

    mState.dispensingLocal = true;
    mState.abortLocal = false;
    cfg.shed_armed_state = 'dispensing';
    const items = mState.recipe.items.map((it) => ({ ...it, dispense_status: 'pending' }));
    const simSession = {
      id: Date.now(),
      name: `Mix ${mState.recipe.target_hex} (${mState.recipe.requested_volume_ml} mL)`,
      starred: false,
      ...mState.recipe,
      dispense_mode: mode,
      status: 'dispensing',
      fault_message: null,
      items,
      dispensed_at: null,
    };
    mState.activeSession = simSession;
    refreshUI();

    const speed = Math.max(0.5, Number(cfg.speed_multiplier || 3.0));
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms / speed));
    const targetItems = stepOnly ? [items[0]] : items;

    for (const item of targetItems) {
      const chIdx = mState.channels.findIndex((c) => c.id === item.channel_id);
      const ch = mState.channels[chIdx];
      if (!ch) continue;
      mState.isoChannelIdx = Math.max(0, chIdx);
      pushLocalWireLog(
        'TX',
        `DISPENSE_CHANNEL CHANNEL=${ch.driver_axis_key} PRIME=${ch.prime_mm} EXTRUDE=${item.stroke_mm} DWELL=${ch.dwell_ms} RETRACT=${ch.retract_mm}`
      );

      ch.phase = 'priming';
      item.dispense_status = 'priming';
      syncIsoState('priming');
      refreshUI();
      await sleep(380);
      if (mState.abortLocal) return finishLocalAbort(simSession, ch, item);

      if (ch.cap_installed) {
        ch.phase = 'fault';
        item.dispense_status = 'faulted';
        simSession.status = 'faulted';
        simSession.fault_message = `Blocked nozzle / forgotten tip cap detected by StallGuard on ${ch.label}! Pressure relieved.`;
        cfg.shed_armed_state = 'fault';
        pushLocalWireLog('ERR', `FAULT StallGuard spike on ${ch.label} — cap installed!`);
        mState.dispensingLocal = false;
        mState.isoMode = 'troubleshoot';
        mState.isoFaultId = 'forgotten_cap';
        setBanner('err', simSession.fault_message);
        syncIsoState(null);
        refreshUI();
        return;
      }

      ch.phase = 'extruding';
      item.dispense_status = 'extruding';
      syncIsoState('extruding');
      refreshUI();
      await sleep(600);
      if (mState.abortLocal) return finishLocalAbort(simSession, ch, item);

      ch.current_position_mm = Number(Math.min(ch.max_stroke_mm, ch.current_position_mm + item.stroke_mm).toFixed(3));
      const used = Math.max(0, (ch.current_position_mm - ch.primed_origin_mm) * ch.ml_per_mm);
      ch.remaining_ml = Number(Math.max(0, ch.syringe_capacity_ml - used).toFixed(3));
      ch.remaining_pct = Number(Math.max(0, Math.min(100, (ch.remaining_ml / ch.syringe_capacity_ml) * 100)).toFixed(1));
      cfg.palette_blobs = [
        ...(cfg.palette_blobs || []),
        {
          channel_label: ch.label,
          position: ch.position,
          pigment_name: item.pigment_name,
          hex: item.display_hex,
          volume_ml: Number(item.volume_ml.toFixed(3)),
          dispensed_at: nowHms(),
        },
      ].slice(-18);

      ch.phase = 'dwelling';
      item.dispense_status = 'dwelling';
      syncIsoState('dwelling');
      refreshUI();
      await sleep(340);

      const droppedMidMove = !cfg.wifi_online;
      ch.phase = 'retracting';
      item.dispense_status = 'retracting';
      syncIsoState('retracting');
      refreshUI();
      await sleep(280);

      ch.phase = 'idle';
      item.dispense_status = 'completed';

      if (droppedMidMove) {
        simSession.status = 'faulted';
        simSession.fault_message = `Wi-Fi dropped mid-dispense — ${ch.label} completed local anti-ooze retract safely; remaining channels halted.`;
        cfg.shed_armed_state = 'fault';
        pushLocalWireLog('SYS', simSession.fault_message);
        mState.dispensingLocal = false;
        setBanner('warn', simSession.fault_message);
        syncIsoState(null);
        refreshUI();
        return;
      }

      pushLocalWireLog('RX', `OK ${ch.label} COMPLETE pos=${ch.current_position_mm}mm remaining=${ch.remaining_ml}mL`);
      refreshUI();
    }

    mState.dispensingLocal = false;
    simSession.status = 'waiting_on_palette';
    simSession.dispensed_at = new Date().toISOString();
    cfg.shed_armed_state = 'waiting_on_palette';
    if (!mState.authenticated) {
      mState.sessions = [simSession, ...mState.sessions].slice(0, 20);
    }
    syncIsoState('waiting');
    setBanner('ok', 'Dispense complete — measured oil paint is waiting on the 4–6 mm palette tray.');
    refreshUI();
  }

  function finishLocalAbort(simSession, ch, item) {
    ch.phase = 'idle';
    item.dispense_status = 'aborted';
    simSession.status = 'aborted';
    simSession.fault_message = 'Stopped via Emergency Stop.';
    mState.config.shed_armed_state = 'disarmed';
    pushLocalWireLog('RX', 'ABORTED — pressure relieved');
    mState.dispensingLocal = false;
    syncIsoState(null);
    setBanner('err', 'EMERGENCY STOP triggered — motion halted and pressure relieved.');
    refreshUI();
  }

  async function handleDispense(mode = 'remote_tray') {
    setBanner(null, null);
    if (!mState.authenticated) {
      await animateLocalSimDispense(mode, mode === 'stepped');
      return;
    }

    if (mState.config?.adapter_type === 'simulator' || mState.config?.adapter_type === 'direct_moonraker') {
      const prevCapState = mState.channels.some((c) => c.cap_installed);
      try {
        if (
          mState.config?.adapter_type === 'simulator' &&
          mState.config.shed_armed_state === 'waiting_on_palette' &&
          !prevCapState
        ) {
          await api.armMixerShed();
        }
        const res = await api.createMixerSession({
          target_hex: mState.targetHex,
          volume_ml: mState.volumeMl,
          illuminant: mState.illuminant,
          dispense_mode: mode,
          auto_dispense: true,
          background: true,
        });
        mState.activeSession = res.session;
        applyStatePayload(res.state);
        if (res.session.status === 'dispensing') {
          setBanner('ok', 'Dispense running in background — live progress updates automatically.');
          onJobStateChange?.({ active: true, job: res.job || null });
        } else {
          setBanner(
            res.session.status === 'faulted' ? 'err' : 'ok',
            res.session.status === 'faulted'
              ? res.session.fault_message
              : 'Dispense recorded — waiting on shed palette tray.'
          );
          onJobStateChange?.({ active: false });
        }
      } catch (err) {
        setBanner('err', err.message || 'Dispense failed.');
      }
      refreshUI();
      return;
    }

    try {
      const res = await api.createMixerSession({
        target_hex: mState.targetHex,
        volume_ml: mState.volumeMl,
        illuminant: mState.illuminant,
        dispense_mode: mode,
        auto_dispense: true,
      });
      mState.activeSession = res.session;
      applyStatePayload(res.state);
      setBanner(
        'ok',
        res.session.status === 'queued_for_agent'
          ? `Job #${res.session.id} queued for outbound Shed Agent — polling for live progress…`
          : `Dispense finished (${res.session.status}).`
      );
    } catch (err) {
      setBanner('err', err.message || 'Could not dispense.');
    }
    refreshUI();
  }

  async function handleEmergencyStop() {
    mState.abortLocal = true;
    mState.stepQueue = [];
    mState.stepCursor = -1;
    if (mState.authenticated) {
      try {
        applyStatePayload(await api.abortMixerHardware());
      } catch (err) {
        setBanner('err', err.message);
      }
    } else if (mState.config) {
      mState.config.shed_armed_state = 'disarmed';
      mState.channels.forEach((c) => {
        c.phase = 'idle';
      });
      pushLocalWireLog('TX', 'PRIORITY ABORT / M112 (Emergency Stop)');
    }
    syncIsoState(null);
    setBanner('err', 'EMERGENCY STOP sent — all steppers halted and shed disarmed.');
    refreshUI();
  }

  function syncIsoState(stageOverride = undefined) {
    if (!isoRenderer) return;
    const currentStep = mState.stepCursor >= 0 ? mState.stepQueue[mState.stepCursor] : null;
    const stageId = stageOverride !== undefined ? stageOverride : (currentStep?.stageId || null);
    isoRenderer.sync({
      mode: mState.isoMode,
      cameraPreset: mState.isoCamera,
      stageId,
      activeChannelIdx: mState.isoChannelIdx,
      designCheckId: mState.isoDesignCheckId,
      assemblyStepIdx: mState.isoAssemblyStep,
      explode: mState.isoExplode,
      faultId: mState.isoFaultId,
      selectedPart: mState.isoSelectedPart,
      cutaway: mState.isoCutaway,
      latchesOpen: mState.isoLatchesOpen,
      slopTest: mState.isoSlopTest,
      showA1Plate: mState.isoShowA1Plate,
      cyclePlaying: mState.isoCyclePlaying,
      manualStrokeMm: mState.isoManualStrokeMm,
    });
  }

  function updateIsoTelemetryDom({ cycleStageIdx, strokeMm, maxStrokeMm, remainingMl, screwTurns, axialPlayMm }) {
    mState.isoLiveStrokeMm = strokeMm;
    mState.isoLiveMaxStrokeMm = maxStrokeMm;
    mState.isoLiveRemainingMl = remainingMl;
    mState.isoLiveScrewTurns = screwTurns;
    mState.isoLivePlayMm = axialPlayMm;

    const strokeEl = mountEl.querySelector('#mx-iso-tel-stroke');
    const turnsEl = mountEl.querySelector('#mx-iso-tel-turns');
    const playEl = mountEl.querySelector('#mx-iso-tel-play');
    if (strokeEl) strokeEl.textContent = `${strokeMm.toFixed(1)} mm`;
    if (turnsEl) turnsEl.textContent = `${screwTurns.toFixed(2)} rev`;
    if (playEl) playEl.textContent = `${axialPlayMm.toFixed(2)} mm`;

    if (mState.isoManualStrokeMm === null) {
      const ss = mountEl.querySelector('#mx-iso-stroke-slider');
      const sv = mountEl.querySelector('#mx-iso-stroke-val');
      if (ss && document.activeElement !== ss) {
        ss.max = String(maxStrokeMm);
        ss.value = strokeMm.toFixed(1);
      }
      if (sv) sv.textContent = `${strokeMm.toFixed(1)} / ${maxStrokeMm.toFixed(1)} mm (${remainingMl.toFixed(1)} mL)`;
    }

    if (cycleStageIdx !== mState.isoCycleStageIdx && mState.isoMode === 'design') {
      mState.isoCycleStageIdx = cycleStageIdx;
      const st = V1_PLUNGER_CYCLE_STAGES[cycleStageIdx];
      if (!st) return;
      const titleEl = mountEl.querySelector('#mx-iso-cycle-title');
      const sumEl = mountEl.querySelector('#mx-iso-cycle-summary');
      const mechEl = mountEl.querySelector('#mx-iso-cycle-mech');
      if (titleEl) titleEl.textContent = `Phase ${st.num}: ${st.label}`;
      if (sumEl) sumEl.textContent = st.summary;
      if (mechEl) mechEl.innerHTML = `<strong>Mechanical check:</strong> ${esc(st.mechanical)}`;
      mountEl.querySelectorAll('.mx-iso-cycle-chip').forEach((chip, i) => {
        chip.classList.toggle('current', i === cycleStageIdx);
        chip.classList.toggle('done', i < cycleStageIdx);
      });
    }
  }

  function destroyIso() {
    if (isoRenderer) {
      isoRenderer.destroy();
      isoRenderer = null;
      isoHostEl = null;
    }
  }

  function syncOpt3State() {
    if (!opt3Renderer) return;
    opt3Renderer.sync({
      mode: mState.opt3Mode,
      cameraPreset: mState.opt3Camera,
      playing: mState.opt3Playing,
      tipOnTipDemo: mState.opt3TipOnTip,
      showGhosts: mState.opt3ShowGhosts,
      showA1Plate: mState.opt3ShowA1Plate,
      capInstalled: mState.opt3CapInstalled,
      manualDrumDeg: mState.opt3ManualDrumDeg,
      manualClutchMm: mState.opt3ManualClutchMm,
      limitationId: mState.opt3LimitationId,
      assemblyStepIdx: mState.opt3AssemblyStep,
      explode: mState.opt3Explode,
      selectedPart: mState.opt3SelectedPart,
    });
  }

  function destroyOpt3() {
    if (opt3Renderer) {
      opt3Renderer.destroy();
      opt3Renderer = null;
      opt3HostEl = null;
    }
  }

  // --- Render Helpers ---

  function renderStatusBar() {
    const cfg = mState.config;
    if (!cfg) return '';

    const stateMap = {
      armed: ['Armed for Remote', 'mx-pill-ok'],
      dispensing: ['Dispensing…', 'mx-pill-run'],
      waiting_on_palette: ['Mix Waiting in Shed', 'mx-pill-warn'],
      fault: ['Fault / Blocked Nozzle', 'mx-pill-err'],
      disarmed: ['Capped / Disarmed', 'mx-pill-muted'],
    };
    const [stateLabel, stateCls] = stateMap[cfg.shed_armed_state] || stateMap.disarmed;
    const linkText =
      cfg.adapter_type === 'simulator'
        ? cfg.wifi_online
          ? `Simulator Online (${cfg.latency_ms} ms)`
          : 'Sim Wi-Fi Offline'
        : cfg.adapter_type === 'shed_agent'
          ? cfg.agent_online
            ? 'Shed Agent Online'
            : 'Shed Agent Sleeping'
          : 'Direct Moonraker';

    const miniChannels = mState.channels
      .map(
        (ch) => `
        <span class="mx-mini-ch ${ch.cap_installed ? 'capped' : ''}" title="${esc(ch.label)}: ${esc(ch.pigment?.name || 'Empty')} (${ch.remaining_ml} mL)${ch.cap_installed ? ' [CAP ON]' : ''}">
          <span class="mx-mini-dot" style="background:${ch.enabled ? esc(ch.pigment?.display_hex || '#444') : '#2c2d31'}"></span>
          <span>${ch.position}</span>
        </span>`
      )
      .join('');

    return `
      <div class="mx-beta-bar">
        <span class="mx-beta-tag">BETA</span>
        <span>
          <strong>Automated Oil Paint Mixer (Beta)</strong> — experimental colour-recipe solver and shed hardware controller.
          ${
            mState.authenticated
              ? 'Defaulting to Virtual Shed Simulator mode until you pair your shed machine.'
              : 'Try live Kubelka-Munk recipes and the 3D Virtual Shed Bench right now; sign in with Google to save calibrations and pair hardware.'
          }
        </span>
      </div>
      <div class="mx-topbar">
        <div class="mx-subtabs">
          <button type="button" class="pill ${mState.subTab === 'studio' ? 'active' : ''}" data-mx-subtab="studio">Studio Mixer</button>
          <button type="button" class="pill ${mState.subTab === 'simulator' ? 'active' : ''}" data-mx-subtab="simulator">v1 Linear Bench (3D)</button>
          <button type="button" class="pill ${mState.subTab === 'option3' ? 'active' : ''}" data-mx-subtab="option3">v2 Drum Concept (3D)</button>
          <button type="button" class="pill ${mState.subTab === 'rack' ? 'active' : ''}" data-mx-subtab="rack">Syringe Rack</button>
          <button type="button" class="pill ${mState.subTab === 'calibration' ? 'active' : ''}" data-mx-subtab="calibration">Calibration</button>
          <button type="button" class="pill ${mState.subTab === 'recipes' ? 'active' : ''}" data-mx-subtab="recipes">Saved (${mState.sessions.length})</button>
        </div>
        <div class="mx-status-right">
          <div class="mx-mini-rack">${miniChannels}</div>
          <span class="mx-pill ${cfg.wifi_online || cfg.agent_online ? 'mx-pill-sim' : 'mx-pill-err'}">${esc(linkText)}</span>
          <span class="mx-pill ${stateCls}">${esc(stateLabel)}</span>
          <button type="button" class="btn mx-btn-estop" id="mx-btn-estop">EMERGENCY STOP</button>
        </div>
      </div>
      ${
        cfg.uncapped_overdue
          ? `<div class="mx-banner mx-banner-warn">
              <span><strong>Uncapped reminder:</strong> Shed armed for ${cfg.uncapped_elapsed_hours} h (limit ${cfg.uncapped_warn_hours} h). Cap fast-drying pigments if not painting soon.</span>
              <button type="button" class="btn btn-xs btn-subtle" id="mx-banner-disarm">Disarm</button>
            </div>`
          : ''
      }
      ${mState.banner ? `<div class="mx-banner mx-banner-${esc(mState.banner.kind)}"><span>${esc(mState.banner.text)}</span></div>` : ''}
    `;
  }

  function renderBenchSideInspector() {
    const part = mState.isoSelectedPart ? PART_CATALOG[mState.isoSelectedPart] : null;
    const partCard = part
      ? `
      <div class="mx-iso-part-card">
        <div class="mx-card-head" style="margin-bottom:4px">
          <h4>Part Inspector: ${esc(part.name)}</h4>
          <div class="mx-btn-row">
            ${
              part.faultId
                ? `<button type="button" class="btn btn-xs btn-subtle" id="mx-iso-jump-fault" data-fault="${esc(part.faultId)}">Troubleshoot →</button>`
                : ''
            }
            <button type="button" class="btn btn-xs btn-subtle" id="mx-iso-clear-sel">Clear</button>
          </div>
        </div>
        <p class="tiny" style="margin:0 0 4px 0"><strong>Hardware:</strong> ${esc(part.spec)}</p>
        <p class="tiny muted" style="margin:0">${esc(part.role)}</p>
      </div>`
      : `
      <div class="mx-iso-part-card">
        <h4 style="margin:0 0 4px 0">Part Inspector</h4>
        <p class="tiny muted" style="margin:0">Click any physical component on the 3D machine (NEMA 17, F8-16M bearing, syringe, Manta M8P, scale, or STOP6 button) to inspect its hardware spec and jump straight to troubleshooting.</p>
      </div>`;

    if (mState.isoMode === 'design') {
      const dc = V1_DESIGN_CHECKS.find((x) => x.id === mState.isoDesignCheckId) || V1_DESIGN_CHECKS[0];
      const cyc = V1_PLUNGER_CYCLE_STAGES[mState.isoCycleStageIdx] || V1_PLUNGER_CYCLE_STAGES[0];
      const list = V1_DESIGN_CHECKS.map(
        (sc) => `<button type="button" class="mx-fault-item ${sc.id === dc.id ? 'active' : ''} sev-${esc(sc.severity)}" data-iso-dcheck="${esc(sc.id)}">${esc(sc.title)}</button>`
      ).join('');
      const chips = V1_PLUNGER_CYCLE_STAGES.map(
        (s, i) => `<button type="button" class="mx-step-chip mx-opt3-stage-chip mx-iso-cycle-chip ${i === mState.isoCycleStageIdx ? 'current' : i < mState.isoCycleStageIdx ? 'done' : ''}" data-iso-cycle-stage="${i}">${s.num}. ${esc(s.label)}</button>`
      ).join('');
      return `
        <div class="mx-card mx-iso-side">
          <h3>v1 Design Checks &amp; Plunger Lab (6)</h3>
          <p class="tiny muted" style="margin:0">Click any mechanical check to zoom straight onto the 1:1 mm dual-plane joint.</p>
          <div class="mx-fault-list">${list}</div>
          <div class="mx-iso-fault-detail">
            <h4>${esc(dc.title)}</h4>
            <p class="tiny" style="margin:4px 0"><strong>Risk / Constraint:</strong> ${esc(dc.problem)}</p>
            <div class="mx-iso-mech-note"><strong>3D CAD Solution:</strong> ${esc(dc.fix)}</div>
          </div>
          <div class="mx-iso-step-box">
            <div class="mx-btn-row">
              <button type="button" class="btn btn-xs btn-accent" id="mx-iso-cycle-play">${mState.isoCyclePlaying ? '⏸ Pause Cycle' : '▶ Play Plunger Cycle'}</button>
              <button type="button" class="btn btn-xs btn-subtle" id="mx-iso-cycle-next">Next Phase →</button>
            </div>
            <div class="mx-step-pills">${chips}</div>
            <p class="tiny" style="margin:2px 0"><strong id="mx-iso-cycle-title">Phase ${cyc.num}: ${esc(cyc.label)}</strong> — <span id="mx-iso-cycle-summary">${esc(cyc.summary)}</span></p>
            <div class="mx-iso-mech-note" id="mx-iso-cycle-mech"><strong>Mechanical check:</strong> ${esc(cyc.mechanical)}</div>
          </div>
          <div class="mx-opt3-tel-row mx-cad-tel-4 mono tiny">
            <span class="mx-opt3-tel">Stroke <strong id="mx-iso-tel-stroke">${mState.isoLiveStrokeMm.toFixed(1)} mm</strong></span>
            <span class="mx-opt3-tel">Screw <strong id="mx-iso-tel-turns">${mState.isoLiveScrewTurns.toFixed(2)} rev</strong></span>
            <span class="mx-opt3-tel">Play <strong id="mx-iso-tel-play">${mState.isoLivePlayMm.toFixed(2)} mm</strong></span>
            <span class="mx-opt3-tel">Shaft <strong>0 N</strong></span>
          </div>
          ${partCard}
        </div>`;
    }

    if (mState.isoMode === 'assembly') {
      const st = ASSEMBLY_STEPS[mState.isoAssemblyStep];
      const dots = ASSEMBLY_STEPS.map(
        (s, i) =>
          `<button type="button" class="mx-step-dot ${i === mState.isoAssemblyStep ? 'active' : ''}" data-iso-astep="${i}">${s.stepNum}</button>`
      ).join('');
      return `
        <div class="mx-card mx-iso-side">
          <div class="mx-card-head">
            <h3>Assembly Helper (Step ${st.stepNum}/${ASSEMBLY_STEPS.length})</h3>
            <div class="mx-btn-row">
              <button type="button" class="btn btn-xs btn-subtle" id="mx-iso-aprev">← Prev</button>
              <button type="button" class="btn btn-xs btn-accent" id="mx-iso-anext">Next →</button>
            </div>
          </div>
          <div class="mx-step-dots">${dots}</div>
          <label class="mx-slider-row" style="margin:6px 0">
            <span>Exploded 3D View <strong class="mono" id="mx-iso-explode-val">${Math.round(mState.isoExplode * 100)}%</strong></span>
            <input id="mx-iso-explode" type="range" min="0" max="1" step="0.05" value="${mState.isoExplode.toFixed(2)}" />
          </label>
          <h4 class="mx-iso-step-title">${esc(st.title)}</h4>
          <div class="mx-iso-parts-list">
            <div class="tiny muted">Parts for this step:</div>
            <ul>${st.parts.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
          </div>
          <p class="tiny" style="margin:4px 0"><strong>Tool:</strong> ${esc(st.tool)}</p>
          <div class="mx-iso-mech-note"><strong>Build tip:</strong> ${esc(st.tip)}</div>
          ${partCard}
        </div>`;
    }

    if (mState.isoMode === 'troubleshoot') {
      const f = FAULT_SCENARIOS.find((x) => x.id === mState.isoFaultId) || FAULT_SCENARIOS[0];
      const liveAlerts = [];
      if (!mState.config.wifi_online) liveAlerts.push('Wi-Fi OFFLINE');
      mState.channels.forEach((c) => {
        if (c.cap_installed) liveAlerts.push(`${c.label} Cap ON`);
      });
      if (mState.config.shed_armed_state === 'fault') liveAlerts.push('Active Fault');

      const list = FAULT_SCENARIOS.map(
        (sc) =>
          `<button type="button" class="mx-fault-item ${sc.id === f.id ? 'active' : ''} sev-${esc(sc.severity)}" data-iso-fault="${esc(sc.id)}">${esc(sc.title)}</button>`
      ).join('');

      return `
        <div class="mx-card mx-iso-side">
          <h3>Troubleshooting Spotlight</h3>
          ${
            liveAlerts.length
              ? `<div class="mx-banner mx-banner-err"><strong>Live alerts:</strong> ${liveAlerts.map(esc).join(' · ')}</div>`
              : '<p class="tiny muted" style="margin:0">Pick any symptom to pulse the faulty physical component(s) in 3D.</p>'
          }
          <div class="mx-fault-list">${list}</div>
          <div class="mx-iso-fault-detail">
            <h4>${esc(f.title)}</h4>
            <p class="tiny" style="margin:4px 0"><strong>Symptom:</strong> ${esc(f.symptom)}</p>
            <div class="tiny" style="margin:4px 0"><strong>Likely causes:</strong><ul>${f.causes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>
            <div class="mx-iso-mech-note"><strong>Fix:</strong> ${esc(f.fix)}</div>
          </div>
          ${partCard}
        </div>`;
    }

    // Default: Bench Live & Step-Through Accompaniment
    const activeStep = mState.stepCursor >= 0 ? mState.stepQueue[mState.stepCursor] : null;
    const stageInfo = activeStep
      ? BENCH_PROCESS_STAGES.find((s) => s.id === activeStep.stageId)
      : BENCH_PROCESS_STAGES[0];
    const progressTxt = activeStep ? `Step ${mState.stepCursor + 1} of ${mState.stepQueue.length}` : 'Ready to Step Through';

    const timelinePills = mState.stepQueue.length
      ? `<div class="mx-step-pills">${mState.stepQueue
          .map(
            (st, idx) =>
              `<span class="mx-step-chip ${idx === mState.stepCursor ? 'current' : idx < mState.stepCursor ? 'done' : ''}">${esc(st.label)}</span>`
          )
          .join('')}</div>`
      : '';

    return `
      <div class="mx-card mx-iso-side">
        <div class="mx-card-head">
          <div>
            <h3>Bench Step-Through (${esc(progressTxt)})</h3>
            <p class="tiny muted">Active recipe: <span class="mx-inline-sw" style="background:${esc(mState.targetHex)}"></span><strong>${esc(mState.targetHex)}</strong> (${mState.volumeMl} mL)</p>
          </div>
        </div>

        <div class="mx-btn-row">
          ${
            activeStep
              ? `<button type="button" class="btn btn-accent" id="mx-bench-next-step">Next Physical Step →</button>
                 <button type="button" class="btn btn-xs btn-subtle" id="mx-bench-reset-step">Reset</button>`
              : `<button type="button" class="btn btn-accent" id="mx-bench-start-step">Step Through Mix →</button>
                 <button type="button" class="btn btn-subtle" id="mx-bench-run-auto">Run Continuous</button>`
          }
        </div>

        ${timelinePills}

        <div class="mx-iso-step-box">
          <h4 class="mx-iso-step-title">${esc(activeStep ? activeStep.label : 'Ready on Virtual Shed Bench')}</h4>
          <p class="mx-iso-copy">${esc(stageInfo.summary)}</p>
          <div class="mx-iso-mech-note" style="margin-top:8px"><strong>What happens mechanically:</strong> ${esc(stageInfo.mechanical)}</div>
        </div>

        <p class="tiny muted" style="margin:0">
          Tip: Put a red cap on a syringe below or click <strong>Simulate Wi-Fi Drop</strong> mid-step to watch how the physical hardware reacts in 3D!
        </p>

        ${partCard}
      </div>`;
  }

  function renderBenchBottomControls() {
    const cfg = mState.config;
    const origin = window.location.origin;
    const tokenHint = mState.freshToken || (cfg.has_agent_token ? `${cfg.agent_token_prefix}••••••••` : 'GENERATE_TOKEN_FIRST');

    const chControls = mState.channels
      .map(
        (ch, idx) => `
        <div class="mx-bench-ch ${ch.cap_installed ? 'capped' : ''} ${ch.phase !== 'idle' ? 'active' : ''}">
          <div class="mx-syr-head">
            <strong>${esc(ch.label)}</strong>
            <span class="mx-phase">${esc(ch.phase || 'idle')}</span>
          </div>
          <div class="mx-bench-ch-pig">
            <span class="mx-inline-sw" style="background:${esc(ch.pigment?.display_hex || '#555')}"></span>
            <span class="tiny">${esc(ch.pigment?.colour_index || '—')} · ${Number(ch.remaining_ml || 0).toFixed(1)} mL</span>
          </div>
          <div class="mx-btn-row" style="margin-top:6px">
            <button type="button" class="btn btn-xs ${ch.cap_installed ? 'mx-btn-danger' : 'btn-subtle'}" data-mx-cap="${ch.id}" style="flex:1">
              ${ch.cap_installed ? 'Remove Cap' : 'Put Cap On'}
            </button>
            <button type="button" class="btn btn-xs btn-subtle" data-iso-focus-ch="${idx}" title="Zoom 3D camera onto ${esc(ch.label)}">Zoom</button>
          </div>
        </div>`
      )
      .join('');

    const logs = (cfg.wire_log || [])
      .slice()
      .reverse()
      .map(
        (e) =>
          `<div class="mx-log-row"><span class="muted">${esc(e.ts)}</span> <span class="mx-dir-${esc(e.dir)}">[${esc(e.dir)}]</span> ${esc(e.msg)}</div>`
      )
      .join('');

    const strokeVal = mState.isoManualStrokeMm !== null ? mState.isoManualStrokeMm : mState.isoLiveStrokeMm;
    const strokeMax = mState.isoLiveMaxStrokeMm || 68.0;

    return `
      <!-- High-Def v1 CAD & Plunger-Drive Inspection Card -->
      <div class="mx-card">
        <div class="mx-card-head">
          <div>
            <h3>v1 CAD &amp; Plunger-Drive Inspection</h3>
            <p class="tiny muted">Inspect the brass TR8×2 nut, 4.47 N·m LM8UU offset bridge, captive thumb-flange pocket, and 110° quick-release latch live in 3D.</p>
          </div>
          <div class="mx-btn-row">
            <button type="button" class="btn btn-xs ${mState.isoCyclePlaying ? 'btn-accent' : 'btn-subtle'}" id="mx-iso-toggle-cycle">${mState.isoCyclePlaying ? '⏸ 4-Phase Cycle' : '▶ 4-Phase Plunger Cycle'}</button>
            <button type="button" class="btn btn-xs ${mState.isoCutaway ? 'btn-accent' : 'btn-subtle'}" id="mx-iso-toggle-cutaway">${mState.isoCutaway ? '✓ Cutaway PETG' : 'Cutaway PETG (X-Ray)'}</button>
            <button type="button" class="btn btn-xs ${mState.isoLatchesOpen ? 'btn-accent' : 'btn-subtle'}" id="mx-iso-toggle-latches">${mState.isoLatchesOpen ? '✓ Close Latches' : 'Open Quick-Release Latches'}</button>
            <button type="button" class="btn btn-xs ${mState.isoSlopTest ? 'mx-btn-danger' : 'btn-subtle'}" id="mx-iso-toggle-slop">${mState.isoSlopTest ? '✓ 1.2 mm Latch Slop ON' : 'Test 1.2 mm Latch Slop'}</button>
            <button type="button" class="btn btn-xs ${mState.isoShowA1Plate ? 'btn-accent' : 'btn-subtle'}" id="mx-iso-toggle-plate">${mState.isoShowA1Plate ? '✓ 180 mm A1 mini Plate' : '180 mm A1 mini Plate'}</button>
          </div>
        </div>
        <div class="mx-opt3-scrub-grid" style="align-items:end">
          <label class="mx-slider-row">
            <span>Manual Plunger Stroke <strong class="mono" id="mx-iso-stroke-val">${strokeVal.toFixed(1)} / ${strokeMax.toFixed(1)} mm (${mState.isoLiveRemainingMl.toFixed(1)} mL)</strong></span>
            <input id="mx-iso-stroke-slider" type="range" min="0" max="${strokeMax.toFixed(1)}" step="0.2" value="${strokeVal.toFixed(1)}" />
          </label>
          <div class="mx-btn-row" style="justify-content:flex-end">
            ${mState.isoManualStrokeMm !== null ? '<button type="button" class="btn btn-xs btn-subtle" id="mx-iso-stroke-live">Reset to Live Fill</button>' : '<span class="tiny muted">1 rev = 2.00 mm (TR8×2 single-start)</span>'}
          </div>
        </div>
        <div class="mx-opt3-compare-strip tiny">
          <span><strong>28 mm offset</strong> (0 screw-barrel collision)</span>
          <span><strong>30cc + 5×10cc</strong> EFD paste barrels</span>
          <span><strong>0.45 mm</strong> wiper retract (0.08 mm play)</span>
          <span><strong>0 N</strong> thrust on NEMA 17 shaft</span>
        </div>
      </div>

      <!-- Live Physical Bench Controls (Directly synced to the 3D machine above!) -->
      <div class="mx-card">
        <div class="mx-card-head">
          <div>
            <h3>Physical Shed Bench Controls</h3>
            <p class="tiny muted">Every switch, cap, and test shot below animates live on the 3D machine above.</p>
          </div>
          <div class="mx-btn-row">
            <button type="button" class="btn btn-xs ${cfg.wifi_online ? 'btn-subtle' : 'mx-btn-danger'}" id="mx-sim-wifi">${cfg.wifi_online ? 'Simulate Wi-Fi Drop' : 'Restore Wi-Fi'}</button>
            <button type="button" class="btn btn-xs btn-accent" id="mx-sim-arm">${cfg.shed_armed_state === 'armed' ? 'STOP6: Disarm' : 'STOP6: Arm Shed'}</button>
            <button type="button" class="btn btn-xs btn-subtle" id="mx-sim-clear-tray">Clear Palette (${(cfg.palette_blobs || []).length})</button>
            <button type="button" class="btn btn-xs btn-subtle" id="mx-bench-weigh-ch1">Weigh 0.20 mL on 3D Scale</button>
          </div>
        </div>
        <div class="mx-bench-ch-grid">${chControls}</div>
      </div>

      <div class="mx-grid-two">
        <div class="mx-card">
          <h3>Hardware Adapter &amp; Outbound Shed Agent Pairing</h3>
          <div class="mx-form-grid">
            <label class="mx-field">
              <span class="tiny muted">Active Hardware Mode</span>
              <select id="mx-cfg-adapter" class="mx-input">
                <option value="simulator" ${cfg.adapter_type === 'simulator' ? 'selected' : ''}>Built-in Virtual Shed Simulator</option>
                <option value="shed_agent" ${cfg.adapter_type === 'shed_agent' ? 'selected' : ''}>Outbound Shed Agent (Manta M8P + CB1 / Mac --simulate)</option>
                <option value="direct_moonraker" ${cfg.adapter_type === 'direct_moonraker' ? 'selected' : ''}>Direct LAN Moonraker (local uvicorn only)</option>
              </select>
            </label>
            <label class="mx-field">
              <span class="tiny muted">Sim Speed (×)</span>
              <input id="mx-cfg-speed" type="number" step="0.5" min="0.5" max="20" value="${cfg.speed_multiplier}" class="mx-input" />
            </label>
            <label class="mx-field">
              <span class="tiny muted">Direct Moonraker URL</span>
              <input id="mx-cfg-endpoint" type="text" value="${esc(cfg.shed_endpoint_url)}" class="mx-input mono" />
            </label>
            <div class="mx-field" style="justify-content:flex-end">
              <button type="button" class="btn btn-accent" id="mx-cfg-save">Save Adapter Settings</button>
            </div>
          </div>

          <hr class="mx-hr" />
          <div class="mx-card-head">
            <div>
              <h4>Shed Device Token (Zero Port-Forwarding)</h4>
              <p class="tiny muted">Run <code>hardware/shed_agent.py</code> on your shed CB1 (or on your Mac with <code>--simulate</code> today).</p>
            </div>
            <button type="button" class="btn btn-xs btn-subtle" id="mx-rotate-token" ${mState.authenticated ? '' : 'disabled'}>
              ${cfg.has_agent_token ? 'Rotate Token' : 'Generate Token'}
            </button>
          </div>
          ${mState.freshToken ? `<div class="mx-banner mx-banner-ok"><strong>Copy now (shown once):</strong> <code class="mono">${esc(mState.freshToken)}</code></div>` : ''}
          <pre class="mx-code">python3 hardware/shed_agent.py --server ${esc(origin)} --token ${esc(tokenHint)} --simulate</pre>
        </div>

        <div class="mx-card">
          <div class="mx-card-head">
            <h3>Controller Wire Log (TX / RX / StallGuard)</h3>
            <button type="button" class="btn btn-xs btn-subtle" id="mx-sim-clear-log">Clear Log</button>
          </div>
          <div class="mx-wire-log mono">
            ${logs || '<div class="muted">No commands yet — click Step Through Mix or toggle a tip cap to inspect hardware events.</div>'}
          </div>
        </div>
      </div>`;
  }

  function renderStudioTab() {
    const r = mState.recipe;
    const ok = hexToOklch(mState.targetHex);
    const de = r ? r.predicted_delta_e00 : 0;
    const matchCls = de <= 1.5 ? 'mx-pill-ok' : de <= 3.0 ? 'mx-pill-warn' : 'mx-pill-err';
    const matchTxt = de <= 1.5 ? `Exact (ΔE00 ${de})` : de <= 3.0 ? `Close (ΔE00 ${de})` : `Out of Gamut (ΔE00 ${de})`;

    const rows = (r?.items || [])
      .map(
        (it) => `
        <tr>
          <td class="mono"><strong>${esc(it.channel_label)}</strong></td>
          <td><span class="mx-inline-sw" style="background:${esc(it.display_hex)}"></span>${esc(it.pigment_name)}</td>
          <td class="num mono">${it.percentage}%</td>
          <td class="num mono"><strong>${Number(it.volume_ml).toFixed(3)} mL</strong></td>
          <td class="num mono">${Number(it.mass_g).toFixed(2)} g</td>
          <td class="num mono muted">${Number(it.stroke_mm).toFixed(2)} mm</td>
        </tr>`
      )
      .join('');

    const active = mState.activeSession;
    const activeHtml = active
      ? `
      <div class="mx-card">
        <div class="mx-card-head">
          <div>
            <h3>Active Mix: ${esc(active.name)}</h3>
            <p class="tiny muted">Status: <strong>${esc(active.status)}</strong> · Mode: ${esc(active.dispense_mode)}</p>
          </div>
          <div class="mx-btn-row">
            ${active.status === 'waiting_on_palette' ? '<button type="button" class="btn btn-xs btn-accent" id="mx-collect-palette">Mark Palette Collected</button>' : ''}
            <button type="button" class="btn btn-xs btn-subtle" data-mx-subtab="simulator">Watch in 3D Bench →</button>
            <button type="button" class="btn btn-xs btn-subtle" data-mx-subtab="calibration">Refine Calibration</button>
          </div>
        </div>
        ${active.fault_message ? `<div class="mx-banner mx-banner-err">${esc(active.fault_message)}</div>` : ''}
        <div class="mx-item-pills">
          ${(active.items || [])
            .map(
              (it) => `
            <span class="mx-item-pill st-${esc(it.dispense_status || 'pending')}">
              <span class="mx-inline-sw" style="background:${esc(it.display_hex)}"></span>
              <strong class="mono">${esc(it.channel_label)}</strong>
              <span>${Number(it.volume_ml).toFixed(3)} mL</span>
              <span class="tiny muted">${esc(it.dispense_status || 'pending')}</span>
            </span>`
            )
            .join('')}
        </div>
      </div>`
      : '';

    return `
      <div class="mx-grid-main">
        <div class="mx-col-left">
          <div class="mx-card">
            <div class="mx-card-head">
              <h3>Reference Photo Sampler</h3>
              <div class="mx-btn-row">
                <select id="mx-sampler-aperture" class="mx-select-xs">
                  <option value="1" ${mState.samplerAperture === 1 ? 'selected' : ''}>1×1 px</option>
                  <option value="5" ${mState.samplerAperture === 5 ? 'selected' : ''}>5×5 px avg</option>
                  <option value="11" ${mState.samplerAperture === 11 ? 'selected' : ''}>11×11 px avg</option>
                </select>
                <label class="btn btn-xs btn-subtle" for="mx-sampler-upload">Load Image</label>
                <input id="mx-sampler-upload" class="sr-only" type="file" accept="image/*" />
              </div>
            </div>
            <canvas id="mx-sampler-canvas" width="420" height="200" class="mx-canvas"></canvas>
            <div class="mx-sampler-foot">
              <span class="tiny muted">Click anywhere (or drop an image) to sample target colour</span>
              <span class="mono tiny"><span id="mx-loupe-sw" class="mx-inline-sw" style="background:${esc(mState.targetHex)}"></span><span id="mx-loupe-hex">${esc(mState.targetHex)}</span></span>
            </div>
          </div>

          <div class="mx-card">
            <h3>Target Colour &amp; Batch Size</h3>
            <div class="mx-row-hex">
              <input id="mx-color-native" type="color" value="${esc(mState.targetHex)}" class="mx-color-well" />
              <div class="mx-field">
                <label class="tiny muted">Target Hex</label>
                <input id="mx-hex-input" type="text" value="${esc(mState.targetHex)}" class="mx-input mono" />
              </div>
              <div class="mx-field" style="max-width:90px">
                <label class="tiny muted">Light</label>
                <select id="mx-illuminant" class="mx-input">
                  <option value="D65" ${mState.illuminant === 'D65' ? 'selected' : ''}>D65</option>
                  <option value="D50" ${mState.illuminant === 'D50' ? 'selected' : ''}>D50</option>
                </select>
              </div>
            </div>

            <div class="mx-sliders">
              <label class="mx-slider-row">
                <span>Value (OKLCH L) <strong class="mono">${ok.L.toFixed(2)}</strong></span>
                <input id="mx-ok-l" type="range" min="0.15" max="0.96" step="0.01" value="${ok.L.toFixed(2)}" />
              </label>
              <label class="mx-slider-row">
                <span>Chroma <strong class="mono">${ok.C.toFixed(3)}</strong></span>
                <input id="mx-ok-c" type="range" min="0" max="0.30" step="0.005" value="${ok.C.toFixed(3)}" />
              </label>
              <label class="mx-slider-row">
                <span>Hue <strong class="mono">${Math.round(ok.H)}°</strong></span>
                <input id="mx-ok-h" type="range" min="0" max="360" step="1" value="${Math.round(ok.H)}" />
              </label>
            </div>

            <div class="mx-batch-row">
              ${[0.3, 0.75, 1.5, 3.0]
                .map((ml) => `<button type="button" class="pill ${Math.abs(mState.volumeMl - ml) < 0.01 ? 'active' : ''}" data-mx-batch="${ml}">${ml} mL</button>`)
                .join('')}
              <input id="mx-volume-input" type="number" step="0.05" min="0.05" max="50" value="${mState.volumeMl}" class="mx-input mx-vol-input" />
              <span class="tiny muted">mL</span>
            </div>
          </div>
        </div>

        <div class="mx-col-right">
          <div class="mx-card">
            <div class="mx-card-head">
              <div>
                <h3>Kubelka-Munk Spectral Recipe</h3>
                <p class="tiny muted">SciPy spectral solver · Saunderson oil gloss (k₁=${mState.config.saunderson_k1}, k₂=${mState.config.saunderson_k2})</p>
              </div>
              <span class="mx-pill ${matchCls}">${esc(matchTxt)}</span>
            </div>

            <div class="mx-swatch-stage">
              <div class="mx-split-swatch">
                <div class="mx-swatch-half" style="background:${esc(r?.target_hex || mState.targetHex)}">
                  <span class="mx-swatch-tag mono">Target ${esc(r?.target_hex || mState.targetHex)}</span>
                </div>
                <div class="mx-swatch-half right" style="background:${esc(r?.predicted_hex || '#777777')}">
                  <span class="mx-swatch-tag mono">Predicted ${esc(r?.predicted_hex || '—')}</span>
                </div>
              </div>
            </div>

            ${r?.out_of_gamut && r?.gamut_note ? `<div class="mx-banner mx-banner-err">${esc(r.gamut_note)}</div>` : ''}
            ${
              r?.quantum_warning
                ? `<div class="mx-banner mx-banner-warn">
                    <span>${esc(r.quantum_warning)}</span>
                    ${r.recommended_min_batch_ml ? `<button type="button" class="btn btn-xs btn-accent" data-mx-batch="${r.recommended_min_batch_ml}">Scale to ${r.recommended_min_batch_ml} mL</button>` : ''}
                  </div>`
                : ''
            }

            <table class="mx-table">
              <thead><tr><th>Ch</th><th>Pigment</th><th class="num">Share</th><th class="num">Volume</th><th class="num">Mass</th><th class="num">Stroke</th></tr></thead>
              <tbody>${rows || '<tr><td colspan="6" class="muted">No active channels</td></tr>'}</tbody>
            </table>

            <div class="mx-action-row">
              <button type="button" class="btn btn-accent mx-btn-dispense" id="mx-btn-dispense-remote">
                Dispense to Shed Palette (Remote)
              </button>
              <button type="button" class="btn btn-subtle" id="mx-btn-step-3d">Step Through in 3D Bench →</button>
              <button type="button" class="btn btn-subtle" id="mx-btn-save-swatch">Save Swatch</button>
            </div>
          </div>

          ${activeHtml}
        </div>
      </div>`;
  }

  function renderRackTab() {
    const cfg = mState.config;
    const barrelPresets = [
      { key: 'custom', label: 'Barrel Preset…' },
      { key: 'ind30', label: 'Industrial 30 cc (22.48 mm ID)' },
      { key: 'ind10', label: 'Industrial 10 cc (15.75 mm ID)' },
      { key: 'med20', label: 'Medical 20 mL (19.1 mm ID)' },
      { key: 'med10', label: 'Medical 10 mL (14.5 mm ID)' },
    ];
    const cards = mState.channels
      .map((ch) => {
        const pigOpts = mState.pigments
          .map((p) => `<option value="${p.id}" ${p.id === ch.pigment_id ? 'selected' : ''}>${esc(p.name)} (${esc(p.colour_index || '')})</option>`)
          .join('');
        const matchKey =
          Math.abs(ch.barrel_inner_diameter_mm - 22.48) < 0.1
            ? 'ind30'
            : Math.abs(ch.barrel_inner_diameter_mm - 15.75) < 0.1
              ? 'ind10'
              : Math.abs(ch.barrel_inner_diameter_mm - 19.1) < 0.1
                ? 'med20'
                : Math.abs(ch.barrel_inner_diameter_mm - 14.5) < 0.1
                  ? 'med10'
                  : 'custom';
        const presetOpts = barrelPresets
          .map((bp) => `<option value="${bp.key}" ${bp.key === matchKey ? 'selected' : ''}>${esc(bp.label)}</option>`)
          .join('');
        return `
          <div class="mx-card" data-mx-ch-card="${ch.id}">
            <div class="mx-card-head">
              <div class="mx-ch-title">
                <span class="mx-ch-swatch" style="background:${esc(ch.pigment?.display_hex || '#444')}"></span>
                <div>
                  <h4>${esc(ch.label)} · ${esc(ch.pigment?.name || 'Empty')}</h4>
                  <p class="tiny muted">${Number(ch.remaining_ml).toFixed(2)} / ${Number(ch.syringe_capacity_ml).toFixed(0)} cc · ID ${Number(ch.barrel_inner_diameter_mm).toFixed(2)} mm · pos ${Number(ch.current_position_mm).toFixed(1)} mm</p>
                </div>
              </div>
              <label class="tiny"><input type="checkbox" class="mx-ch-enabled" ${ch.enabled ? 'checked' : ''} /> On</label>
            </div>
            <div class="mx-level-track"><div class="mx-level-fill" style="width:${ch.remaining_pct}%;background:${esc(ch.pigment?.display_hex || '#555')}"></div></div>
            <div class="mx-ch-fields">
              <select class="mx-input mx-ch-pigment">${pigOpts}</select>
              <select class="mx-input mx-ch-preset">${presetOpts}</select>
              <div class="mx-ch-nums">
                <label class="tiny muted">Cap cc<input type="number" step="0.5" value="${ch.syringe_capacity_ml}" class="mx-input mx-ch-cap" /></label>
                <label class="tiny muted">Prime mm<input type="number" step="0.05" value="${ch.prime_mm}" class="mx-input mx-ch-prime" /></label>
                <label class="tiny muted">Retract mm<input type="number" step="0.05" value="${ch.retract_mm}" class="mx-input mx-ch-retract" /></label>
              </div>
            </div>
            <div class="mx-btn-row" style="margin-top:10px">
              <button type="button" class="btn btn-xs btn-accent mx-ch-save">Save</button>
              <button type="button" class="btn btn-xs btn-subtle mx-ch-home">Home</button>
              <button type="button" class="btn btn-xs btn-subtle mx-ch-jog" data-delta="-2">−2 mm</button>
              <button type="button" class="btn btn-xs btn-subtle mx-ch-jog" data-delta="2">+2 mm</button>
              <button type="button" class="btn btn-xs btn-subtle mx-ch-refill">Refill / Reset</button>
            </div>
          </div>`;
      })
      .join('');

    return `
      <div class="mx-card">
        <div class="mx-card-head">
          <div>
            <h3>Shed Readiness Interlock</h3>
            <p class="tiny muted">State: <strong>${esc(cfg.shed_armed_state)}</strong> · Uncap active syringes and seat the 4–6 mm waiting tray before arming.</p>
          </div>
          <div class="mx-btn-row">
            <button type="button" class="btn btn-xs btn-accent" id="mx-rack-arm">Arm Shed</button>
            <button type="button" class="btn btn-xs btn-subtle" id="mx-rack-disarm">Disarm (Caps On)</button>
          </div>
        </div>
      </div>
      <div class="mx-rack-grid">${cards}</div>`;
  }

  function renderCalibrationTab() {
    const cfg = mState.config;
    const ch = mState.channels.find((c) => c.id === mState.selectedCalChannelId) || mState.channels[0];
    const chOpts = mState.channels
      .map((c) => `<option value="${c.id}" ${c.id === ch?.id ? 'selected' : ''}>${esc(c.label)} — ${esc(c.pigment?.name || 'Empty')}</option>`)
      .join('');
    const pigOpts = mState.pigments
      .map((p) => `<option value="${p.id}">${esc(p.name)} (tint ${p.tinting_strength}×, v${p.calibration_version || 1})</option>`)
      .join('');
    const sesOpts = mState.sessions
      .map((s) => `<option value="${s.id}">${esc(s.name)} (predicted ${esc(s.predicted_hex)})</option>`)
      .join('');

    const scaleText = cfg.last_scale_reading_g != null ? `${Number(cfg.last_scale_reading_g).toFixed(2)} g` : '0.00 g';
    const calRows = mState.calibrations
      .map(
        (rec) => `
        <tr>
          <td class="mono tiny muted">${esc((rec.applied_at || '').slice(0, 16).replace('T', ' '))}</td>
          <td><strong>${esc(rec.kind)}</strong></td>
          <td>${esc(rec.channel_label || '')} ${esc(rec.pigment_name || '')}</td>
          <td>${esc(rec.notes || '')}</td>
          <td class="num">
            ${rec.rolled_back ? '<span class="tiny muted">Rolled back</span>' : `<button type="button" class="btn btn-xs btn-subtle mx-cal-rollback" data-cal-id="${rec.id}">Rollback</button>`}
          </td>
        </tr>`
      )
      .join('');

    let body = '';
    if (mState.calTab === 'gravimetric') {
      const estDens = ch?.pigment?.density_g_per_ml || 1.5;
      body = `
        <div class="mx-grid-two">
          <div class="mx-card">
            <h3>Virtual 0.01 g Pocket Scale (Synced to 3D Bench Scale)</h3>
            <div class="mx-scale-lcd mono">
              <div class="mx-scale-readout">${scaleText}</div>
              <div class="tiny">${cfg.last_scale_channel_label ? `Last shot: ${esc(cfg.last_scale_channel_label)}` : 'Tared — fire a simulated shot below'}</div>
            </div>
            <div class="mx-btn-row" style="margin-top:12px">
              <button type="button" class="btn btn-xs btn-subtle mx-sim-scale" data-ml="0.05">Weigh 0.05 mL</button>
              <button type="button" class="btn btn-xs btn-subtle mx-sim-scale" data-ml="0.20">Weigh 0.20 mL</button>
              <button type="button" class="btn btn-xs btn-subtle mx-sim-scale" data-ml="0.50">Weigh 0.50 mL</button>
            </div>
          </div>
          <div class="mx-card">
            <h3>Apply 3-Shot Gravimetric Fit</h3>
            <div class="mx-field"><label class="tiny muted">Channel</label><select id="mx-cal-ch" class="mx-input">${chOpts}</select></div>
            <div class="mx-shot-inputs">
              <label class="tiny">0.05 mL → g <input id="mx-shot-1" type="number" step="0.01" placeholder="${(0.05 * estDens).toFixed(2)}" class="mx-input" /></label>
              <label class="tiny">0.20 mL → g <input id="mx-shot-2" type="number" step="0.01" placeholder="${(0.20 * estDens).toFixed(2)}" class="mx-input" /></label>
              <label class="tiny">0.50 mL → g <input id="mx-shot-3" type="number" step="0.01" placeholder="${(0.50 * estDens).toFixed(2)}" class="mx-input" /></label>
            </div>
            <label class="check-row tiny" style="margin:8px 0"><input id="mx-cal-ooze" type="checkbox" /> Residual ooze observed (+0.25 mm retract)</label>
            <button type="button" class="btn btn-accent" id="mx-cal-grav-submit" ${mState.authenticated ? '' : 'disabled'}>Fit &amp; Save Calibration</button>
          </div>
        </div>`;
    } else if (mState.calTab === 'tinting') {
      body = `
        <div class="mx-grid-two">
          <div class="mx-card">
            <h3>Manual Tinting Strength (10:1 White Check)</h3>
            <div class="mx-field"><label class="tiny muted">Pigment</label><select id="mx-tint-pig" class="mx-input">${pigOpts}</select></div>
            <div class="mx-field"><label class="tiny muted">New Tinting Strength</label><input id="mx-tint-val" type="number" step="0.05" value="1.5" class="mx-input" /></div>
            <button type="button" class="btn btn-accent" id="mx-tint-submit" style="margin-top:10px" ${mState.authenticated ? '' : 'disabled'}>Update Tinting Strength</button>
          </div>
          <div class="mx-card">
            <h3>Post-Mix Visual Feedback</h3>
            <div class="mx-field"><label class="tiny muted">Recent Mix Session</label><select id="mx-fb-session" class="mx-input">${sesOpts || '<option>No saved mixes yet</option>'}</select></div>
            <div class="mx-row-hex" style="margin-top:8px">
              <input id="mx-fb-hex" type="color" value="#B8876D" class="mx-color-well" />
              <input id="mx-fb-notes" type="text" placeholder="e.g. mixed slightly warmer than predicted" class="mx-input" />
            </div>
            <button type="button" class="btn btn-accent" id="mx-fb-submit" style="margin-top:10px" ${mState.authenticated && mState.sessions.length ? '' : 'disabled'}>Refine From Swatch</button>
          </div>
        </div>`;
    } else {
      body = `
        <div class="mx-card">
          <h3>Import Spectral Reflectance R(λ) (400–700 nm, 10 nm step)</h3>
          <p class="tiny muted">Paste JSON (<code>{"reflectance":[...31 values...],"specular_mode":"SCE"}</code>) or CSV (<code>400,0.05</code> ... <code>700,0.68</code>).</p>
          <div class="mx-form-grid" style="margin-top:8px">
            <select id="mx-spec-pig" class="mx-input">${pigOpts}</select>
            <button type="button" class="btn btn-xs btn-subtle" id="mx-spec-sample">Fill Sample Ochre Scan</button>
          </div>
          <textarea id="mx-spec-data" rows="5" class="mx-input mono" style="margin-top:8px" placeholder='{"reflectance":[0.06, ...], "specular_mode":"SCE"}'></textarea>
          <button type="button" class="btn btn-accent" id="mx-spec-submit" style="margin-top:8px" ${mState.authenticated ? '' : 'disabled'}>Import &amp; Refit K(λ)/S(λ)</button>
        </div>`;
    }

    return `
      <div class="mx-subtabs" style="margin-bottom:12px">
        <button type="button" class="pill ${mState.calTab === 'gravimetric' ? 'active' : ''}" data-mx-caltab="gravimetric">0.01 g Scale Wizard</button>
        <button type="button" class="pill ${mState.calTab === 'tinting' ? 'active' : ''}" data-mx-caltab="tinting">Tinting &amp; Feedback</button>
        <button type="button" class="pill ${mState.calTab === 'spectral' ? 'active' : ''}" data-mx-caltab="spectral">Spectral CSV/JSON</button>
      </div>
      ${body}
      <div class="mx-card" style="margin-top:14px">
        <h3>Calibration Log (1-Click Rollback)</h3>
        <table class="mx-table">
          <thead><tr><th>Time</th><th>Kind</th><th>Target</th><th>Notes</th><th class="num">Action</th></tr></thead>
          <tbody>${calRows || '<tr><td colspan="5" class="muted">No calibration records applied yet.</td></tr>'}</tbody>
        </table>
      </div>`;
  }

  function renderRecipesTab() {
    if (!mState.sessions.length) {
      return '<div class="mx-card"><p class="muted">No saved or dispensed mixes yet. Pick a colour in Studio Mixer to create your first swatch.</p></div>';
    }
    const cards = mState.sessions
      .map(
        (s) => `
        <div class="mx-card">
          <div class="mx-split-swatch small">
            <div class="mx-swatch-half" style="background:${esc(s.target_hex)}"></div>
            <div class="mx-swatch-half right" style="background:${esc(s.predicted_hex)}"></div>
          </div>
          <div class="mx-card-head" style="margin-top:8px">
            <div>
              <h4>${esc(s.name)}</h4>
              <p class="tiny muted">${Number(s.requested_volume_ml).toFixed(2)} mL · ΔE00 ${s.predicted_delta_e00} · ${esc(s.status)}</p>
            </div>
            <button type="button" class="btn btn-xs btn-subtle mx-star-btn" data-ses-id="${s.id}">${s.starred ? '★' : '☆'}</button>
          </div>
          <div class="mx-btn-row" style="margin-top:8px">
            <button type="button" class="btn btn-xs btn-subtle mx-load-ses" data-hex="${esc(s.target_hex)}" data-vol="${s.requested_volume_ml}">Open in Mixer</button>
            <button type="button" class="btn btn-xs btn-accent mx-redispense-ses" data-ses-id="${s.id}">Dispense Again</button>
          </div>
        </div>`
      )
      .join('');
    return `<div class="mx-rack-grid">${cards}</div>`;
  }

  function renderBenchToolbarHtml() {
    const chOpts = mState.channels
      .map((c, idx) => `<option value="${idx}" ${idx === mState.isoChannelIdx ? 'selected' : ''}>${esc(c.label)} (${Math.round(c.syringe_capacity_ml)}cc · ${esc(c.pigment?.colour_index || '—')})</option>`)
      .join('');
    const showChPicker = mState.isoCamera !== 'whole' && mState.isoCamera !== 'electronics';

    return `
      <div class="mx-subtabs">
        <button type="button" class="pill ${mState.isoMode === 'bench' ? 'active' : ''}" data-iso-mode="bench">Bench &amp; Step-Through</button>
        <button type="button" class="pill ${mState.isoMode === 'design' ? 'active' : ''}" data-iso-mode="design">Design Checks (6)</button>
        <button type="button" class="pill ${mState.isoMode === 'assembly' ? 'active' : ''}" data-iso-mode="assembly">Assembly (7 Steps)</button>
        <button type="button" class="pill ${mState.isoMode === 'troubleshoot' ? 'active' : ''}" data-iso-mode="troubleshoot">Troubleshooting (8)</button>
      </div>
      <div class="mx-btn-row">
        <button type="button" class="btn btn-xs ${mState.isoCamera === 'whole' ? 'btn-accent' : 'btn-subtle'}" data-iso-cam="whole">Whole Setup</button>
        <button type="button" class="btn btn-xs ${mState.isoCamera === 'plunger' ? 'btn-accent' : 'btn-subtle'}" data-iso-cam="plunger">Plunger &amp; Carriage</button>
        <button type="button" class="btn btn-xs ${mState.isoCamera === 'thrust' ? 'btn-accent' : 'btn-subtle'}" data-iso-cam="thrust">Motor &amp; Thrust</button>
        <button type="button" class="btn btn-xs ${mState.isoCamera === 'nozzle' ? 'btn-accent' : 'btn-subtle'}" data-iso-cam="nozzle">Cradle &amp; Nozzle</button>
        <button type="button" class="btn btn-xs ${mState.isoCamera === 'cassette' ? 'btn-accent' : 'btn-subtle'}" data-iso-cam="cassette">Full Cassette</button>
        <button type="button" class="btn btn-xs ${mState.isoCamera === 'electronics' ? 'btn-accent' : 'btn-subtle'}" data-iso-cam="electronics">Electronics</button>
        ${showChPicker ? `<select id="mx-iso-ch-select" class="mx-select-xs">${chOpts}</select>` : ''}
        <button type="button" class="btn btn-xs btn-subtle" id="mx-iso-zoom-in" title="Zoom in">+</button>
        <button type="button" class="btn btn-xs btn-subtle" id="mx-iso-zoom-out" title="Zoom out">−</button>
        <button type="button" class="btn btn-xs btn-subtle" id="mx-iso-reset-cam">Reset Iso</button>
        <button type="button" class="btn btn-xs btn-subtle" data-mx-subtab="option3">v2 Drum Concept →</button>
      </div>`;
  }

  // --- Option 3 Alternative View: 1-Syringe Captive-Screw Carousel (3D) ---

  function renderOpt3ToolbarHtml() {
    return `
      <div class="mx-subtabs">
        <button type="button" class="pill ${mState.opt3Mode === 'animate' ? 'active' : ''}" data-opt3-mode="animate">Concept Animation (8 Stages)</button>
        <button type="button" class="pill ${mState.opt3Mode === 'limitations' ? 'active' : ''}" data-opt3-mode="limitations">Limitations Solved (6)</button>
        <button type="button" class="pill ${mState.opt3Mode === 'assembly' ? 'active' : ''}" data-opt3-mode="assembly">1-Syringe Build (6 Steps)</button>
      </div>
      <div class="mx-btn-row">
        <button type="button" class="btn btn-xs ${mState.opt3Camera === 'whole' ? 'btn-accent' : 'btn-subtle'}" data-opt3-cam="whole">Whole Rig</button>
        <button type="button" class="btn btn-xs ${mState.opt3Camera === 'clutch' ? 'btn-accent' : 'btn-subtle'}" data-opt3-cam="clutch">Blender Clutch</button>
        <button type="button" class="btn btn-xs ${mState.opt3Camera === 'bearing' ? 'btn-accent' : 'btn-subtle'}" data-opt3-cam="bearing">Drum &amp; Bearing</button>
        <button type="button" class="btn btn-xs ${mState.opt3Camera === 'dropzone' ? 'btn-accent' : 'btn-subtle'}" data-opt3-cam="dropzone">Drop Zone</button>
        <button type="button" class="btn btn-xs btn-subtle" id="mx-opt3-zoom-in" title="Zoom in">+</button>
        <button type="button" class="btn btn-xs btn-subtle" id="mx-opt3-zoom-out" title="Zoom out">−</button>
        <button type="button" class="btn btn-xs btn-subtle" id="mx-opt3-reset-cam">Reset</button>
        <button type="button" class="btn btn-xs btn-subtle" data-mx-subtab="simulator">← v1 Linear Build</button>
      </div>`;
  }

  function renderOpt3SideInspector() {
    const part = mState.opt3SelectedPart ? OPT3_PART_CATALOG[mState.opt3SelectedPart] : null;
    const partCard = part
      ? `
      <div class="mx-iso-part-card">
        <div class="mx-card-head" style="margin-bottom:4px">
          <h4>Part Inspector: ${esc(part.name)}</h4>
          <div class="mx-btn-row">
            ${part.limitationId ? `<button type="button" class="btn btn-xs btn-subtle" id="mx-opt3-jump-lim" data-lim="${esc(part.limitationId)}">See Limitation →</button>` : ''}
            <button type="button" class="btn btn-xs btn-subtle" id="mx-opt3-clear-sel">Clear</button>
          </div>
        </div>
        <p class="tiny" style="margin:0 0 4px 0"><strong>Hardware:</strong> ${esc(part.spec)}</p>
        <p class="tiny muted" style="margin:0">${esc(part.role)}</p>
      </div>`
      : `
      <div class="mx-iso-part-card">
        <h4 style="margin:0 0 4px 0">Part Inspector</h4>
        <p class="tiny muted" style="margin:0">Tap or click any 3D part (Bendix spring, teal blender clutch, V-fork, 96 mm bearing, GT2 belt, or 3-driver Manta M8P) to inspect specs.</p>
      </div>`;

    if (mState.opt3Mode === 'limitations') {
      const lim = OPT3_LIMITATIONS.find((x) => x.id === mState.opt3LimitationId) || OPT3_LIMITATIONS[0];
      const list = OPT3_LIMITATIONS.map(
        (sc) => `<button type="button" class="mx-fault-item ${sc.id === lim.id ? 'active' : ''} sev-${esc(sc.severity)}" data-opt3-lim="${esc(sc.id)}">${esc(sc.title)}</button>`
      ).join('');
      return `
        <div class="mx-card mx-iso-side">
          <h3>v2 Rotating Drum Limitations Solved (6)</h3>
          <p class="tiny muted" style="margin:0">Each real-world limitation below zooms straight onto the 3D CAD fix.</p>
          <div class="mx-fault-list">${list}</div>
          <div class="mx-iso-fault-detail">
            <h4>${esc(lim.title)}</h4>
            <p class="tiny" style="margin:4px 0"><strong>Risk / Constraint:</strong> ${esc(lim.problem)}</p>
            <div class="mx-iso-mech-note"><strong>3D CAD Solution:</strong> ${esc(lim.fix)}</div>
          </div>
          ${partCard}
        </div>`;
    }

    if (mState.opt3Mode === 'assembly') {
      const st = OPT3_ASSEMBLY_STEPS[mState.opt3AssemblyStep];
      const dots = OPT3_ASSEMBLY_STEPS.map(
        (s, i) => `<button type="button" class="mx-step-dot ${i === mState.opt3AssemblyStep ? 'active' : ''}" data-opt3-astep="${i}">${s.stepNum}</button>`
      ).join('');
      return `
        <div class="mx-card mx-iso-side">
          <div class="mx-card-head">
            <h3>1-Syringe Build (${st.stepNum}/${OPT3_ASSEMBLY_STEPS.length})</h3>
            <div class="mx-btn-row">
              <button type="button" class="btn btn-xs btn-subtle" id="mx-opt3-aprev">← Prev</button>
              <button type="button" class="btn btn-xs btn-accent" id="mx-opt3-anext">Next →</button>
            </div>
          </div>
          <div class="mx-step-dots">${dots}</div>
          <label class="mx-slider-row" style="margin:6px 0">
            <span>Exploded 3D View <strong class="mono" id="mx-opt3-explode-val">${Math.round(mState.opt3Explode * 100)}%</strong></span>
            <input id="mx-opt3-explode" type="range" min="0" max="1" step="0.05" value="${mState.opt3Explode.toFixed(2)}" />
          </label>
          <h4 class="mx-iso-step-title">${esc(st.title)}</h4>
          <div class="mx-iso-parts-list">
            <div class="tiny muted">Parts for this step:</div>
            <ul>${st.parts.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
          </div>
          <p class="tiny" style="margin:4px 0"><strong>Tool:</strong> ${esc(st.tool)}</p>
          <div class="mx-iso-mech-note"><strong>Build tip:</strong> ${esc(st.tip)}</div>
          ${partCard}
        </div>`;
    }

    // Default: Concept Animation (8 Stages)
    const st = OPT3_ANIM_STAGES[mState.opt3StageIdx] || OPT3_ANIM_STAGES[0];
    const chips = OPT3_ANIM_STAGES.map(
      (s, i) => `<button type="button" class="mx-step-chip mx-opt3-stage-chip ${i === mState.opt3StageIdx ? 'current' : i < mState.opt3StageIdx ? 'done' : ''}" data-opt3-stage="${i}">${s.num}. ${esc(s.label)}</button>`
    ).join('');

    return `
      <div class="mx-card mx-iso-side">
        <div class="mx-card-head">
          <div>
            <h3>Concept Animation (<span id="mx-opt3-stage-num">${st.num}</span>/${OPT3_ANIM_STAGES.length})</h3>
            <p class="tiny muted">Deferred v2 single-pile concept — 1-syringe M1 proof rig (3 motors, 0 drum wires)</p>
          </div>
        </div>

        <div class="mx-btn-row">
          <button type="button" class="btn btn-accent" id="mx-opt3-play">${mState.opt3Playing ? '⏸ Pause' : '▶ Play Loop'}</button>
          <button type="button" class="btn btn-subtle" id="mx-opt3-next">Next Step →</button>
          <button type="button" class="btn btn-xs btn-subtle" id="mx-opt3-reset-anim">Reset</button>
        </div>

        <div class="mx-step-pills" id="mx-opt3-stage-pills">${chips}</div>

        <div class="mx-iso-step-box" id="mx-opt3-stage-box">
          <h4 class="mx-iso-step-title" id="mx-opt3-stage-title">${st.num}. ${esc(st.label)}</h4>
          <p class="mx-iso-copy" id="mx-opt3-stage-summary">${esc(st.summary)}</p>
          <div class="mx-iso-mech-note" id="mx-opt3-stage-mech" style="margin-top:6px"><strong>What happens mechanically:</strong> ${esc(st.mechanical)}</div>
        </div>

        <div class="mx-opt3-tel-row mono tiny">
          <span class="mx-opt3-tel">Drum <strong id="mx-opt3-tel-deg">${mState.opt3LiveDrumDeg}°</strong></span>
          <span class="mx-opt3-tel">Clutch <strong id="mx-opt3-tel-clutch">${mState.opt3LiveClutchMm} mm</strong></span>
          <span class="mx-opt3-tel">Spring <strong id="mx-opt3-tel-spring">${mState.opt3LiveSpringMm} mm</strong></span>
        </div>

        ${partCard}
      </div>`;
  }

  function renderOpt3BottomControls() {
    const drumVal = mState.opt3ManualDrumDeg !== null ? mState.opt3ManualDrumDeg : mState.opt3LiveDrumDeg;
    const clutchVal = mState.opt3ManualClutchMm !== null ? mState.opt3ManualClutchMm : mState.opt3LiveClutchMm;
    return `
      <div class="mx-card">
        <div class="mx-card-head">
          <div>
            <h3>Interactive Concept &amp; Limitation Controls</h3>
            <p class="tiny muted">Keep it playing, or toggle stress tests &amp; drag sliders below to test clearances directly in 3D.</p>
          </div>
          <div class="mx-btn-row">
            <button type="button" class="btn btn-xs ${mState.opt3TipOnTip ? 'btn-accent' : 'btn-subtle'}" id="mx-opt3-toggle-tip">${mState.opt3TipOnTip ? '✓ Tip-on-Tip Spring Test' : 'Tip-on-Tip Spring Test'}</button>
            <button type="button" class="btn btn-xs ${mState.opt3ShowGhosts ? 'btn-accent' : 'btn-subtle'}" id="mx-opt3-toggle-ghosts">${mState.opt3ShowGhosts ? '✓ Ghost Slots 2–6' : 'Ghost Slots 2–6'}</button>
            <button type="button" class="btn btn-xs ${mState.opt3ShowA1Plate ? 'btn-accent' : 'btn-subtle'}" id="mx-opt3-toggle-plate">${mState.opt3ShowA1Plate ? '✓ 180 mm A1 mini Bed' : '180 mm A1 mini Bed'}</button>
            <button type="button" class="btn btn-xs ${mState.opt3CapInstalled ? 'mx-btn-danger' : 'btn-subtle'}" id="mx-opt3-toggle-cap">${mState.opt3CapInstalled ? 'Remove CH1 Cap' : 'Put Cap On CH1'}</button>
          </div>
        </div>
        <div class="mx-opt3-scrub-grid">
          <label class="mx-slider-row">
            <span>Manual Drum Angle <strong class="mono" id="mx-opt3-drum-val">${Math.round(drumVal)}°</strong></span>
            <input id="mx-opt3-drum-slider" type="range" min="0" max="360" step="1" value="${Math.round(drumVal)}" />
          </label>
          <label class="mx-slider-row">
            <span>Manual Clutch Drop <strong class="mono" id="mx-opt3-clutch-val">${Number(clutchVal).toFixed(1)} mm</strong></span>
            <input id="mx-opt3-clutch-slider" type="range" min="0" max="17" step="0.2" value="${Number(clutchVal).toFixed(1)}" />
          </label>
        </div>
        <div class="mx-opt3-compare-strip tiny">
          <span><strong>3 vs. 7 motors</strong> (5 spare Manta slots)</span>
          <span><strong>0 wires</strong> on spinning drum</span>
          <span><strong>174 mm OD</strong> (3 mm A1 mini margin)</span>
          <span><strong>0 N</strong> thrust on bearing</span>
        </div>
      </div>`;
  }

  function updateOpt3TelemetryDom({ stageIdx, drumDeg, clutchMm, springMm }) {
    mState.opt3LiveDrumDeg = drumDeg;
    mState.opt3LiveClutchMm = clutchMm;
    mState.opt3LiveSpringMm = springMm;

    const degEl = mountEl.querySelector('#mx-opt3-tel-deg');
    const clEl = mountEl.querySelector('#mx-opt3-tel-clutch');
    const spEl = mountEl.querySelector('#mx-opt3-tel-spring');
    if (degEl) degEl.textContent = `${drumDeg}°`;
    if (clEl) clEl.textContent = `${clutchMm.toFixed(1)} mm`;
    if (spEl) spEl.textContent = `${springMm.toFixed(1)} mm`;

    if (mState.opt3ManualDrumDeg === null) {
      const ds = mountEl.querySelector('#mx-opt3-drum-slider');
      const dv = mountEl.querySelector('#mx-opt3-drum-val');
      if (ds && document.activeElement !== ds) ds.value = String(drumDeg);
      if (dv) dv.textContent = `${drumDeg}°`;
    }
    if (mState.opt3ManualClutchMm === null) {
      const cs = mountEl.querySelector('#mx-opt3-clutch-slider');
      const cv = mountEl.querySelector('#mx-opt3-clutch-val');
      if (cs && document.activeElement !== cs) cs.value = clutchMm.toFixed(1);
      if (cv) cv.textContent = `${clutchMm.toFixed(1)} mm`;
    }

    if (stageIdx !== mState.opt3StageIdx && mState.opt3Mode === 'animate') {
      mState.opt3StageIdx = stageIdx;
      const st = OPT3_ANIM_STAGES[stageIdx];
      if (!st) return;
      const numEl = mountEl.querySelector('#mx-opt3-stage-num');
      const titleEl = mountEl.querySelector('#mx-opt3-stage-title');
      const sumEl = mountEl.querySelector('#mx-opt3-stage-summary');
      const mechEl = mountEl.querySelector('#mx-opt3-stage-mech');
      if (numEl) numEl.textContent = String(st.num);
      if (titleEl) titleEl.textContent = `${st.num}. ${st.label}`;
      if (sumEl) sumEl.textContent = st.summary;
      if (mechEl) mechEl.innerHTML = `<strong>What happens mechanically:</strong> ${esc(st.mechanical)}`;
      mountEl.querySelectorAll('.mx-opt3-stage-chip').forEach((chip, i) => {
        chip.classList.toggle('current', i === stageIdx);
        chip.classList.toggle('done', i < stageIdx);
      });
    }
  }

  // Smart UI refresh: preserves the live 60fps Three.js WebGL canvas seamlessly!
  function refreshUI() {
    if (!mountEl || !mState.config) return;

    if (mState.subTab === 'simulator' && isoRenderer && mountEl.querySelector('#mx-iso-host')) {
      const topSlot = mountEl.querySelector('#mx-top-slot');
      const toolbarSlot = mountEl.querySelector('#mx-iso-toolbar-slot');
      const sideSlot = mountEl.querySelector('#mx-iso-side-slot');
      const bottomSlot = mountEl.querySelector('#mx-bench-bottom-slot');
      if (topSlot && toolbarSlot && sideSlot && bottomSlot) {
        topSlot.innerHTML = renderStatusBar();
        toolbarSlot.innerHTML = renderBenchToolbarHtml();
        sideSlot.innerHTML = renderBenchSideInspector();
        bottomSlot.innerHTML = renderBenchBottomControls();
        bindAllEvents();
        syncIsoState();
        return;
      }
    }

    if (mState.subTab === 'option3' && opt3Renderer && mountEl.querySelector('#mx-opt3-host')) {
      const topSlot = mountEl.querySelector('#mx-top-slot');
      const toolbarSlot = mountEl.querySelector('#mx-opt3-toolbar-slot');
      const sideSlot = mountEl.querySelector('#mx-opt3-side-slot');
      const bottomSlot = mountEl.querySelector('#mx-opt3-bottom-slot');
      if (topSlot && toolbarSlot && sideSlot && bottomSlot) {
        topSlot.innerHTML = renderStatusBar();
        toolbarSlot.innerHTML = renderOpt3ToolbarHtml();
        sideSlot.innerHTML = renderOpt3SideInspector();
        bottomSlot.innerHTML = renderOpt3BottomControls();
        bindAllEvents();
        syncOpt3State();
        return;
      }
    }

    if (mState.subTab !== 'simulator') destroyIso();
    if (mState.subTab !== 'option3') destroyOpt3();

    if (mState.subTab === 'option3') {
      mountEl.innerHTML = `
        <div class="mx-shell">
          <div id="mx-top-slot">${renderStatusBar()}</div>
          <div class="mx-iso-toolbar" id="mx-opt3-toolbar-slot">${renderOpt3ToolbarHtml()}</div>
          <div class="mx-iso-layout">
            <div class="mx-card mx-iso-stage-card">
              <div id="mx-opt3-host" class="mx-iso-host"></div>
              <div class="mx-iso-stage-foot tiny muted">
                <span>Drag to orbit · Scroll or +/− to zoom · Tap any part to inspect</span>
                <span>v2 Rotating Drum Concept (Deferred from v1)</span>
              </div>
            </div>
            <div id="mx-opt3-side-slot">${renderOpt3SideInspector()}</div>
          </div>
          <div id="mx-opt3-bottom-slot" class="mx-bench-bottom">${renderOpt3BottomControls()}</div>
        </div>`;

      opt3HostEl = mountEl.querySelector('#mx-opt3-host');
      opt3Renderer = createOption3CarouselRenderer({
        container: opt3HostEl,
        getLiveState: () => ({ config: mState.config, channels: mState.channels }),
        onSelect: (info) => {
          if (info.partId) mState.opt3SelectedPart = info.partId;
          refreshUI();
        },
        onStateTick: (info) => updateOpt3TelemetryDom(info),
      });
      syncOpt3State();
      opt3Renderer.start();
      bindAllEvents();
      return;
    }

    if (mState.subTab === 'simulator') {
      mountEl.innerHTML = `
        <div class="mx-shell">
          <div id="mx-top-slot">${renderStatusBar()}</div>
          <div class="mx-iso-toolbar" id="mx-iso-toolbar-slot">${renderBenchToolbarHtml()}</div>
          <div class="mx-iso-layout">
            <div class="mx-card mx-iso-stage-card">
              <div id="mx-iso-host" class="mx-iso-host"></div>
              <div class="mx-iso-stage-foot tiny muted">
                <span>Drag to orbit · Scroll or +/− to zoom · Click any physical part to inspect</span>
                <span>Auto-fit Orthographic Isometric CAD</span>
              </div>
            </div>
            <div id="mx-iso-side-slot">${renderBenchSideInspector()}</div>
          </div>
          <div id="mx-bench-bottom-slot" class="mx-bench-bottom">${renderBenchBottomControls()}</div>
        </div>`;

      isoHostEl = mountEl.querySelector('#mx-iso-host');
      isoRenderer = createIsometricBlueprintRenderer({
        container: isoHostEl,
        getLiveState: () => ({ config: mState.config, channels: mState.channels }),
        onSelect: (info) => {
          if (info.partId) mState.isoSelectedPart = info.partId;
          if (info.chIdx != null) mState.isoChannelIdx = info.chIdx;
          refreshUI();
        },
        onStateTick: (info) => updateIsoTelemetryDom(info),
      });
      syncIsoState();
      isoRenderer.start();
      bindAllEvents();
      return;
    }

    let content = '';
    if (mState.subTab === 'studio') content = renderStudioTab();
    else if (mState.subTab === 'rack') content = renderRackTab();
    else if (mState.subTab === 'calibration') content = renderCalibrationTab();
    else content = renderRecipesTab();

    mountEl.innerHTML = `<div class="mx-shell">${renderStatusBar()}${content}</div>`;
    bindAllEvents();
    drawSamplerCanvas();
  }

  function drawSamplerCanvas() {
    const canvas = mountEl.querySelector('#mx-sampler-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const w = canvas.width;
    const h = canvas.height;

    if (mState.samplerImage) {
      ctx.fillStyle = '#777777';
      ctx.fillRect(0, 0, w, h);
      const scale = Math.min(w / mState.samplerImage.width, h / mState.samplerImage.height);
      const dw = mState.samplerImage.width * scale;
      const dh = mState.samplerImage.height * scale;
      ctx.drawImage(mState.samplerImage, (w - dw) / 2, (h - dh) / 2, dw, dh);
      return;
    }

    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#505A61');
    bg.addColorStop(0.55, '#74695B');
    bg.addColorStop(1, '#3B312A');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const sphere = ctx.createRadialGradient(w * 0.3, h * 0.42, 8, w * 0.34, h * 0.48, 60);
    sphere.addColorStop(0, '#F0D3B4');
    sphere.addColorStop(0.45, '#C89275');
    sphere.addColorStop(0.85, '#7B4A37');
    sphere.addColorStop(1, '#3B241C');
    ctx.fillStyle = sphere;
    ctx.beginPath();
    ctx.arc(w * 0.34, h * 0.48, 54, 0, Math.PI * 2);
    ctx.fill();

    const olive = ctx.createRadialGradient(w * 0.65, h * 0.38, 6, w * 0.68, h * 0.45, 56);
    olive.addColorStop(0, '#8B9556');
    olive.addColorStop(0.55, '#586238');
    olive.addColorStop(1, '#2A321F');
    ctx.fillStyle = olive;
    ctx.beginPath();
    ctx.ellipse(w * 0.68, h * 0.45, 48, 42, -0.25, 0, Math.PI * 2);
    ctx.fill();

    const jar = ctx.createRadialGradient(w * 0.5, h * 0.6, 4, w * 0.52, h * 0.66, 36);
    jar.addColorStop(0, '#5C83D6');
    jar.addColorStop(0.6, '#284BB4');
    jar.addColorStop(1, '#182451');
    ctx.fillStyle = jar;
    ctx.beginPath();
    ctx.arc(w * 0.52, h * 0.66, 30, 0, Math.PI * 2);
    ctx.fill();
  }

  function sampleCanvasAt(canvas, event) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const rect = canvas.getBoundingClientRect();
    const cx = Math.floor(((event.clientX - rect.left) / rect.width) * canvas.width);
    const cy = Math.floor(((event.clientY - rect.top) / rect.height) * canvas.height);
    const half = Math.floor(mState.samplerAperture / 2);
    const x0 = Math.max(0, cx - half);
    const y0 = Math.max(0, cy - half);
    const x1 = Math.min(canvas.width - 1, cx + half);
    const y1 = Math.min(canvas.height - 1, cy + half);
    const data = ctx.getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < data.length; i += 4) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n++;
    }
    const h = (v) => Math.round(v / Math.max(n, 1)).toString(16).padStart(2, '0').toUpperCase();
    return `#${h(r)}${h(g)}${h(b)}`;
  }

  function loadSamplerFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        mState.samplerImage = img;
        drawSamplerCanvas();
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  function bindAllEvents() {
    mountEl.querySelectorAll('[data-mx-subtab]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        mState.subTab = btn.dataset.mxSubtab;
        refreshUI();
      });
    });

    mountEl.querySelectorAll('[data-mx-caltab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.calTab = btn.dataset.mxCaltab;
        refreshUI();
      });
    });

    mountEl.querySelector('#mx-btn-estop')?.addEventListener('click', handleEmergencyStop);
    mountEl.querySelector('#mx-banner-disarm')?.addEventListener('click', async () => {
      if (mState.authenticated) applyStatePayload(await api.disarmMixerShed());
      else mState.config.shed_armed_state = 'disarmed';
      refreshUI();
    });

    // --- Unified Virtual Shed Bench 3D Toolbar & Step-Through Events ---
    mountEl.querySelectorAll('[data-iso-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.isoMode = btn.dataset.isoMode;
        if (mState.isoMode === 'design') {
          const dc = V1_DESIGN_CHECKS.find((x) => x.id === mState.isoDesignCheckId) || V1_DESIGN_CHECKS[0];
          mState.isoCamera = dc.camera;
          mState.isoExplode = 0;
        } else if (mState.isoMode === 'assembly') {
          const st = ASSEMBLY_STEPS[mState.isoAssemblyStep];
          mState.isoCamera = st.camera;
          mState.isoExplode = st.explode;
        } else if (mState.isoMode === 'troubleshoot') {
          const f = FAULT_SCENARIOS.find((x) => x.id === mState.isoFaultId);
          if (f) mState.isoCamera = f.camera;
        } else {
          mState.isoCamera = 'whole';
          mState.isoExplode = 0;
        }
        refreshUI();
      });
    });

    mountEl.querySelectorAll('[data-iso-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.isoCamera = btn.dataset.isoCam;
        isoRenderer?.setCameraPreset(mState.isoCamera, mState.isoChannelIdx);
        refreshUI();
      });
    });

    mountEl.querySelector('#mx-iso-ch-select')?.addEventListener('change', (e) => {
      mState.isoChannelIdx = Number(e.target.value);
      mState.isoManualStrokeMm = null;
      isoRenderer?.setCameraPreset(mState.isoCamera, mState.isoChannelIdx);
      refreshUI();
    });

    mountEl.querySelectorAll('[data-iso-dcheck]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.isoDesignCheckId = btn.dataset.isoDcheck;
        const dc = V1_DESIGN_CHECKS.find((x) => x.id === mState.isoDesignCheckId);
        if (dc) {
          mState.isoCamera = dc.camera;
          if (dc.demoHint === 'cycle') {
            mState.isoCyclePlaying = true;
          }
          if (dc.demoHint === 'latches') {
            mState.isoLatchesOpen = true;
          }
          if (dc.demoHint === 'plate') {
            mState.isoShowA1Plate = true;
          }
        }
        refreshUI();
      });
    });

    const toggleCycleFn = () => {
      mState.isoCyclePlaying = !mState.isoCyclePlaying;
      refreshUI();
    };
    mountEl.querySelector('#mx-iso-toggle-cycle')?.addEventListener('click', toggleCycleFn);
    mountEl.querySelector('#mx-iso-cycle-play')?.addEventListener('click', toggleCycleFn);
    mountEl.querySelector('#mx-iso-cycle-next')?.addEventListener('click', () => {
      mState.isoCyclePlaying = false;
      mState.isoCycleStageIdx = (mState.isoCycleStageIdx + 1) % V1_PLUNGER_CYCLE_STAGES.length;
      isoRenderer?.jumpToCycleStage(mState.isoCycleStageIdx);
      refreshUI();
    });
    mountEl.querySelectorAll('[data-iso-cycle-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.isoCyclePlaying = false;
        mState.isoCycleStageIdx = Number(btn.dataset.isoCycleStage);
        isoRenderer?.jumpToCycleStage(mState.isoCycleStageIdx);
        refreshUI();
      });
    });

    mountEl.querySelector('#mx-iso-toggle-cutaway')?.addEventListener('click', () => {
      mState.isoCutaway = !mState.isoCutaway;
      refreshUI();
    });
    mountEl.querySelector('#mx-iso-toggle-latches')?.addEventListener('click', () => {
      mState.isoLatchesOpen = !mState.isoLatchesOpen;
      refreshUI();
    });
    mountEl.querySelector('#mx-iso-toggle-slop')?.addEventListener('click', () => {
      mState.isoSlopTest = !mState.isoSlopTest;
      if (mState.isoSlopTest) {
        mState.isoCyclePlaying = true;
        mState.isoCamera = 'plunger';
      }
      refreshUI();
    });
    mountEl.querySelector('#mx-iso-toggle-plate')?.addEventListener('click', () => {
      mState.isoShowA1Plate = !mState.isoShowA1Plate;
      refreshUI();
    });

    mountEl.querySelector('#mx-iso-stroke-slider')?.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      mState.isoManualStrokeMm = val;
      const lbl = mountEl.querySelector('#mx-iso-stroke-val');
      const maxS = mState.isoLiveMaxStrokeMm || (mState.isoChannelIdx === 0 ? 75.6 : 51.5);
      const capMl = Number(mState.channels[mState.isoChannelIdx]?.syringe_capacity_ml) || (mState.isoChannelIdx === 0 ? 30.0 : 10.0);
      const remMl = Math.max(0, ((maxS - val) / maxS) * capMl);
      if (lbl) lbl.textContent = `${val.toFixed(1)} / ${maxS.toFixed(1)} mm (${remMl.toFixed(1)} mL)`;
      if (isoRenderer) {
        isoRenderer.state.manualStrokeMm = val;
        if (mState.isoCamera === 'plunger') isoRenderer.refit();
      }
    });
    mountEl.querySelector('#mx-iso-stroke-live')?.addEventListener('click', () => {
      mState.isoManualStrokeMm = null;
      refreshUI();
    });

    mountEl.querySelector('#mx-iso-zoom-in')?.addEventListener('click', () => isoRenderer?.zoomBy(1.18));
    mountEl.querySelector('#mx-iso-zoom-out')?.addEventListener('click', () => isoRenderer?.zoomBy(0.84));
    mountEl.querySelector('#mx-iso-reset-cam')?.addEventListener('click', () => isoRenderer?.resetOrbit());

    mountEl.querySelector('#mx-bench-start-step')?.addEventListener('click', startBenchStepThrough);
    mountEl.querySelector('#mx-bench-next-step')?.addEventListener('click', advanceBenchStep);
    mountEl.querySelector('#mx-bench-reset-step')?.addEventListener('click', resetBenchStepThrough);
    mountEl.querySelector('#mx-bench-run-auto')?.addEventListener('click', () => handleDispense('remote_tray'));

    mountEl.querySelectorAll('[data-iso-focus-ch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.isoChannelIdx = Number(btn.dataset.isoFocusCh);
        mState.isoCamera = 'cassette';
        isoRenderer?.setCameraPreset('cassette', mState.isoChannelIdx);
        refreshUI();
      });
    });

    mountEl.querySelector('#mx-bench-weigh-ch1')?.addEventListener('click', async () => {
      const ch = mState.channels[mState.isoChannelIdx] || mState.channels[0];
      if (!ch) return;
      if (mState.authenticated) {
        const res = await api.simulateMixerScaleShot(ch.id, 0.2);
        applyStatePayload(res.state);
        setBanner('ok', `3D Pocket Scale weighed ${res.shot.measured_g.toFixed(2)} g for ${ch.label} (0.20 mL).`);
      } else {
        const dens = ch.pigment?.density_g_per_ml || 1.5;
        const mass = Number((0.2 * dens * (0.985 + Math.random() * 0.03)).toFixed(2));
        mState.config.last_scale_reading_g = mass;
        mState.config.last_scale_channel_label = ch.label;
        pushLocalWireLog('SIM', `3D SCALE: ${ch.label} 0.20 mL -> ${mass.toFixed(2)} g`);
        setBanner('ok', `3D Pocket Scale weighed ${mass.toFixed(2)} g for ${ch.label} (check front-left scale LCD!).`);
      }
      refreshUI();
    });

    // Assembly steps & live exploded slider (zero DOM rebuild on slider drag!)
    mountEl.querySelector('#mx-iso-aprev')?.addEventListener('click', () => {
      mState.isoAssemblyStep = (mState.isoAssemblyStep - 1 + ASSEMBLY_STEPS.length) % ASSEMBLY_STEPS.length;
      const st = ASSEMBLY_STEPS[mState.isoAssemblyStep];
      mState.isoCamera = st.camera;
      mState.isoExplode = st.explode;
      refreshUI();
    });
    mountEl.querySelector('#mx-iso-anext')?.addEventListener('click', () => {
      mState.isoAssemblyStep = (mState.isoAssemblyStep + 1) % ASSEMBLY_STEPS.length;
      const st = ASSEMBLY_STEPS[mState.isoAssemblyStep];
      mState.isoCamera = st.camera;
      mState.isoExplode = st.explode;
      refreshUI();
    });
    mountEl.querySelectorAll('[data-iso-astep]').forEach((b) => {
      b.addEventListener('click', () => {
        mState.isoAssemblyStep = Number(b.dataset.isoAstep);
        const st = ASSEMBLY_STEPS[mState.isoAssemblyStep];
        mState.isoCamera = st.camera;
        mState.isoExplode = st.explode;
        refreshUI();
      });
    });
    mountEl.querySelector('#mx-iso-explode')?.addEventListener('input', (e) => {
      mState.isoExplode = parseFloat(e.target.value);
      const lbl = mountEl.querySelector('#mx-iso-explode-val');
      if (lbl) lbl.textContent = `${Math.round(mState.isoExplode * 100)}%`;
      if (isoRenderer) isoRenderer.state.explode = mState.isoExplode;
    });

    mountEl.querySelectorAll('[data-iso-fault]').forEach((b) => {
      b.addEventListener('click', () => {
        mState.isoFaultId = b.dataset.isoFault;
        const f = FAULT_SCENARIOS.find((x) => x.id === mState.isoFaultId);
        if (f) mState.isoCamera = f.camera;
        refreshUI();
      });
    });

    mountEl.querySelector('#mx-iso-jump-fault')?.addEventListener('click', (e) => {
      mState.isoMode = 'troubleshoot';
      mState.isoFaultId = e.currentTarget.dataset.fault;
      const f = FAULT_SCENARIOS.find((x) => x.id === mState.isoFaultId);
      if (f) mState.isoCamera = f.camera;
      refreshUI();
    });

    mountEl.querySelector('#mx-iso-clear-sel')?.addEventListener('click', () => {
      mState.isoSelectedPart = null;
      refreshUI();
    });

    // --- Option 3 Alternative 1-Syringe Carousel Controls ---
    mountEl.querySelectorAll('[data-opt3-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.opt3Mode = btn.dataset.opt3Mode;
        if (mState.opt3Mode === 'limitations') {
          const lim = OPT3_LIMITATIONS.find((x) => x.id === mState.opt3LimitationId);
          if (lim) mState.opt3Camera = lim.camera;
          mState.opt3Explode = 0;
        } else if (mState.opt3Mode === 'assembly') {
          const st = OPT3_ASSEMBLY_STEPS[mState.opt3AssemblyStep];
          mState.opt3Camera = st.camera;
          mState.opt3Explode = st.explode;
        } else {
          mState.opt3Camera = 'whole';
          mState.opt3Explode = 0;
        }
        refreshUI();
      });
    });

    mountEl.querySelectorAll('[data-opt3-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.opt3Camera = btn.dataset.opt3Cam;
        opt3Renderer?.setCameraPreset(mState.opt3Camera);
        refreshUI();
      });
    });
    mountEl.querySelector('#mx-opt3-zoom-in')?.addEventListener('click', () => opt3Renderer?.zoomBy(1.18));
    mountEl.querySelector('#mx-opt3-zoom-out')?.addEventListener('click', () => opt3Renderer?.zoomBy(0.84));
    mountEl.querySelector('#mx-opt3-reset-cam')?.addEventListener('click', () => opt3Renderer?.resetOrbit());

    mountEl.querySelector('#mx-opt3-play')?.addEventListener('click', () => {
      mState.opt3Playing = !mState.opt3Playing;
      if (mState.opt3Playing) {
        mState.opt3ManualDrumDeg = null;
        mState.opt3ManualClutchMm = null;
      }
      refreshUI();
    });
    mountEl.querySelector('#mx-opt3-next')?.addEventListener('click', () => {
      mState.opt3Playing = false;
      mState.opt3ManualDrumDeg = null;
      mState.opt3ManualClutchMm = null;
      mState.opt3StageIdx = (mState.opt3StageIdx + 1) % OPT3_ANIM_STAGES.length;
      mState.opt3Camera = OPT3_ANIM_STAGES[mState.opt3StageIdx].camera;
      opt3Renderer?.jumpToStage(mState.opt3StageIdx);
      refreshUI();
    });
    mountEl.querySelector('#mx-opt3-reset-anim')?.addEventListener('click', () => {
      mState.opt3Playing = true;
      mState.opt3ManualDrumDeg = null;
      mState.opt3ManualClutchMm = null;
      mState.opt3StageIdx = 0;
      mState.opt3Camera = 'whole';
      opt3Renderer?.jumpToStage(0);
      opt3Renderer?.setCameraPreset('whole');
      refreshUI();
    });
    mountEl.querySelectorAll('[data-opt3-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.opt3Playing = false;
        mState.opt3ManualDrumDeg = null;
        mState.opt3ManualClutchMm = null;
        mState.opt3StageIdx = Number(btn.dataset.opt3Stage);
        mState.opt3Camera = OPT3_ANIM_STAGES[mState.opt3StageIdx].camera;
        opt3Renderer?.jumpToStage(mState.opt3StageIdx);
        refreshUI();
      });
    });

    mountEl.querySelector('#mx-opt3-toggle-tip')?.addEventListener('click', () => {
      mState.opt3TipOnTip = !mState.opt3TipOnTip;
      if (mState.opt3TipOnTip) {
        mState.opt3Mode = 'animate';
        mState.opt3StageIdx = 1; // Drop Clutch & V-Fork Lock
        mState.opt3Camera = 'clutch';
        opt3Renderer?.jumpToStage(1);
      }
      refreshUI();
    });
    mountEl.querySelector('#mx-opt3-toggle-ghosts')?.addEventListener('click', () => {
      mState.opt3ShowGhosts = !mState.opt3ShowGhosts;
      refreshUI();
    });
    mountEl.querySelector('#mx-opt3-toggle-plate')?.addEventListener('click', () => {
      mState.opt3ShowA1Plate = !mState.opt3ShowA1Plate;
      refreshUI();
    });
    mountEl.querySelector('#mx-opt3-toggle-cap')?.addEventListener('click', () => {
      mState.opt3CapInstalled = !mState.opt3CapInstalled;
      refreshUI();
    });

    mountEl.querySelector('#mx-opt3-drum-slider')?.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      mState.opt3Playing = false;
      mState.opt3ManualDrumDeg = val;
      const lbl = mountEl.querySelector('#mx-opt3-drum-val');
      if (lbl) lbl.textContent = `${Math.round(val)}°`;
      if (opt3Renderer) {
        opt3Renderer.state.playing = false;
        opt3Renderer.state.manualDrumDeg = val;
      }
    });
    mountEl.querySelector('#mx-opt3-clutch-slider')?.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      mState.opt3Playing = false;
      mState.opt3ManualClutchMm = val;
      const lbl = mountEl.querySelector('#mx-opt3-clutch-val');
      if (lbl) lbl.textContent = `${val.toFixed(1)} mm`;
      if (opt3Renderer) {
        opt3Renderer.state.playing = false;
        opt3Renderer.state.manualClutchMm = val;
      }
    });

    mountEl.querySelectorAll('[data-opt3-lim]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.opt3LimitationId = btn.dataset.opt3Lim;
        const lim = OPT3_LIMITATIONS.find((x) => x.id === mState.opt3LimitationId);
        if (lim) {
          mState.opt3Camera = lim.camera;
          if (lim.animHint === 'tipOnTip') mState.opt3TipOnTip = true;
          if (lim.animHint === 'plate') mState.opt3ShowA1Plate = true;
          if (lim.animHint === 'ghosts') mState.opt3ShowGhosts = true;
        }
        refreshUI();
      });
    });

    mountEl.querySelector('#mx-opt3-aprev')?.addEventListener('click', () => {
      mState.opt3AssemblyStep = (mState.opt3AssemblyStep - 1 + OPT3_ASSEMBLY_STEPS.length) % OPT3_ASSEMBLY_STEPS.length;
      const st = OPT3_ASSEMBLY_STEPS[mState.opt3AssemblyStep];
      mState.opt3Camera = st.camera;
      mState.opt3Explode = st.explode;
      refreshUI();
    });
    mountEl.querySelector('#mx-opt3-anext')?.addEventListener('click', () => {
      mState.opt3AssemblyStep = (mState.opt3AssemblyStep + 1) % OPT3_ASSEMBLY_STEPS.length;
      const st = OPT3_ASSEMBLY_STEPS[mState.opt3AssemblyStep];
      mState.opt3Camera = st.camera;
      mState.opt3Explode = st.explode;
      refreshUI();
    });
    mountEl.querySelectorAll('[data-opt3-astep]').forEach((b) => {
      b.addEventListener('click', () => {
        mState.opt3AssemblyStep = Number(b.dataset.opt3Astep);
        const st = OPT3_ASSEMBLY_STEPS[mState.opt3AssemblyStep];
        mState.opt3Camera = st.camera;
        mState.opt3Explode = st.explode;
        refreshUI();
      });
    });
    mountEl.querySelector('#mx-opt3-explode')?.addEventListener('input', (e) => {
      mState.opt3Explode = parseFloat(e.target.value);
      const lbl = mountEl.querySelector('#mx-opt3-explode-val');
      if (lbl) lbl.textContent = `${Math.round(mState.opt3Explode * 100)}%`;
      if (opt3Renderer) opt3Renderer.state.explode = mState.opt3Explode;
    });

    mountEl.querySelector('#mx-opt3-jump-lim')?.addEventListener('click', (e) => {
      mState.opt3Mode = 'limitations';
      mState.opt3LimitationId = e.currentTarget.dataset.lim;
      const lim = OPT3_LIMITATIONS.find((x) => x.id === mState.opt3LimitationId);
      if (lim) mState.opt3Camera = lim.camera;
      refreshUI();
    });
    mountEl.querySelector('#mx-opt3-clear-sel')?.addEventListener('click', () => {
      mState.opt3SelectedPart = null;
      refreshUI();
    });

    // --- Studio Mixer controls ---
    const canvas = mountEl.querySelector('#mx-sampler-canvas');
    if (canvas) {
      canvas.addEventListener('mousemove', (e) => {
        const hex = sampleCanvasAt(canvas, e);
        const sw = mountEl.querySelector('#mx-loupe-sw');
        const hx = mountEl.querySelector('#mx-loupe-hex');
        if (sw) sw.style.background = hex;
        if (hx) hx.textContent = hex;
      });
      canvas.addEventListener('click', (e) => {
        mState.targetHex = sampleCanvasAt(canvas, e);
        schedulePreview(0);
      });
      canvas.addEventListener('dragover', (e) => e.preventDefault());
      canvas.addEventListener('drop', (e) => {
        e.preventDefault();
        const file = e.dataTransfer?.files?.[0];
        if (file && file.type.startsWith('image/')) loadSamplerFile(file);
      });
    }

    mountEl.querySelector('#mx-sampler-aperture')?.addEventListener('change', (e) => {
      mState.samplerAperture = parseInt(e.target.value, 10) || 5;
    });
    mountEl.querySelector('#mx-sampler-upload')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) loadSamplerFile(file);
    });

    mountEl.querySelector('#mx-color-native')?.addEventListener('input', (e) => {
      mState.targetHex = e.target.value.toUpperCase();
      schedulePreview(120);
    });
    mountEl.querySelector('#mx-hex-input')?.addEventListener('change', (e) => {
      const val = e.target.value.trim();
      if (/^#?[0-9a-fA-F]{6}$/.test(val)) {
        mState.targetHex = val.startsWith('#') ? val.toUpperCase() : `#${val.toUpperCase()}`;
        schedulePreview(0);
      }
    });
    mountEl.querySelector('#mx-illuminant')?.addEventListener('change', (e) => {
      mState.illuminant = e.target.value;
      schedulePreview(0);
    });

    const syncOklch = () => {
      const L = parseFloat(mountEl.querySelector('#mx-ok-l').value);
      const C = parseFloat(mountEl.querySelector('#mx-ok-c').value);
      const H = parseFloat(mountEl.querySelector('#mx-ok-h').value);
      mState.targetHex = oklchToHex({ L, C, H }).toUpperCase();
      schedulePreview(120);
    };
    mountEl.querySelector('#mx-ok-l')?.addEventListener('input', syncOklch);
    mountEl.querySelector('#mx-ok-c')?.addEventListener('input', syncOklch);
    mountEl.querySelector('#mx-ok-h')?.addEventListener('input', syncOklch);

    mountEl.querySelectorAll('[data-mx-batch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.volumeMl = parseFloat(btn.dataset.mxBatch);
        schedulePreview(0);
      });
    });
    mountEl.querySelector('#mx-volume-input')?.addEventListener('change', (e) => {
      mState.volumeMl = Math.max(0.05, Math.min(50, parseFloat(e.target.value) || 1.0));
      schedulePreview(0);
    });

    mountEl.querySelector('#mx-btn-dispense-remote')?.addEventListener('click', () => handleDispense('remote_tray'));
    mountEl.querySelector('#mx-btn-step-3d')?.addEventListener('click', () => {
      mState.subTab = 'simulator';
      mState.isoMode = 'bench';
      refreshUI();
      startBenchStepThrough();
    });
    mountEl.querySelector('#mx-btn-save-swatch')?.addEventListener('click', async () => {
      if (!mState.authenticated) {
        if (mState.recipe) {
          mState.sessions = [{ id: Date.now(), name: `Swatch ${mState.targetHex}`, starred: true, status: 'draft', dispense_mode: 'remote_tray', ...mState.recipe }, ...mState.sessions];
          setBanner('ok', 'Swatch saved in browser session (sign in with Google to save permanently).');
          refreshUI();
        }
        return;
      }
      const res = await api.createMixerSession({
        target_hex: mState.targetHex,
        volume_ml: mState.volumeMl,
        illuminant: mState.illuminant,
        starred: true,
        auto_dispense: false,
      });
      mState.activeSession = res.session;
      applyStatePayload(res.state);
      setBanner('ok', 'Swatch saved.');
      refreshUI();
    });

    mountEl.querySelector('#mx-collect-palette')?.addEventListener('click', async () => {
      if (mState.authenticated && mState.activeSession) {
        const res = await api.collectPaletteMixerSession(mState.activeSession.id);
        mState.activeSession = res.session;
        applyStatePayload(res.state);
      } else {
        if (mState.activeSession) mState.activeSession.status = 'collected';
        mState.config.shed_armed_state = 'disarmed';
        mState.config.palette_blobs = [];
      }
      setBanner('ok', 'Palette collected — shed disarmed.');
      refreshUI();
    });

    // --- Virtual Shed Bench Hardware Switches ---
    mountEl.querySelectorAll('[data-mx-cap]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.mxCap);
        if (mState.authenticated) {
          applyStatePayload(await api.toggleSimCap(id));
        } else {
          const ch = mState.channels.find((c) => c.id === id);
          if (ch) {
            ch.cap_installed = !ch.cap_installed;
            pushLocalWireLog('SIM', `${ch.label} cap ${ch.cap_installed ? 'PUT ON (StallGuard armed)' : 'REMOVED'}`);
          }
        }
        refreshUI();
      });
    });

    mountEl.querySelector('#mx-sim-wifi')?.addEventListener('click', async () => {
      if (mState.authenticated) {
        applyStatePayload(await api.toggleSimWifi());
      } else {
        mState.config.wifi_online = !mState.config.wifi_online;
        pushLocalWireLog('SIM', `Shed Wi-Fi switched ${mState.config.wifi_online ? 'ONLINE' : 'OFFLINE'}`);
      }
      refreshUI();
    });

    mountEl.querySelector('#mx-sim-arm')?.addEventListener('click', async () => {
      const wantArm = mState.config.shed_armed_state !== 'armed';
      if (mState.authenticated) {
        applyStatePayload(wantArm ? await api.armMixerShed() : await api.disarmMixerShed());
      } else {
        mState.config.shed_armed_state = wantArm ? 'armed' : 'disarmed';
        pushLocalWireLog('SIM', `Physical STOP6 pressed -> ${mState.config.shed_armed_state.toUpperCase()}`);
      }
      refreshUI();
    });

    mountEl.querySelector('#mx-sim-clear-tray')?.addEventListener('click', async () => {
      if (mState.authenticated) {
        applyStatePayload(await api.clearSimPalette());
      } else {
        mState.config.palette_blobs = [];
        if (mState.config.shed_armed_state === 'waiting_on_palette') mState.config.shed_armed_state = 'armed';
        pushLocalWireLog('SIM', 'Waiting palette tray cleared');
      }
      refreshUI();
    });

    mountEl.querySelector('#mx-sim-clear-log')?.addEventListener('click', async () => {
      if (mState.authenticated) applyStatePayload(await api.clearSimLog());
      else mState.config.wire_log = [];
      refreshUI();
    });

    mountEl.querySelector('#mx-cfg-save')?.addEventListener('click', async () => {
      const payload = {
        adapter_type: mountEl.querySelector('#mx-cfg-adapter').value,
        speed_multiplier: parseFloat(mountEl.querySelector('#mx-cfg-speed').value) || 3.0,
        shed_endpoint_url: mountEl.querySelector('#mx-cfg-endpoint').value.trim(),
      };
      if (mState.authenticated) applyStatePayload(await api.updateMixerConfig(payload));
      else Object.assign(mState.config, payload);
      setBanner('ok', `Hardware mode updated (${payload.adapter_type}).`);
      refreshUI();
    });

    mountEl.querySelector('#mx-rotate-token')?.addEventListener('click', async () => {
      try {
        const res = await api.rotateMixerAgentToken();
        mState.freshToken = res.token;
        applyStatePayload(res.state);
        setBanner('ok', 'New Shed Device Token generated.');
      } catch (err) {
        setBanner('err', err.message);
      }
      refreshUI();
    });

    // --- Syringe Rack ---
    mountEl.querySelector('#mx-rack-arm')?.addEventListener('click', async () => {
      if (mState.authenticated) applyStatePayload(await api.armMixerShed());
      else mState.config.shed_armed_state = 'armed';
      refreshUI();
    });
    mountEl.querySelector('#mx-rack-disarm')?.addEventListener('click', async () => {
      if (mState.authenticated) applyStatePayload(await api.disarmMixerShed());
      else mState.config.shed_armed_state = 'disarmed';
      refreshUI();
    });

    const BARREL_PRESETS = {
      ind30: { syringe_capacity_ml: 30.0, barrel_inner_diameter_mm: 22.48, max_stroke_mm: 75.6, ml_per_mm: 0.3969, prime_mm: 0.45, retract_mm: 0.45 },
      ind10: { syringe_capacity_ml: 10.0, barrel_inner_diameter_mm: 15.75, max_stroke_mm: 51.5, ml_per_mm: 0.1948, prime_mm: 0.45, retract_mm: 0.45 },
      med20: { syringe_capacity_ml: 20.0, barrel_inner_diameter_mm: 19.1, max_stroke_mm: 70.0, ml_per_mm: 0.2865, prime_mm: 0.8, retract_mm: 0.8 },
      med10: { syringe_capacity_ml: 10.0, barrel_inner_diameter_mm: 14.5, max_stroke_mm: 60.5, ml_per_mm: 0.1651, prime_mm: 0.8, retract_mm: 0.8 },
    };
    mountEl.querySelectorAll('[data-mx-ch-card]').forEach((card) => {
      const id = Number(card.dataset.mxChCard);
      card.querySelector('.mx-ch-preset')?.addEventListener('change', (e) => {
        const p = BARREL_PRESETS[e.target.value];
        if (!p) return;
        card.querySelector('.mx-ch-cap').value = String(p.syringe_capacity_ml);
        card.querySelector('.mx-ch-prime').value = String(p.prime_mm);
        card.querySelector('.mx-ch-retract').value = String(p.retract_mm);
      });
      card.querySelector('.mx-ch-save')?.addEventListener('click', async () => {
        const presetKey = card.querySelector('.mx-ch-preset')?.value;
        const presetObj = BARREL_PRESETS[presetKey];
        const payload = {
          enabled: card.querySelector('.mx-ch-enabled').checked,
          pigment_id: Number(card.querySelector('.mx-ch-pigment').value),
          syringe_capacity_ml: parseFloat(card.querySelector('.mx-ch-cap').value),
          prime_mm: parseFloat(card.querySelector('.mx-ch-prime').value),
          retract_mm: parseFloat(card.querySelector('.mx-ch-retract').value),
          ...(presetObj
            ? {
                barrel_inner_diameter_mm: presetObj.barrel_inner_diameter_mm,
                max_stroke_mm: presetObj.max_stroke_mm,
                ml_per_mm: presetObj.ml_per_mm,
              }
            : {}),
        };
        if (mState.authenticated) applyStatePayload(await api.updateMixerChannel(id, payload));
        else {
          const ch = mState.channels.find((c) => c.id === id);
          if (ch) {
            Object.assign(ch, payload);
            ch.pigment = mState.pigments.find((p) => p.id === payload.pigment_id) || ch.pigment;
          }
        }
        setBanner('ok', 'Channel updated.');
        await refreshPreview();
      });
      card.querySelector('.mx-ch-home')?.addEventListener('click', async () => {
        if (mState.authenticated) applyStatePayload(await api.homeMixerChannel(id));
        else {
          const ch = mState.channels.find((c) => c.id === id);
          if (ch) ch.current_position_mm = 0.0;
        }
        refreshUI();
      });
      card.querySelectorAll('.mx-ch-jog').forEach((jb) => {
        jb.addEventListener('click', async () => {
          const d = parseFloat(jb.dataset.delta);
          if (mState.authenticated) applyStatePayload(await api.jogMixerChannel(id, d));
          else {
            const ch = mState.channels.find((c) => c.id === id);
            if (ch) ch.current_position_mm = Math.max(0, Math.min(ch.max_stroke_mm, ch.current_position_mm + d));
          }
          refreshUI();
        });
      });
      card.querySelector('.mx-ch-refill')?.addEventListener('click', async () => {
        if (mState.authenticated) applyStatePayload(await api.refillMixerChannel(id));
        else {
          const ch = mState.channels.find((c) => c.id === id);
          if (ch) {
            ch.primed_origin_mm = ch.current_position_mm;
            ch.remaining_ml = ch.syringe_capacity_ml;
            ch.remaining_pct = 100.0;
          }
        }
        refreshUI();
      });
    });

    // --- Calibration ---
    mountEl.querySelector('#mx-cal-ch')?.addEventListener('change', (e) => {
      mState.selectedCalChannelId = Number(e.target.value);
      refreshUI();
    });

    mountEl.querySelectorAll('.mx-sim-scale').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const vol = parseFloat(btn.dataset.ml);
        const chId = mState.selectedCalChannelId || mState.channels[0]?.id;
        if (mState.authenticated) {
          const res = await api.simulateMixerScaleShot(chId, vol);
          applyStatePayload(res.state);
          setBanner('ok', `Virtual scale read ${res.shot.measured_g.toFixed(2)} g for ${vol} mL.`);
        } else {
          const ch = mState.channels.find((c) => c.id === chId);
          const dens = ch?.pigment?.density_g_per_ml || 1.5;
          const mass = Number((vol * dens * (0.985 + Math.random() * 0.03)).toFixed(2));
          mState.config.last_scale_reading_g = mass;
          mState.config.last_scale_channel_label = ch?.label;
          setBanner('ok', `Virtual scale read ${mass.toFixed(2)} g for ${vol} mL.`);
        }
        refreshUI();
      });
    });

    mountEl.querySelector('#mx-cal-grav-submit')?.addEventListener('click', async () => {
      const chId = Number(mountEl.querySelector('#mx-cal-ch').value);
      const shots = [
        { requested_ml: 0.05, measured_g: parseFloat(mountEl.querySelector('#mx-shot-1').value) || 0 },
        { requested_ml: 0.20, measured_g: parseFloat(mountEl.querySelector('#mx-shot-2').value) || 0 },
        { requested_ml: 0.50, measured_g: parseFloat(mountEl.querySelector('#mx-shot-3').value) || 0 },
      ].filter((s) => s.measured_g > 0);
      try {
        applyStatePayload(await api.applyMixerGravimetric({ channel_id: chId, shots, ooze_observed: mountEl.querySelector('#mx-cal-ooze').checked }));
        setBanner('ok', 'Gravimetric calibration saved.');
      } catch (err) {
        setBanner('err', err.message);
      }
      refreshUI();
    });

    mountEl.querySelector('#mx-tint-submit')?.addEventListener('click', async () => {
      try {
        applyStatePayload(await api.applyMixerManualTinting({ pigment_id: Number(mountEl.querySelector('#mx-tint-pig').value), tinting_strength: parseFloat(mountEl.querySelector('#mx-tint-val').value) }));
        setBanner('ok', 'Tinting strength updated.');
      } catch (err) {
        setBanner('err', err.message);
      }
      refreshUI();
    });

    mountEl.querySelector('#mx-fb-submit')?.addEventListener('click', async () => {
      try {
        applyStatePayload(await api.applyMixerPostMixFeedback({ session_id: Number(mountEl.querySelector('#mx-fb-session').value), observed_hex: mountEl.querySelector('#mx-fb-hex').value, notes: mountEl.querySelector('#mx-fb-notes').value }));
        setBanner('ok', 'Pigment strength refined.');
      } catch (err) {
        setBanner('err', err.message);
      }
      refreshUI();
    });

    mountEl.querySelector('#mx-spec-sample')?.addEventListener('click', () => {
      const sample = Array.from({ length: 31 }, (_, i) => Number((0.06 + (i / 30) * 0.44).toFixed(3)));
      mountEl.querySelector('#mx-spec-data').value = JSON.stringify({ reflectance: sample, specular_mode: 'SCE' });
    });

    mountEl.querySelector('#mx-spec-submit')?.addEventListener('click', async () => {
      try {
        applyStatePayload(await api.applyMixerSpectralImport({ pigment_id: Number(mountEl.querySelector('#mx-spec-pig').value), raw_data: mountEl.querySelector('#mx-spec-data').value }));
        setBanner('ok', 'Spectral R(λ) curve imported & K/S refit.');
      } catch (err) {
        setBanner('err', err.message);
      }
      refreshUI();
    });

    mountEl.querySelectorAll('.mx-cal-rollback').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          applyStatePayload(await api.rollbackMixerCalibration(Number(btn.dataset.calId)));
          setBanner('ok', 'Calibration rolled back.');
        } catch (err) {
          setBanner('err', err.message);
        }
        refreshUI();
      });
    });

    // --- Saved Swatches ---
    mountEl.querySelectorAll('.mx-star-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!mState.authenticated) return;
        const res = await api.toggleStarMixerSession(Number(btn.dataset.sesId));
        applyStatePayload(res.state);
        refreshUI();
      });
    });
    mountEl.querySelectorAll('.mx-load-ses').forEach((btn) => {
      btn.addEventListener('click', async () => {
        mState.targetHex = btn.dataset.hex;
        mState.volumeMl = parseFloat(btn.dataset.vol) || 1.0;
        mState.subTab = 'studio';
        await refreshPreview();
      });
    });
    mountEl.querySelectorAll('.mx-redispense-ses').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!mState.authenticated) {
          mState.subTab = 'simulator';
          refreshUI();
          await handleDispense('remote_tray');
          return;
        }
        try {
          const res = await api.dispenseMixerSession(Number(btn.dataset.sesId), {
            dispenseMode: 'remote_tray',
            background: true,
          });
          mState.activeSession = res.session;
          applyStatePayload(res.state);
          mState.subTab = 'simulator';
          setBanner('ok', 'Re-dispense running in background.');
          onJobStateChange?.({ active: true, job: res.job || null });
        } catch (err) {
          setBanner('err', err.message);
        }
        refreshUI();
      });
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (mState.dispensingLocal || mState.config?.shed_armed_state === 'dispensing')) {
      handleEmergencyStop();
    }
  });

  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    if (
      mState.authenticated &&
      (mState.config?.shed_armed_state === 'dispensing' ||
        mState.activeSession?.status === 'dispensing' ||
        mState.activeSession?.status === 'queued_for_agent')
    ) {
      if (agentPollInFlight) return;
      agentPollInFlight = true;
      try {
        const data = await api.fetchMixerBootstrap();
        applyStatePayload(data);
        refreshUI();
      } catch {
        // ignore transient wake error
      } finally {
        agentPollInFlight = false;
      }
    }
  });

  return {
    async open({ targetHex = null } = {}) {
      if (targetHex && /^#?[0-9a-fA-F]{6}$/.test(targetHex)) {
        mState.targetHex = targetHex.startsWith('#') ? targetHex.toUpperCase() : `#${targetHex.toUpperCase()}`;
        mState.subTab = 'studio';
      }
      if (!mState.initialized) {
        mState.initialized = true;
        await refreshBootstrap();
      } else {
        await refreshPreview();
      }
    },
    async reloadAuth() {
      if (mState.initialized) await refreshBootstrap();
    },
  };
}
