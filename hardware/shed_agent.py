#!/usr/bin/env python3
"""Outbound Shed Agent for Art Studio (artstudio.cloud) -> Shed Manta M8P + CB1.

Runs on the shed CB1 mini-computer (or on your Mac with --simulate today!).
Connects OUTBOUND over HTTPS using your per-user Shed Device Token — zero router
port-forwarding required — and stops polling automatically once disarmed or waiting
on the palette so Fly.io scales back to zero when idle.

Examples:
  # Mimic the physical shed machine on your Mac against local dev server:
  python3 hardware/shed_agent.py --server http://localhost:8000 --token YOUR_TOKEN --simulate

  # Test forgotten-cap StallGuard fault on CH2 over real HTTP:
  python3 hardware/shed_agent.py --server http://localhost:8000 --token YOUR_TOKEN --simulate --cap-fault ch2

  # Real shed deployment on BIGTREETECH CB1 talking to local Moonraker:
  python3 hardware/shed_agent.py --server https://artstudio.cloud --token YOUR_TOKEN --moonraker http://127.0.0.1:7125
"""

from __future__ import annotations

import argparse
import datetime
import json
import sys
import time
import urllib.error
import urllib.request
from typing import Any


def post_json(url: str, payload: dict[str, Any], token: str | None = None, timeout: float = 15.0) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def execute_step(
    server: str,
    token: str,
    job_id: int,
    step: dict[str, Any],
    simulate: bool,
    moonraker_url: str | None,
    cap_fault: str | None,
) -> tuple[bool, str | None]:
    ch_label = step["channel_label"]
    axis = step["driver_axis_key"]
    start_mm = float(step.get("start_mm", 2.0))
    stroke_mm = float(step.get("stroke_mm", 0.0))
    new_pos = round(start_mm + stroke_mm, 3)

    def report(phase: str, **extra: Any) -> dict[str, Any]:
        body = {"channel_label": ch_label, "phase": phase, **extra}
        return post_json(f"{server}/api/mixer/agent/jobs/{job_id}/progress", body, token=token)

    if simulate:
        print(f"[shed-agent] {ch_label}: priming ({step.get('prime_mm', 0.45)} mm)...")
        res = report("priming", wire_message=f"AGENT SIM: {ch_label} priming")
        if res.get("abort"):
            return False, "Stopped via Emergency Stop"
        time.sleep(0.35)

        if cap_fault and axis.lower() == cap_fault.lower():
            msg = f"StallGuard blocked nozzle / forgotten tip cap on {ch_label}"
            print(f"[shed-agent] FAULT: {msg}")
            report("fault", fault_message=msg, wire_message=f"FAULT {msg}")
            return False, msg

        print(f"[shed-agent] {ch_label}: extruding {step['volume_ml']} mL ({stroke_mm} mm)...")
        res = report("extruding", wire_message=f"AGENT SIM: {ch_label} extruding {step['volume_ml']} mL")
        if res.get("abort"):
            return False, "Stopped via Emergency Stop"
        time.sleep(0.5)

        print(f"[shed-agent] {ch_label}: dwelling ({step.get('dwell_ms', 450)} ms)...")
        report("dwelling")
        time.sleep(0.3)

        print(f"[shed-agent] {ch_label}: anti-ooze retract ({step.get('retract_mm', 0.45)} mm)...")
        report("retracting")
        time.sleep(0.25)

        blob = {
            "channel_label": ch_label,
            "position": step.get("channel_position", 1),
            "pigment_name": step.get("pigment_name", ""),
            "hex": step.get("display_hex", "#777777"),
            "volume_ml": round(float(step["volume_ml"]), 3),
            "dispensed_at": datetime.datetime.now(datetime.timezone.utc).strftime("%H:%M:%S"),
        }
        report("completed", position_mm=new_pos, blob=blob, wire_message=f"OK {ch_label} pos={new_pos:.2f}mm")
        return True, None

    # Live Moonraker execution on local CB1 (atomic on-device macro)
    assert moonraker_url
    script = (
        f"DISPENSE_CHANNEL CHANNEL={axis} START_MM={start_mm:.3f} "
        f"PRIME_MM={float(step.get('prime_mm', 0.45)):.3f} EXTRUDE_MM={stroke_mm:.3f} "
        f"EXTRUDE_SPEED={float(step.get('extrude_mm_s', 1.2)):.2f} DWELL_MS={int(step.get('dwell_ms', 450))} "
        f"RETRACT_MM={float(step.get('retract_mm', 0.45)):.3f} RETRACT_SPEED={float(step.get('retract_mm_s', 4.0)):.2f}"
    )
    print(f"[shed-agent] Moonraker GCODE >> {script}")
    report("extruding", wire_message=script)
    post_json(f"{moonraker_url.rstrip('/')}/printer/gcode/script", {"script": script}, timeout=35.0)
    report("completed", position_mm=new_pos, wire_message=f"OK {ch_label} COMPLETE")
    return True, None


def main() -> int:
    parser = argparse.ArgumentParser(description="Art Studio Shed Paint Mixer Outbound Agent")
    parser.add_argument("--server", required=True, help="Art Studio URL (e.g. http://localhost:8000 or https://artstudio.cloud)")
    parser.add_argument("--token", required=True, help="Shed Device Token generated in Art Studio -> Paint Mixer -> Virtual Shed Bench")
    parser.add_argument("--simulate", action="store_true", help="Simulate physical syringes without a Moonraker board")
    parser.add_argument("--moonraker", default="http://127.0.0.1:7125", help="Local Moonraker URL on CB1")
    parser.add_argument("--cap-fault", default=None, help="Optional axis key (e.g. ch2) to trigger a simulated forgotten-cap StallGuard fault")
    parser.add_argument("--poll-seconds", type=float, default=2.5, help="Heartbeat interval while armed")
    parser.add_argument("--stay-awake", action="store_true", help="Keep polling after job completes instead of sleeping automatically")
    args = parser.parse_args()

    server = args.server.rstrip("/")
    print(f"[shed-agent] Connecting outbound to {server} (mode={'SIMULATE' if args.simulate else args.moonraker})")
    print("[shed-agent] Press Ctrl+C to stop.")

    try:
        while True:
            try:
                hb = post_json(
                    f"{server}/api/mixer/agent/heartbeat",
                    {"firmware": "shed-agent-sim" if args.simulate else "klipper-moonraker"},
                    token=args.token,
                    timeout=10.0,
                )
            except (urllib.error.URLError, TimeoutError) as exc:
                print(f"[shed-agent] Heartbeat warning: {exc}")
                time.sleep(args.poll_seconds)
                continue

            if hb.get("abort") and not args.simulate:
                try:
                    post_json(f"{args.moonraker.rstrip('/')}/printer/emergency_stop", {}, timeout=2.0)
                except Exception:
                    pass

            job = hb.get("job")
            if job:
                job_id = job["job_id"]
                print(f"[shed-agent] Received Job #{job_id} ({job['target_hex']}, {len(job['steps'])} channels)")
                failed_msg: str | None = None
                for step in job["steps"]:
                    ok, err = execute_step(
                        server=server,
                        token=args.token,
                        job_id=job_id,
                        step=step,
                        simulate=args.simulate,
                        moonraker_url=None if args.simulate else args.moonraker,
                        cap_fault=args.cap_fault,
                    )
                    if not ok:
                        failed_msg = err
                        break

                final_status = "faulted" if failed_msg else "waiting_on_palette"
                post_json(
                    f"{server}/api/mixer/agent/jobs/{job_id}/complete",
                    {"status": final_status, "fault_message": failed_msg},
                    token=args.token,
                )
                print(f"[shed-agent] Job #{job_id} finished -> {final_status}")
                if not args.stay_awake:
                    print("[shed-agent] Mix waiting on palette; going quiet so artstudio.cloud can sleep.")
                    return 0

            time.sleep(args.poll_seconds)
    except KeyboardInterrupt:
        print("\n[shed-agent] Stopped.")
        return 0


if __name__ == "__main__":
    sys.exit(main())
