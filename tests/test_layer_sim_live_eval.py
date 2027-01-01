"""Live Gemini API evaluation tests for Step 3 Layer Simulator across 4 diverse oil-painting archetypes.

Strictly manual-only: excluded from default pytest runs via pyproject.toml addopts AND
skipped unless invoked with `--run-live-gemini` (or RUN_LIVE_GEMINI_EVAL=1).
"""

from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest

from backend.config import get_settings
from backend.layer_sim_eval import (
    CORPUS_CASES,
    CorpusCase,
    audit_layer_plan_vlm,
    compute_progression_cv_metrics,
    critique_rendered_progression_vlm,
    load_rgb_image,
    make_run_dir,
    save_eval_artifacts,
)
from backend.layer_simulator_engine import (
    LayerSimError,
    analyze_painting_layers_vlm,
    build_stage1_underdrawing_and_lines,
    build_stage2_foundational_peel_prompt,
    compose_regional_stages_oklab,
    peel_painting_stage_vlm,
    render_toned_linen_ground,
)

pytestmark = pytest.mark.live_gemini


@pytest.fixture(scope="module", autouse=True)
def _require_live_opt_in(pytestconfig: pytest.Config):
    opted_in = bool(pytestconfig.getoption("--run-live-gemini")) or (
        os.environ.get("RUN_LIVE_GEMINI_EVAL") == "1"
    )
    if not opted_in:
        pytest.skip(
            "Manual-only live Gemini spec (never run automatically on deploy). "
            "Pass --run-live-gemini -m live_gemini only when explicitly requested by the user."
        )
    if not get_settings().gemini_configured:
        pytest.skip("GEMINI_API_KEY is not configured; skipping live Gemini eval suite.")


def _assert_not_fatal_api_error(exc: LayerSimError) -> None:
    if exc.code in ("gemini_credits_depleted", "gemini_auth_error", "gemini_not_configured"):
        pytest.fail(f"Fatal Gemini API error ({exc.code}, HTTP {exc.http_status}): {exc}")
    raise exc


@pytest.fixture(scope="module")
def eval_run_dir() -> Path:
    return make_run_dir()


def _plan_and_audit_case(case: CorpusCase) -> tuple[str, dict[str, Any], dict[str, Any]]:
    settings = get_settings()
    artwork_rgb = load_rgb_image(case.path)
    try:
        plan = analyze_painting_layers_vlm(
            artwork_rgb,
            api_key=settings.gemini_api_key,
            planner_model=settings.gemini_planner_model,
            target_stages=7,
            run_pre_brief=True,
        )
        audit = audit_layer_plan_vlm(
            artwork_rgb,
            plan,
            api_key=settings.gemini_api_key,
            model=settings.gemini_planner_model,
        )
    except LayerSimError as exc:
        _assert_not_fatal_api_error(exc)
    return case.slug, plan, audit


@pytest.fixture(scope="module")
def planned_corpus_results() -> dict[str, tuple[dict[str, Any], dict[str, Any]]]:
    """Run Phase 0 + Phase 1 + plan audit once per eval session across all 4 corpus paintings."""
    results: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(_plan_and_audit_case, case) for case in CORPUS_CASES]
        for fut in futures:
            slug, plan, audit = fut.result()
            results[slug] = (plan, audit)
    return results


def test_live_phase_creator_plans_all_corpus_archetypes(
    planned_corpus_results: dict[str, tuple[dict[str, Any], dict[str, Any]]],
):
    failures: list[str] = []
    for case in CORPUS_CASES:
        plan, audit = planned_corpus_results[case.slug]
        brief = plan.get("strategy_brief") or {}
        print(
            f"\n[PLAN AUDIT] {case.slug}: genre={brief.get('genre')} "
            f"scheme={brief.get('spatial_scheme')} "
            f"perforated={len(brief.get('perforated_or_dabbed_overlays') or [])} "
            f"thin={len(brief.get('true_thin_overlays') or [])} "
            f"overall_pass={audit['overall_pass']} defects={audit['defects']}"
        )
        if not audit["overall_pass"] or audit["defects"]:
            failures.append(f"{case.slug}: audit={audit}")

    assert not failures, "Plan audit failed:\n" + "\n".join(failures)


def _render_and_critique_case(
    case: CorpusCase,
    run_dir: Path,
    plan: dict[str, Any],
    plan_audit: dict[str, Any],
) -> dict[str, Any]:
    settings = get_settings()
    artwork_rgb = load_rgb_image(case.path)
    try:
        stages_list = plan["stages"]
        ground_hex = plan["ground"]["hex"]
        strategy_brief = plan.get("strategy_brief")

        stages_rgb: dict[int, Any] = {6: artwork_rgb}
        # Exact 7-stage production pipeline: 2 clean global peels (S6->S5, S5->S2) + OKLab regional compositing (S3, S4)
        peel5_prompt = (stages_list[6].get("reverse_peel_prompt") or "").strip() or (
            "Subtract ONLY final crisp defining details, cross-area thin overlays, and pinpoint impasto accents "
            "while keeping mid-sized forms and modeling intact."
        )
        stages_rgb[5], _meta5 = peel_painting_stage_vlm(
            artwork_rgb,
            peel5_prompt,
            ground_hex=ground_hex,
            api_key=settings.gemini_api_key,
            image_model=settings.gemini_image_pro_model,
            target_stage_index=5,
            total_stages=7,
            finished_rgb=artwork_rgb,
            strategy_brief=strategy_brief,
        )
        s2_prompt = build_stage2_foundational_peel_prompt(stages_list, strategy_brief)
        stages_rgb[2], _meta2 = peel_painting_stage_vlm(
            stages_rgb[5],
            s2_prompt,
            ground_hex=ground_hex,
            api_key=settings.gemini_api_key,
            image_model=settings.gemini_image_pro_model,
            target_stage_index=2,
            total_stages=7,
            finished_rgb=artwork_rgb,
            strategy_brief=strategy_brief,
        )
        s3_rgb, s4_rgb, _comp_meta = compose_regional_stages_oklab(
            stages_rgb[2], stages_rgb[5], strategy_brief
        )
        stages_rgb[3] = s3_rgb
        stages_rgb[4] = s4_rgb

        h, w = artwork_rgb.shape[:2]
        ground_rgb = render_toned_linen_ground(w, h, ground_hex)
        stage1_rgb, _line_png = build_stage1_underdrawing_and_lines(
            stages_rgb[2],
            ground_rgb,
            models_dir=settings.models_dir,
        )
        stages_rgb[0] = ground_rgb
        stages_rgb[1] = stage1_rgb

        cv_metrics = compute_progression_cv_metrics(stages_rgb)
        render_critique = critique_rendered_progression_vlm(
            stages_rgb,
            plan,
            api_key=settings.gemini_api_key,
            model=settings.gemini_planner_model,
        )
    except LayerSimError as exc:
        _assert_not_fatal_api_error(exc)

    sheet_path, report_path = save_eval_artifacts(
        run_dir,
        case.slug,
        plan,
        stages_rgb,
        cv_metrics,
        plan_audit,
        render_critique,
    )
    return {
        "slug": case.slug,
        "sheet_path": sheet_path,
        "report_path": report_path,
        "cv_metrics": cv_metrics,
        "plan_audit": plan_audit,
        "render_critique": render_critique,
    }


def test_live_full_render_progression_across_corpus_archetypes(
    eval_run_dir: Path,
    planned_corpus_results: dict[str, tuple[dict[str, Any], dict[str, Any]]],
):
    outcomes: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(
                _render_and_critique_case,
                case,
                eval_run_dir,
                planned_corpus_results[case.slug][0],
                planned_corpus_results[case.slug][1],
            )
            for case in CORPUS_CASES
        ]
        for fut in futures:
            outcomes.append(fut.result())

    failures: list[str] = []
    for item in outcomes:
        slug = item["slug"]
        cv = item["cv_metrics"]
        crit = item["render_critique"]
        print(
            f"\n[LIVE RENDER] {slug}\n"
            f"  sheet={item['sheet_path']}\n"
            f"  sky_occ={cv['sky_occlusion_expansion_pct']}% by_stage={cv['sky_occlusion_by_stage']}\n"
            f"  step_dE={cv['step_mean_oklab_de']} max_share={cv['max_step_share']}\n"
            f"  blur_clone_dE={cv['s2_blur_clone_de']} coarse_p95_dE={cv['s2_vs_s5_coarse_p95_de']} is_mere_blur={cv['is_mere_blur_of_s5']}\n"
            f"  detail_energy={cv['detail_energy_by_stage']}\n"
            f"  critic_pass={crit['overall_pass']} pacing={crit['pacing_score']}\n"
            f"  invented={crit['invented_or_added_objects']}\n"
            f"  solid_blobs={crit['solid_blob_over_airy_background_errors']}\n"
            f"  wrong_struct_or_colour={crit['wrong_structure_or_colour_requiring_repaint']}\n"
            f"  flat_vector={crit['flat_cartoon_vector_stages']}\n"
            f"  blurred_stages={crit['blurred_or_unsimplified_stages']}\n"
            f"  summary={crit['summary']}"
        )
        case_errs: list[str] = []
        if cv["sky_occlusion_expansion_pct"] >= 12.0:
            case_errs.append(f"sky_occlusion_expansion_pct={cv['sky_occlusion_expansion_pct']}% >= 12.0%")
        if cv["is_mere_blur_of_s5"]:
            case_errs.append(
                f"is_mere_blur_of_s5=True (blur_clone_dE={cv['s2_blur_clone_de']}, coarse_p95_dE={cv['s2_vs_s5_coarse_p95_de']})"
            )
        if cv["detail_energy_by_stage"][2] >= cv["detail_energy_by_stage"][6]:
            case_errs.append(
                f"detail_energy S2 ({cv['detail_energy_by_stage'][2]}) >= S6 ({cv['detail_energy_by_stage'][6]})"
            )
        if cv["max_step_share"] >= 0.75:
            case_errs.append(f"max_step_share={cv['max_step_share']} >= 0.75")
        if crit["invented_or_added_objects"]:
            case_errs.append(f"invented_or_added_objects={crit['invented_or_added_objects']}")
        if crit["solid_blob_over_airy_background_errors"]:
            case_errs.append(f"solid_blob_over_airy_background_errors={crit['solid_blob_over_airy_background_errors']}")
        if crit["wrong_structure_or_colour_requiring_repaint"]:
            case_errs.append(f"wrong_structure_or_colour_requiring_repaint={crit['wrong_structure_or_colour_requiring_repaint']}")
        if crit["flat_cartoon_vector_stages"]:
            case_errs.append(f"flat_cartoon_vector_stages={crit['flat_cartoon_vector_stages']}")
        if crit["blurred_or_unsimplified_stages"]:
            case_errs.append(f"blurred_or_unsimplified_stages={crit['blurred_or_unsimplified_stages']}")
        if not crit["overall_pass"]:
            case_errs.append(f"critic overall_pass=False (pacing={crit['pacing_score']})")
        if case_errs:
            failures.append(f"{slug} ({item['sheet_path']}):\n  - " + "\n  - ".join(case_errs))

    assert not failures, "Live render eval failed:\n" + "\n".join(failures)
