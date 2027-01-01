"""Comprehensive tests for the Paint Mixer engine, simulator safety, per-user isolation, and Shed Agent protocol."""

from __future__ import annotations

import json
import numpy as np

from backend.auth import get_current_user, get_optional_user
from backend.mixer_engine import (
    default_guest_channels,
    default_pigment_definitions,
    delta_e2000,
    hex_to_lab,
    lab_to_hex,
    predict_colour,
    solve_recipe,
    spectrum_to_lab_and_hex,
)
from tests.conftest import make_user


def test_sharma_ciede2000_benchmarks_and_conversions():
    benchmarks = [
        ((50.0000, 2.6772, -79.7751), (50.0000, 0.0000, -82.7485), 2.0425),
        ((50.0000, 3.1571, -77.2803), (50.0000, 0.0000, -82.7485), 2.8615),
        ((50.0000, -1.3802, -84.2814), (50.0000, 0.0000, -82.7485), 1.0000),
        ((63.0109, -31.0961, -5.8663), (62.8187, -29.7946, -4.0864), 1.2630),
    ]
    for lab1, lab2, expected in benchmarks:
        assert abs(delta_e2000(lab1, lab2) - expected) < 0.001

    for hex_str in ("#F4F3EE", "#C89275", "#586238", "#284BB4", "#C74535"):
        lab = hex_to_lab(hex_str)
        back = lab_to_hex(*lab)
        assert delta_e2000(lab, hex_to_lab(back)) < 0.8

    white_lab, _ = spectrum_to_lab_and_hex(np.ones(31))
    assert abs(white_lab[0] - 100.0) < 0.25


def test_kubelka_munk_physics_and_scipy_solver():
    by_ci = {p["colour_index"]: p for p in default_pigment_definitions()}
    green_mix = predict_colour([
        {**by_ci["PY35"], "weight": 0.55},
        {**by_ci["PB29"], "weight": 0.25},
        {**by_ci["PW6"], "weight": 0.20},
    ])
    assert green_mix["lab"]["a"] < -8.0, f"Yellow+Blue should produce green (a* < -8), got {green_mix}"

    black_r = predict_colour([{**by_ci["PBk9"], "weight": 1.0}])["reflectance"]
    assert all(r >= 0.04 for r in black_r)

    channels = default_guest_channels()
    warm = solve_recipe(channels, "#C89275", volume_ml=1.5)
    assert warm["predicted_delta_e00"] < 1.5
    assert warm["out_of_gamut"] is False
    assert abs(sum(it["volume_ml"] for it in warm["items"]) - 1.5) < 0.02

    neon = solve_recipe(channels, "#00FF99", volume_ml=1.0)
    assert neon["out_of_gamut"] is True
    assert neon["predicted_delta_e00"] > 3.0
    assert neon["gamut_note"]

    # Disable CH5 (Ultramarine) and verify solver excludes it
    channels[4]["enabled"] = False
    no_blue = solve_recipe(channels, "#586238", volume_ml=1.0)
    assert "CH5" not in [it["channel_label"] for it in no_blue["items"]]


def test_guest_preview_and_strict_per_user_auth(test_env):
    app = test_env["app"]
    client = test_env["client"]

    # Guest bootstrap & preview work cleanly
    boot = client.get("/api/mixer/bootstrap")
    assert boot.status_code == 200
    assert boot.json()["authenticated"] is False
    chs = boot.json()["channels"]
    assert len(chs) == 6
    # Verify industrial paste-barrel defaults (30 cc CH1 + 5x 10 cc CH2-CH6)
    assert chs[0]["syringe_capacity_ml"] == 30.0
    assert chs[0]["barrel_inner_diameter_mm"] == 22.48
    assert abs(chs[0]["ml_per_mm"] - 0.3969) < 1e-4
    assert chs[0]["prime_mm"] == 0.45
    assert chs[0]["retract_mm"] == 0.45
    for ch in chs[1:]:
        assert ch["syringe_capacity_ml"] == 10.0
        assert ch["barrel_inner_diameter_mm"] == 15.75
        assert abs(ch["ml_per_mm"] - 0.1948) < 1e-4
        assert ch["prime_mm"] == 0.45
        assert ch["retract_mm"] == 0.45

    prev = client.post("/api/mixer/preview", json={"target_hex": "#C89275", "volume_ml": 1.5})
    assert prev.status_code == 200
    assert prev.json()["predicted_delta_e00"] < 1.5

    # Persisted endpoints require authentication
    assert client.post("/api/mixer/sessions", json={"target_hex": "#C89275"}).status_code == 401
    assert client.post("/api/mixer/hardware/arm").status_code == 401
    assert client.post("/api/mixer/agent/heartbeat", json={}).status_code == 401

    # Strict cross-user isolation (Alice vs Bob)
    alice = make_user(test_env["Session"], "sub-alice-mx", "alice-mx@example.com", "Alice")
    bob = make_user(test_env["Session"], "sub-bob-mx", "bob-mx@example.com", "Bob")

    app.dependency_overrides[get_current_user] = lambda: alice
    app.dependency_overrides[get_optional_user] = lambda: alice
    alice_state = client.get("/api/mixer/bootstrap").json()
    alice_ch1_id = alice_state["channels"][0]["id"]
    alice_ses = client.post("/api/mixer/sessions", json={"target_hex": "#C89275", "volume_ml": 1.0}).json()["session"]

    app.dependency_overrides[get_current_user] = lambda: bob
    app.dependency_overrides[get_optional_user] = lambda: bob
    assert client.patch(f"/api/mixer/channels/{alice_ch1_id}", json={"enabled": False}).status_code == 404
    assert client.post(f"/api/mixer/sessions/{alice_ses['id']}/star").status_code == 404


def test_simulator_dispense_safety_faults_and_calibration_rollback(test_env):
    app = test_env["app"]
    client = test_env["client"]
    alice = make_user(test_env["Session"], "sub-sim", "sim@example.com", "Sim")
    app.dependency_overrides[get_current_user] = lambda: alice
    app.dependency_overrides[get_optional_user] = lambda: alice

    boot = client.get("/api/mixer/bootstrap").json()
    ch1 = boot["channels"][0]
    ch2 = boot["channels"][1]

    # Disarmed remote dispense is blocked with 409
    client.post("/api/mixer/hardware/disarm")
    blocked = client.post(
        "/api/mixer/sessions",
        json={"target_hex": "#C89275", "volume_ml": 1.0, "dispense_mode": "remote_tray", "auto_dispense": True},
    )
    assert blocked.status_code == 409

    # Re-arm and dispense successfully onto virtual waiting palette
    client.post("/api/mixer/hardware/arm")
    ok_res = client.post(
        "/api/mixer/sessions",
        json={"target_hex": "#C89275", "volume_ml": 1.0, "dispense_mode": "remote_tray", "auto_dispense": True},
    )
    assert ok_res.status_code == 201, ok_res.text
    ses = ok_res.json()["session"]
    st = ok_res.json()["state"]
    assert ses["status"] == "waiting_on_palette"
    assert st["config"]["shed_armed_state"] == "waiting_on_palette"
    assert len(st["config"]["palette_blobs"]) == len(ses["items"])

    # Put virtual cap on CH1 -> triggers StallGuard fault cutoff
    client.post("/api/mixer/simulator/clear-palette")
    client.post(f"/api/mixer/simulator/toggle-cap/{ch1['id']}")
    fault_res = client.post(
        "/api/mixer/sessions",
        json={"target_hex": "#C89275", "volume_ml": 1.0, "dispense_mode": "remote_tray", "auto_dispense": True},
    )
    assert fault_res.status_code == 201
    assert fault_res.json()["session"]["status"] == "faulted"
    assert "CH1" in fault_res.json()["session"]["fault_message"]
    client.post(f"/api/mixer/simulator/toggle-cap/{ch1['id']}")

    # Simulated Wi-Fi offline blocks dispense cleanly (503)
    client.post("/api/mixer/hardware/arm")
    client.post("/api/mixer/simulator/toggle-wifi")
    off_res = client.post(
        "/api/mixer/sessions",
        json={"target_hex": "#C89275", "volume_ml": 1.0, "dispense_mode": "remote_tray", "auto_dispense": True},
    )
    assert off_res.status_code == 503
    client.post("/api/mixer/simulator/toggle-wifi")

    # Virtual 0.01 g scale shot + gravimetric calibration + 1-click rollback
    orig_ml_per_mm = ch2["ml_per_mm"]
    orig_retract = ch2["retract_mm"]
    shot_res = client.post("/api/mixer/calibrations/simulate-scale", json={"channel_id": ch2["id"], "volume_ml": 0.2})
    assert shot_res.status_code == 200
    assert shot_res.json()["shot"]["measured_g"] > 0

    cal_st = client.post(
        "/api/mixer/calibrations/gravimetric",
        json={
            "channel_id": ch2["id"],
            "shots": [{"requested_ml": 0.05, "measured_g": 0.09}, {"requested_ml": 0.20, "measured_g": 0.35}],
            "ooze_observed": True,
        },
    ).json()
    ch2_after = next(c for c in cal_st["channels"] if c["id"] == ch2["id"])
    assert ch2_after["retract_mm"] > orig_retract
    cal_id = cal_st["calibrations"][0]["id"]

    rolled = client.post(f"/api/mixer/calibrations/{cal_id}/rollback").json()
    ch2_restored = next(c for c in rolled["channels"] if c["id"] == ch2["id"])
    assert abs(ch2_restored["ml_per_mm"] - orig_ml_per_mm) < 1e-4
    assert abs(ch2_restored["retract_mm"] - orig_retract) < 1e-4

    # Spectral JSON import + rollback
    pig = boot["pigments"][2]
    spec_payload = json.dumps({"reflectance": [round(0.06 + i * 0.015, 3) for i in range(31)], "specular_mode": "SCE"})
    spec_st = client.post(
        "/api/mixer/calibrations/spectral-import",
        json={"pigment_id": pig["id"], "raw_data": spec_payload},
    ).json()
    pig_after = next(p for p in spec_st["pigments"] if p["id"] == pig["id"])
    assert pig_after["calibration_version"] == pig["calibration_version"] + 1


def test_outbound_shed_agent_end_to_end_protocol(test_env):
    app = test_env["app"]
    client = test_env["client"]
    alice = make_user(test_env["Session"], "sub-agent", "agent@example.com", "Agent")
    app.dependency_overrides[get_current_user] = lambda: alice
    app.dependency_overrides[get_optional_user] = lambda: alice

    # Generate Shed Device Token & switch adapter to shed_agent
    tok_res = client.post("/api/mixer/hardware/agent-token")
    assert tok_res.status_code == 200
    token = tok_res.json()["token"]
    assert token.startswith("asmix_")

    client.patch("/api/mixer/config", json={"adapter_type": "shed_agent"})
    client.post("/api/mixer/hardware/arm")

    # Queue remote job from Art Studio
    q_res = client.post(
        "/api/mixer/sessions",
        json={"target_hex": "#586238", "volume_ml": 1.0, "dispense_mode": "remote_tray", "auto_dispense": True},
    )
    assert q_res.status_code == 201
    job_id = q_res.json()["session"]["id"]
    assert q_res.json()["session"]["status"] == "queued_for_agent"

    # Bad token rejected
    assert client.post("/api/mixer/agent/heartbeat", json={}, headers={"Authorization": "Bearer wrong"}).status_code == 401

    # Valid shed agent polls outbound and claims job
    headers = {"Authorization": f"Bearer {token}"}
    hb = client.post("/api/mixer/agent/heartbeat", json={"firmware": "shed-agent-sim"}, headers=headers)
    assert hb.status_code == 200
    job = hb.json()["job"]
    assert job["job_id"] == job_id
    assert len(job["steps"]) >= 1

    # Agent reports progress + completion
    first_step = job["steps"][0]
    prog = client.post(
        f"/api/mixer/agent/jobs/{job_id}/progress",
        json={
            "channel_label": first_step["channel_label"],
            "phase": "completed",
            "position_mm": 5.2,
            "blob": {
                "channel_label": first_step["channel_label"],
                "position": first_step["channel_position"],
                "pigment_name": first_step["pigment_name"],
                "hex": first_step["display_hex"],
                "volume_ml": first_step["volume_ml"],
            },
            "wire_message": "OK",
        },
        headers=headers,
    )
    assert prog.status_code == 200

    done = client.post(
        f"/api/mixer/agent/jobs/{job_id}/complete",
        json={"status": "waiting_on_palette"},
        headers=headers,
    )
    assert done.status_code == 200

    final_state = client.get("/api/mixer/bootstrap").json()
    assert final_state["config"]["agent_online"] is True
    assert final_state["config"]["shed_armed_state"] == "waiting_on_palette"
    assert len(final_state["config"]["palette_blobs"]) == 1
