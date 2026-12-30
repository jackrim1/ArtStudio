/**
 * Paint Mixer tab controller for Art Studio (artstudio.cloud).
 * Zero-build ES module reusing ./color.js OKLCH math + FastAPI /api/mixer/* backend.
 * Works both signed-in (SQLite persisted + Shed Agent device token) and as an interactive
 * in-memory guest simulator before signing in.
 */

import { hexToOklch, oklchToHex } from './color.js';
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

export function createPaintMixerController({ mountEl }) {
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
    banner: null, // { kind: 'ok'|'warn'|'err', text: string }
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
  };

  function setBanner(kind, text) {
    mState.banner = text ? { kind, text } : null;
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
    if (
      mState.authenticated &&
      mState.config?.adapter_type === 'shed_agent' &&
      (mState.config?.shed_armed_state === 'dispensing' ||
        mState.activeSession?.status === 'queued_for_agent' ||
        mState.activeSession?.status === 'dispensing')
    ) {
      mState.agentPollTimer = setInterval(async () => {
        try {
          const data = await api.fetchMixerBootstrap();
          applyStatePayload(data);
          render();
        } catch {
          // ignore transient poll hiccup
        }
      }, 2000);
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
    render();
  }

  function schedulePreview(delay = 140) {
    if (mState.previewTimer) clearTimeout(mState.previewTimer);
    mState.previewTimer = setTimeout(() => refreshPreview(), delay);
  }

  // Interactive visual animation of the 4-phase paste cycle in the browser
  async function animateLocalSimDispense(mode = 'remote_tray', stepOnly = false) {
    const cfg = mState.config;
    if (!cfg.wifi_online) {
      setBanner('err', 'Simulated shed Wi-Fi is offline. Restore Wi-Fi in Virtual Shed Bench.');
      render();
      return;
    }
    if (mode === 'remote_tray' && cfg.shed_armed_state !== 'armed') {
      setBanner(
        'warn',
        `Shed is not armed for remote dispensing (state: ${cfg.shed_armed_state}). Uncap syringes, seat waiting tray, and click Arm Shed.`
      );
      render();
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
    render();

    const speed = Math.max(0.5, Number(cfg.speed_multiplier || 3.0));
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms / speed));
    const targetItems = stepOnly ? [items[0]] : items;

    for (const item of targetItems) {
      const ch = mState.channels.find((c) => c.id === item.channel_id);
      if (!ch) continue;
      const log = (dir, msg) => {
        cfg.wire_log = [...(cfg.wire_log || []), { ts: nowHms(), dir, msg }].slice(-60);
      };
      log(
        'TX',
        `DISPENSE_CHANNEL CHANNEL=${ch.driver_axis_key} PRIME=${ch.prime_mm} EXTRUDE=${item.stroke_mm} DWELL=${ch.dwell_ms} RETRACT=${ch.retract_mm}`
      );

      // Phase 1: Priming
      ch.phase = 'priming';
      item.dispense_status = 'priming';
      render();
      await sleep(360);
      if (mState.abortLocal) {
        return finishLocalAbort(simSession, ch, item, log);
      }

      // Forgotten-cap StallGuard fault check
      if (ch.cap_installed) {
        ch.phase = 'fault';
        item.dispense_status = 'faulted';
        simSession.status = 'faulted';
        simSession.fault_message = `Blocked nozzle / forgotten tip cap detected by StallGuard on ${ch.label}! Pressure relieved.`;
        cfg.shed_armed_state = 'fault';
        log('RX', `FAULT StallGuard spike on ${ch.label} — cap installed!`);
        mState.dispensingLocal = false;
        setBanner('err', simSession.fault_message);
        render();
        return;
      }

      // Phase 2: Extruding
      ch.phase = 'extruding';
      item.dispense_status = 'extruding';
      render();
      await sleep(550);
      if (mState.abortLocal) {
        return finishLocalAbort(simSession, ch, item, log);
      }

      ch.current_position_mm = Number(
        Math.min(ch.max_stroke_mm, ch.current_position_mm + item.stroke_mm).toFixed(3)
      );
      const used = Math.max(0, (ch.current_position_mm - ch.primed_origin_mm) * ch.ml_per_mm);
      ch.remaining_ml = Number(Math.max(0, ch.syringe_capacity_ml - used).toFixed(3));
      ch.remaining_pct = Number(
        Math.max(0, Math.min(100, (ch.remaining_ml / ch.syringe_capacity_ml) * 100)).toFixed(1)
      );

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

      // Phase 3: Dwell
      ch.phase = 'dwelling';
      item.dispense_status = 'dwelling';
      render();
      await sleep(320);

      // Phase 4: Atomic Anti-Ooze Retract (completes even if Wi-Fi dropped!)
      const droppedMidMove = !cfg.wifi_online;
      ch.phase = 'retracting';
      item.dispense_status = 'retracting';
      render();
      await sleep(260);

      ch.phase = 'idle';
      item.dispense_status = 'completed';

      if (droppedMidMove) {
        simSession.status = 'faulted';
        simSession.fault_message = `Wi-Fi dropped mid-dispense — ${ch.label} completed local anti-ooze retract safely; remaining channels halted.`;
        cfg.shed_armed_state = 'fault';
        log('SYS', simSession.fault_message);
        mState.dispensingLocal = false;
        setBanner('warn', simSession.fault_message);
        render();
        return;
      }

      log('RX', `OK ${ch.label} COMPLETE pos=${ch.current_position_mm}mm remaining=${ch.remaining_ml}mL`);
      render();
    }

    mState.dispensingLocal = false;
    simSession.status = 'waiting_on_palette';
    simSession.dispensed_at = new Date().toISOString();
    cfg.shed_armed_state = 'waiting_on_palette';
    if (!mState.authenticated) {
      mState.sessions = [simSession, ...mState.sessions].slice(0, 20);
    }
    setBanner('ok', 'Dispense complete — measured oil paint is waiting on the 4–6 mm palette tray.');
    render();
  }

  function finishLocalAbort(simSession, ch, item, log) {
    ch.phase = 'idle';
    item.dispense_status = 'aborted';
    simSession.status = 'aborted';
    simSession.fault_message = 'Stopped via Emergency Stop.';
    mState.config.shed_armed_state = 'disarmed';
    log('RX', 'ABORTED — pressure relieved');
    mState.dispensingLocal = false;
    setBanner('err', 'EMERGENCY STOP triggered — motion halted and pressure relieved.');
    render();
  }

  async function handleDispense(mode = 'remote_tray') {
    setBanner(null, null);
    if (!mState.authenticated) {
      await animateLocalSimDispense(mode, mode === 'stepped');
      return;
    }

    // When signed in + simulator mode, animate locally AND persist cleanly to backend!
    if (mState.config?.adapter_type === 'simulator') {
      const prevCapState = mState.channels.some((c) => c.cap_installed);
      const prevWifi = mState.config.wifi_online;
      if (prevWifi && mState.config.shed_armed_state === 'armed') {
        await animateLocalSimDispense(mode, mode === 'stepped');
        if (mState.abortLocal) {
          const st = await api.abortMixerHardware();
          applyStatePayload(st);
          render();
          return;
        }
        // Reset local state before committing authoritative server session if no mid-move drop
        if (!mState.config.wifi_online) return;
      }
      try {
        // Restore armed if local animation already flipped it, so backend accepts commit
        if (mState.config.shed_armed_state === 'waiting_on_palette' && !prevCapState) {
          await api.armMixerShed();
        }
        const res = await api.createMixerSession({
          target_hex: mState.targetHex,
          volume_ml: mState.volumeMl,
          illuminant: mState.illuminant,
          dispense_mode: mode,
          auto_dispense: true,
        });
        mState.activeSession = res.session;
        applyStatePayload(res.state);
        if (res.session.status === 'faulted') {
          setBanner('err', res.session.fault_message || 'Dispense faulted.');
        } else {
          setBanner('ok', 'Dispense recorded — waiting on shed palette tray.');
        }
      } catch (err) {
        setBanner('err', err.message || 'Dispense failed.');
      }
      render();
      return;
    }

    // Shed Agent or Direct Moonraker mode (signed in)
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
          ? `Job #${res.session.id} queued for outbound Shed Agent — polling for progress…`
          : `Dispense finished (${res.session.status}).`
      );
    } catch (err) {
      setBanner('err', err.message || 'Could not dispense.');
    }
    render();
  }

  async function handleEmergencyStop() {
    mState.abortLocal = true;
    if (mState.authenticated) {
      try {
        const st = await api.abortMixerHardware();
        applyStatePayload(st);
      } catch (err) {
        setBanner('err', err.message);
      }
    } else if (mState.config) {
      mState.config.shed_armed_state = 'disarmed';
      mState.channels.forEach((c) => {
        c.phase = 'idle';
      });
      mState.config.wire_log = [
        ...(mState.config.wire_log || []),
        { ts: nowHms(), dir: 'TX', msg: 'PRIORITY ABORT / M112 (Emergency Stop)' },
      ].slice(-60);
    }
    setBanner('err', 'EMERGENCY STOP sent — all steppers halted and shed disarmed.');
    render();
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
              : 'Try live Kubelka-Munk recipes and the Virtual Shed Bench right now; sign in with Google to save calibrations and pair hardware.'
          }
        </span>
      </div>
      <div class="mx-topbar">
        <div class="mx-subtabs">
          <button type="button" class="pill ${mState.subTab === 'studio' ? 'active' : ''}" data-mx-subtab="studio">Studio Mixer</button>
          <button type="button" class="pill ${mState.subTab === 'simulator' ? 'active' : ''}" data-mx-subtab="simulator">Virtual Shed Bench</button>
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
      ${
        mState.banner
          ? `<div class="mx-banner mx-banner-${esc(mState.banner.kind)}"><span>${esc(mState.banner.text)}</span></div>`
          : ''
      }
    `;
  }

  function renderVirtualBench(compact = false) {
    const cfg = mState.config;
    const blobs = cfg.palette_blobs || [];
    const syringes = mState.channels
      .map((ch) => {
        const fill = Math.max(0, Math.min(100, Number(ch.remaining_pct || 0)));
        const phase = ch.phase || 'idle';
        return `
          <div class="mx-syr-card phase-${esc(phase)}">
            <div class="mx-syr-head">
              <strong>${esc(ch.label)}</strong>
              <span class="mx-phase">${esc(phase)}</span>
            </div>
            <div class="mx-barrel ${compact ? 'compact' : ''}">
              <div class="mx-plunger" style="height:${(100 - fill).toFixed(1)}%"><div class="mx-rod"></div></div>
              <div class="mx-paint" style="height:${fill.toFixed(1)}%; background:${ch.enabled ? esc(ch.pigment?.display_hex || '#555') : '#292a2e'}">
                <div class="mx-stopper"></div>
              </div>
            </div>
            <div class="mx-nozzle ${ch.cap_installed ? 'capped' : ''}"></div>
            ${ch.cap_installed ? '<span class="mx-cap-flag">CAP ON</span>' : ''}
            <div class="mx-syr-meta">
              <div class="mx-syr-ci">${esc(ch.pigment?.colour_index || '—')}</div>
              <div>${Number(ch.remaining_ml || 0).toFixed(1)} mL</div>
            </div>
            ${
              compact
                ? ''
                : `<button type="button" class="btn btn-xs ${ch.cap_installed ? 'mx-btn-danger' : 'btn-subtle'} mx-cap-btn" data-mx-cap="${ch.id}">
                    ${ch.cap_installed ? 'Remove Cap' : 'Put Cap On'}
                  </button>`
            }
          </div>`;
      })
      .join('');

    const trayCols = mState.channels
      .map((ch) => {
        const chBlobs = blobs.filter((b) => Number(b.position) === Number(ch.position));
        const dots = chBlobs
          .map((b) => {
            const px = Math.round(Math.max(12, Math.min(34, 12 + Number(b.volume_ml || 0) * 20)));
            return `<span class="mx-blob" style="width:${px}px;height:${px}px;background:${esc(b.hex)}" title="${esc(b.channel_label)} ${esc(b.pigment_name)}: ${b.volume_ml} mL"></span>`;
          })
          .join('');
        return `<div class="mx-tray-slot">${dots}</div>`;
      })
      .join('');

    return `
      <div class="mx-card">
        <div class="mx-card-head">
          <div>
            <h3>${compact ? 'Virtual Shed Live Preview' : '6-Syringe Bank & 4–6 mm Waiting Palette Tray'}</h3>
            <p class="tiny muted">
              State: <strong>${esc(cfg.shed_armed_state)}</strong> ·
              Wi-Fi: <strong class="${cfg.wifi_online ? 'mx-ok' : 'mx-err'}">${cfg.wifi_online ? `ONLINE (${cfg.latency_ms} ms)` : 'OFFLINE'}</strong>
              ${compact ? ' · <a href="#/mixer" class="mx-link" data-mx-subtab="simulator">Open Fault Bench →</a>' : ''}
            </p>
          </div>
          ${
            compact
              ? ''
              : `<div class="mx-btn-row">
                  <button type="button" class="btn btn-xs btn-subtle" id="mx-sim-wifi">${cfg.wifi_online ? 'Simulate Wi-Fi Drop' : 'Restore Wi-Fi'}</button>
                  <button type="button" class="btn btn-xs btn-accent" id="mx-sim-arm">${cfg.shed_armed_state === 'armed' ? 'STOP6: Disarm' : 'STOP6: Arm Shed'}</button>
                  <button type="button" class="btn btn-xs btn-subtle" id="mx-sim-clear-tray">Clear Palette</button>
                </div>`
          }
        </div>
        <div class="mx-syr-grid">${syringes}</div>
        <div class="mx-tray-wrap">
          <div class="mx-tray-label">
            <span>Waiting Palette Tray (4–6 mm below tips · neutral #777777)</span>
            <span>${blobs.length} blob${blobs.length === 1 ? '' : 's'}</span>
          </div>
          <div class="mx-tray-slots">${trayCols}</div>
        </div>
      </div>
    `;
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
            ${
              active.status === 'waiting_on_palette'
                ? `<button type="button" class="btn btn-xs btn-accent" id="mx-collect-palette">Mark Palette Collected</button>`
                : ''
            }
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
                .map(
                  (ml) =>
                    `<button type="button" class="pill ${Math.abs(mState.volumeMl - ml) < 0.01 ? 'active' : ''}" data-mx-batch="${ml}">${ml} mL</button>`
                )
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
                    ${
                      r.recommended_min_batch_ml
                        ? `<button type="button" class="btn btn-xs btn-accent" data-mx-batch="${r.recommended_min_batch_ml}">Scale to ${r.recommended_min_batch_ml} mL</button>`
                        : ''
                    }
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
              <button type="button" class="btn btn-subtle" id="mx-btn-dispense-stepped">Stepped Touch-Off</button>
              <button type="button" class="btn btn-subtle" id="mx-btn-save-swatch">Save Swatch</button>
            </div>
          </div>

          ${activeHtml}
          ${renderVirtualBench(true)}
        </div>
      </div>
    `;
  }

  function renderSimulatorTab() {
    const cfg = mState.config;
    const logs = (cfg.wire_log || [])
      .slice()
      .reverse()
      .map(
        (e) =>
          `<div class="mx-log-row"><span class="muted">${esc(e.ts)}</span> <span class="mx-dir-${esc(e.dir)}">[${esc(e.dir)}]</span> ${esc(e.msg)}</div>`
      )
      .join('');

    const origin = window.location.origin;
    const tokenHint = mState.freshToken || (cfg.has_agent_token ? `${cfg.agent_token_prefix}••••••••` : 'GENERATE_TOKEN_FIRST');

    return `
      ${renderVirtualBench(false)}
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
          ${
            mState.freshToken
              ? `<div class="mx-banner mx-banner-ok"><strong>Copy now (shown once):</strong> <code class="mono">${esc(mState.freshToken)}</code></div>`
              : ''
          }
          <pre class="mx-code">python3 hardware/shed_agent.py --server ${esc(origin)} --token ${esc(tokenHint)} --simulate</pre>
        </div>

        <div class="mx-card">
          <div class="mx-card-head">
            <h3>Controller Wire Log (TX / RX / StallGuard)</h3>
            <button type="button" class="btn btn-xs btn-subtle" id="mx-sim-clear-log">Clear Log</button>
          </div>
          <div class="mx-wire-log mono">
            ${logs || '<div class="muted">No commands sent yet — dispense a mix or put a cap on a nozzle to test StallGuard.</div>'}
          </div>
        </div>
      </div>
    `;
  }

  function renderRackTab() {
    const cfg = mState.config;
    const cards = mState.channels
      .map((ch) => {
        const pigOpts = mState.pigments
          .map((p) => `<option value="${p.id}" ${p.id === ch.pigment_id ? 'selected' : ''}>${esc(p.name)} (${esc(p.colour_index || '')})</option>`)
          .join('');
        return `
          <div class="mx-card" data-mx-ch-card="${ch.id}">
            <div class="mx-card-head">
              <div class="mx-ch-title">
                <span class="mx-ch-swatch" style="background:${esc(ch.pigment?.display_hex || '#444')}"></span>
                <div>
                  <h4>${esc(ch.label)} · ${esc(ch.pigment?.name || 'Empty')}</h4>
                  <p class="tiny muted">${Number(ch.remaining_ml).toFixed(2)} / ${Number(ch.syringe_capacity_ml).toFixed(0)} mL · pos ${Number(ch.current_position_mm).toFixed(1)} mm</p>
                </div>
              </div>
              <label class="tiny"><input type="checkbox" class="mx-ch-enabled" ${ch.enabled ? 'checked' : ''} /> On</label>
            </div>
            <div class="mx-level-track"><div class="mx-level-fill" style="width:${ch.remaining_pct}%;background:${esc(ch.pigment?.display_hex || '#555')}"></div></div>
            <div class="mx-ch-fields">
              <select class="mx-input mx-ch-pigment">${pigOpts}</select>
              <div class="mx-ch-nums">
                <label class="tiny muted">Cap mL<input type="number" step="0.5" value="${ch.syringe_capacity_ml}" class="mx-input mx-ch-cap" /></label>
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
      <div class="mx-rack-grid">${cards}</div>
    `;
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

    const scaleText =
      cfg.last_scale_reading_g != null ? `${Number(cfg.last_scale_reading_g).toFixed(2)} g` : '0.00 g';

    const calRows = mState.calibrations
      .map(
        (rec) => `
        <tr>
          <td class="mono tiny muted">${esc((rec.applied_at || '').slice(0, 16).replace('T', ' '))}</td>
          <td><strong>${esc(rec.kind)}</strong></td>
          <td>${esc(rec.channel_label || '')} ${esc(rec.pigment_name || '')}</td>
          <td>${esc(rec.notes || '')}</td>
          <td class="num">
            ${
              rec.rolled_back
                ? '<span class="tiny muted">Rolled back</span>'
                : `<button type="button" class="btn btn-xs btn-subtle mx-cal-rollback" data-cal-id="${rec.id}">Rollback</button>`
            }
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
            <h3>Virtual 0.01 g Pocket Scale (Simulator)</h3>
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
      </div>
    `;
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

  function render() {
    if (!mountEl || !mState.config) return;
    let content = '';
    if (mState.subTab === 'studio') content = renderStudioTab();
    else if (mState.subTab === 'simulator') content = renderSimulatorTab();
    else if (mState.subTab === 'rack') content = renderRackTab();
    else if (mState.subTab === 'calibration') content = renderCalibrationTab();
    else content = renderRecipesTab();

    mountEl.innerHTML = `<div class="mx-shell">${renderStatusBar()}${content}</div>`;
    bindRenderedEvents();
    drawSamplerCanvas();
  }

  function bindRenderedEvents() {
    mountEl.querySelectorAll('[data-mx-subtab]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        mState.subTab = btn.dataset.mxSubtab;
        render();
      });
    });

    mountEl.querySelectorAll('[data-mx-caltab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mState.calTab = btn.dataset.mxCaltab;
        render();
      });
    });

    mountEl.querySelector('#mx-btn-estop')?.addEventListener('click', handleEmergencyStop);
    mountEl.querySelector('#mx-banner-disarm')?.addEventListener('click', async () => {
      if (mState.authenticated) {
        applyStatePayload(await api.disarmMixerShed());
      } else {
        mState.config.shed_armed_state = 'disarmed';
      }
      render();
    });

    // Studio Mixer controls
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
    mountEl.querySelector('#mx-btn-dispense-stepped')?.addEventListener('click', () => handleDispense('stepped'));
    mountEl.querySelector('#mx-btn-save-swatch')?.addEventListener('click', async () => {
      if (!mState.authenticated) {
        if (mState.recipe) {
          mState.sessions = [{ id: Date.now(), name: `Swatch ${mState.targetHex}`, starred: true, status: 'draft', dispense_mode: 'remote_tray', ...mState.recipe }, ...mState.sessions];
          setBanner('ok', 'Swatch saved in browser session (sign in with Google to save permanently).');
          render();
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
      render();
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
      render();
    });

    // Virtual Shed Bench controls
    mountEl.querySelectorAll('[data-mx-cap]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.mxCap);
        if (mState.authenticated) {
          applyStatePayload(await api.toggleSimCap(id));
        } else {
          const ch = mState.channels.find((c) => c.id === id);
          if (ch) {
            ch.cap_installed = !ch.cap_installed;
            mState.config.wire_log = [
              ...(mState.config.wire_log || []),
              { ts: nowHms(), dir: 'SIM', msg: `${ch.label} cap ${ch.cap_installed ? 'PUT ON (StallGuard armed)' : 'REMOVED'}` },
            ].slice(-60);
          }
        }
        render();
      });
    });

    mountEl.querySelector('#mx-sim-wifi')?.addEventListener('click', async () => {
      if (mState.authenticated) {
        applyStatePayload(await api.toggleSimWifi());
      } else {
        mState.config.wifi_online = !mState.config.wifi_online;
        mState.config.wire_log = [
          ...(mState.config.wire_log || []),
          { ts: nowHms(), dir: 'SIM', msg: `Shed Wi-Fi switched ${mState.config.wifi_online ? 'ONLINE' : 'OFFLINE'}` },
        ].slice(-60);
      }
      render();
    });

    mountEl.querySelector('#mx-sim-arm')?.addEventListener('click', async () => {
      const wantArm = mState.config.shed_armed_state !== 'armed';
      if (mState.authenticated) {
        applyStatePayload(wantArm ? await api.armMixerShed() : await api.disarmMixerShed());
      } else {
        mState.config.shed_armed_state = wantArm ? 'armed' : 'disarmed';
      }
      render();
    });

    mountEl.querySelector('#mx-sim-clear-tray')?.addEventListener('click', async () => {
      if (mState.authenticated) {
        applyStatePayload(await api.clearSimPalette());
      } else {
        mState.config.palette_blobs = [];
        if (mState.config.shed_armed_state === 'waiting_on_palette') mState.config.shed_armed_state = 'armed';
      }
      render();
    });

    mountEl.querySelector('#mx-sim-clear-log')?.addEventListener('click', async () => {
      if (mState.authenticated) {
        applyStatePayload(await api.clearSimLog());
      } else {
        mState.config.wire_log = [];
      }
      render();
    });

    mountEl.querySelector('#mx-cfg-save')?.addEventListener('click', async () => {
      const payload = {
        adapter_type: mountEl.querySelector('#mx-cfg-adapter').value,
        speed_multiplier: parseFloat(mountEl.querySelector('#mx-cfg-speed').value) || 3.0,
        shed_endpoint_url: mountEl.querySelector('#mx-cfg-endpoint').value.trim(),
      };
      if (mState.authenticated) {
        applyStatePayload(await api.updateMixerConfig(payload));
      } else {
        Object.assign(mState.config, payload);
      }
      setBanner('ok', `Hardware mode updated (${payload.adapter_type}).`);
      render();
    });

    mountEl.querySelector('#mx-rotate-token')?.addEventListener('click', async () => {
      try {
        const res = await api.rotateMixerAgentToken();
        mState.freshToken = res.token;
        applyStatePayload(res.state);
        setBanner('ok', 'New Shed Device Token generated — copy it into your shed_agent.py command.');
      } catch (err) {
        setBanner('err', err.message);
      }
      render();
    });

    // Syringe Rack controls
    mountEl.querySelector('#mx-rack-arm')?.addEventListener('click', async () => {
      if (mState.authenticated) applyStatePayload(await api.armMixerShed());
      else mState.config.shed_armed_state = 'armed';
      render();
    });
    mountEl.querySelector('#mx-rack-disarm')?.addEventListener('click', async () => {
      if (mState.authenticated) applyStatePayload(await api.disarmMixerShed());
      else mState.config.shed_armed_state = 'disarmed';
      render();
    });

    mountEl.querySelectorAll('[data-mx-ch-card]').forEach((card) => {
      const id = Number(card.dataset.mxChCard);
      card.querySelector('.mx-ch-save')?.addEventListener('click', async () => {
        const payload = {
          enabled: card.querySelector('.mx-ch-enabled').checked,
          pigment_id: Number(card.querySelector('.mx-ch-pigment').value),
          syringe_capacity_ml: parseFloat(card.querySelector('.mx-ch-cap').value),
          prime_mm: parseFloat(card.querySelector('.mx-ch-prime').value),
          retract_mm: parseFloat(card.querySelector('.mx-ch-retract').value),
        };
        if (mState.authenticated) {
          applyStatePayload(await api.updateMixerChannel(id, payload));
        } else {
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
        render();
      });
      card.querySelectorAll('.mx-ch-jog').forEach((jb) => {
        jb.addEventListener('click', async () => {
          const d = parseFloat(jb.dataset.delta);
          if (mState.authenticated) applyStatePayload(await api.jogMixerChannel(id, d));
          else {
            const ch = mState.channels.find((c) => c.id === id);
            if (ch) ch.current_position_mm = Math.max(0, Math.min(ch.max_stroke_mm, ch.current_position_mm + d));
          }
          render();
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
        render();
      });
    });

    // Calibration controls
    mountEl.querySelector('#mx-cal-ch')?.addEventListener('change', (e) => {
      mState.selectedCalChannelId = Number(e.target.value);
      render();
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
        render();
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
        applyStatePayload(
          await api.applyMixerGravimetric({
            channel_id: chId,
            shots,
            ooze_observed: mountEl.querySelector('#mx-cal-ooze').checked,
          })
        );
        setBanner('ok', 'Gravimetric calibration saved (reversible in log below).');
      } catch (err) {
        setBanner('err', err.message);
      }
      render();
    });

    mountEl.querySelector('#mx-tint-submit')?.addEventListener('click', async () => {
      try {
        applyStatePayload(
          await api.applyMixerManualTinting({
            pigment_id: Number(mountEl.querySelector('#mx-tint-pig').value),
            tinting_strength: parseFloat(mountEl.querySelector('#mx-tint-val').value),
          })
        );
        setBanner('ok', 'Tinting strength updated.');
      } catch (err) {
        setBanner('err', err.message);
      }
      render();
    });

    mountEl.querySelector('#mx-fb-submit')?.addEventListener('click', async () => {
      try {
        applyStatePayload(
          await api.applyMixerPostMixFeedback({
            session_id: Number(mountEl.querySelector('#mx-fb-session').value),
            observed_hex: mountEl.querySelector('#mx-fb-hex').value,
            notes: mountEl.querySelector('#mx-fb-notes').value,
          })
        );
        setBanner('ok', 'Pigment strength refined from observed swatch.');
      } catch (err) {
        setBanner('err', err.message);
      }
      render();
    });

    mountEl.querySelector('#mx-spec-sample')?.addEventListener('click', () => {
      const sample = Array.from({ length: 31 }, (_, i) => Number((0.06 + (i / 30) * 0.44).toFixed(3)));
      mountEl.querySelector('#mx-spec-data').value = JSON.stringify({ reflectance: sample, specular_mode: 'SCE' });
    });

    mountEl.querySelector('#mx-spec-submit')?.addEventListener('click', async () => {
      try {
        applyStatePayload(
          await api.applyMixerSpectralImport({
            pigment_id: Number(mountEl.querySelector('#mx-spec-pig').value),
            raw_data: mountEl.querySelector('#mx-spec-data').value,
          })
        );
        setBanner('ok', 'Spectral R(λ) curve imported & K/S refit.');
      } catch (err) {
        setBanner('err', err.message);
      }
      render();
    });

    mountEl.querySelectorAll('.mx-cal-rollback').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          applyStatePayload(await api.rollbackMixerCalibration(Number(btn.dataset.calId)));
          setBanner('ok', 'Calibration rolled back.');
        } catch (err) {
          setBanner('err', err.message);
        }
        render();
      });
    });

    // Recipes controls
    mountEl.querySelectorAll('.mx-star-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!mState.authenticated) return;
        const res = await api.toggleStarMixerSession(Number(btn.dataset.sesId));
        applyStatePayload(res.state);
        render();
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
          mState.subTab = 'studio';
          await handleDispense('remote_tray');
          return;
        }
        try {
          const res = await api.dispenseMixerSession(Number(btn.dataset.sesId), { dispenseMode: 'remote_tray' });
          mState.activeSession = res.session;
          applyStatePayload(res.state);
          mState.subTab = 'studio';
          setBanner('ok', 'Re-dispense started.');
        } catch (err) {
          setBanner('err', err.message);
        }
        render();
      });
    });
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

  // Global Esc safety shortcut when dispensing
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (mState.dispensingLocal || mState.config?.shed_armed_state === 'dispensing')) {
      handleEmergencyStop();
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
      if (mState.initialized) {
        await refreshBootstrap();
      }
    },
  };
}
