"""Market status, Action-First Trade Calls, 4,100-item Scanner & lazy /timeseries charts."""

from __future__ import annotations

import time
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.auth import require_auth
from app.engine.strategies import (
    build_item_overnight_plan,
    compute_sleep_schedule_context,
    generate_overnight_flips,
    generate_trade_calls,
)
from app.engine.tax import calculate_ge_tax
from app.entitlements import FeatureKey, build_entitlements_payload, has_feature
from app.routers.system import compute_quick_health

router = APIRouter(prefix="/api/market", tags=["market"], dependencies=[Depends(require_auth)])


class OvernightPickUpsertRequest(BaseModel):
    item_id: int = Field(ge=1)
    tier: str = Field(default="balanced", pattern="^(safe|balanced|bold)$")
    buy_price: Optional[int] = Field(default=None, ge=1)
    sell_price: Optional[int] = Field(default=None, ge=1)
    quantity: Optional[int] = Field(default=None, ge=1)
    best_sell_hour_local: Optional[int] = Field(default=None, ge=0, le=23)
    bed_hour: Optional[int] = Field(default=None, ge=0, le=23)
    wake_hour: Optional[int] = Field(default=None, ge=0, le=23)
    tz_offset_min: int = Field(default=0, ge=-720, le=840)


@router.get("/status")
async def market_status(request: Request) -> dict[str, Any]:
    state = request.app.state.market_state
    wiki = request.app.state.wiki_client
    db = request.app.state.db
    health_status, health_issues = compute_quick_health(state, wiki, db.db_path)
    return {
        "ready": state.bootstrap_fast_done,
        "enrichment_done": state.bootstrap_bg_done,
        "bootstrap": state.bootstrap_progress,
        "items_tracked": len(state.metrics),
        "last_latest_update": state.last_latest_update,
        "last_recompute_ms": round(state.last_recompute_ms, 2),
        "nature_rune_price": state.nature_rune_price,
        "total_wiki_requests": wiki.total_requests,
        "health_status": health_status,
        "health_issues": health_issues,
        "entitlements": build_entitlements_payload(request.app.state.settings),
    }


@router.post("/refresh")
async def refresh_market_now(request: Request) -> dict[str, Any]:
    """Pull fresh /latest quotes from OSRS Wiki immediately (3s cooldown guard)."""
    collector = request.app.state.collector
    return await collector.refresh_latest_now(min_interval_sec=3)


@router.get("/trade-calls")
async def get_trade_calls(
    request: Request,
    cash_stack: Optional[int] = Query(default=None, ge=10_000),
    free_slots: Optional[int] = Query(default=None, ge=1, le=8),
    mode: str = Query(default="auto_mix", pattern="^(auto_mix|fast_flip|overnight|dump_sniper|alch_floor)$"),
    members: Optional[bool] = Query(default=None),
    min_safety: int = Query(default=45, ge=0, le=100),
    count: int = Query(default=12, ge=1, le=30),
    ml_boost: bool = Query(default=True),
) -> dict[str, Any]:
    state = request.app.state.market_state
    repo = request.app.state.repo
    settings = request.app.state.settings
    ml = getattr(request.app.state, "ml_predictor", None)
    saved = await repo.get_all_settings()

    eff_cash = cash_stack if cash_stack is not None else int(saved.get("cash_stack", settings.default_cash_stack))
    eff_members = members if members is not None else bool(saved.get("members", settings.default_members))

    max_ge_slots = 8 if eff_members else 3
    configured_slots = min(max_ge_slots, int(saved.get("ge_slots", settings.default_ge_slots)))
    eff_free_slots = min(max_ge_slots, free_slots) if free_slots is not None else max(1, configured_slots)

    ml_allowed = has_feature(FeatureKey.ML_PREDICTIONS, settings)
    ml_boost_allowed = has_feature(FeatureKey.ML_BOOST, settings)
    ml_loaded = bool(ml_allowed and ml and ml.loaded)
    ml_validated = bool(ml_allowed and ml and ml.validated)
    eff_ml_boost = bool(ml_boost_allowed and ml_boost and ml_validated)

    calls = generate_trade_calls(
        state=state,
        cash_stack=eff_cash,
        free_slots=eff_free_slots,
        mode=mode,
        members=eff_members,
        min_safety=min_safety,
        count=count,
        ml_predictions=(ml.predictions if ml_loaded else None),
        ml_boost_active=eff_ml_boost,
    )
    total_est_profit = sum(c["est_net_profit"] for c in calls[:eff_free_slots])
    total_est_gp_hr = sum(c["est_gp_per_hour"] for c in calls[:eff_free_slots])
    total_capital = sum(c["capital_required"] for c in calls[:eff_free_slots])

    return {
        "cash_stack": eff_cash,
        "free_slots": eff_free_slots,
        "active_slots_count": 0,
        "mode": mode,
        "members": eff_members,
        "ml_meta": {
            "loaded": ml_loaded,
            "validated": ml_validated,
            "boost_active": eff_ml_boost,
        },
        "summary": {
            "allocated_capital": total_capital,
            "est_batch_profit": total_est_profit,
            "est_combined_gp_per_hour": total_est_gp_hr,
        },
        "calls": calls,
    }


@router.get("/overnight")
async def get_overnight_flips(
    request: Request,
    cash_stack: Optional[int] = Query(default=None, ge=10_000),
    slots: int = Query(default=8, ge=1, le=8),
    style: str = Query(default="balanced", pattern="^(balanced|safe|high_margin)$"),
    members: Optional[bool] = Query(default=None),
    count: int = Query(default=24, ge=1, le=40),
    ml_boost: bool = Query(default=True),
    bed_hour: Optional[int] = Query(default=None, ge=0, le=23),
    wake_hour: Optional[int] = Query(default=None, ge=0, le=23),
    tz_offset_min: int = Query(default=0, ge=-720, le=840),
) -> dict[str, Any]:
    state = request.app.state.market_state
    repo = request.app.state.repo
    settings = request.app.state.settings
    ml = getattr(request.app.state, "ml_predictor", None)
    saved = await repo.get_all_settings()

    eff_cash = cash_stack if cash_stack is not None else int(saved.get("cash_stack", settings.default_cash_stack))
    eff_members = members if members is not None else bool(saved.get("members", settings.default_members))
    eff_slots = min(slots, 8 if eff_members else 3)
    eff_bed = bed_hour if bed_hour is not None else int(saved.get("bed_hour", 23))
    eff_wake = wake_hour if wake_hour is not None else int(saved.get("wake_hour", 7))

    ml_allowed = has_feature(FeatureKey.ML_PREDICTIONS, settings)
    ml_boost_allowed = has_feature(FeatureKey.ML_BOOST, settings)
    ml_loaded = bool(ml_allowed and ml and ml.loaded)
    ml_validated = bool(ml_allowed and ml and ml.validated)
    eff_ml_boost = bool(ml_boost_allowed and ml_boost and ml_validated)

    schedule = compute_sleep_schedule_context(
        bed_hour_local=eff_bed,
        wake_hour_local=eff_wake,
        tz_offset_min=tz_offset_min,
    )

    flips = generate_overnight_flips(
        state=state,
        cash_stack=eff_cash,
        slots=eff_slots,
        style=style,
        members=eff_members,
        count=count,
        ml_predictions=(ml.predictions if ml_loaded else None),
        ml_boost_active=eff_ml_boost,
        bed_hour_local=eff_bed,
        wake_hour_local=eff_wake,
        tz_offset_min=tz_offset_min,
    )
    planned = flips[:eff_slots]
    total_capital = sum(f["capital_required"] for f in planned)
    total_profit = sum(f["est_net_profit"] for f in planned)
    avg_roi = (total_profit / total_capital * 100.0) if total_capital > 0 else 0.0

    return {
        "cash_stack": eff_cash,
        "slots": eff_slots,
        "style": style,
        "members": eff_members,
        "schedule": schedule,
        "ml_meta": {
            "loaded": ml_loaded,
            "validated": ml_validated,
            "boost_active": eff_ml_boost,
        },
        "summary": {
            "allocated_capital": total_capital,
            "est_overnight_profit": total_profit,
            "avg_roi_pct": round(avg_roi, 2),
            "picks_count": len(flips),
        },
        "flips": flips,
    }


@router.get("/overnight/item/{item_id}")
async def get_overnight_item_plan(
    item_id: int,
    request: Request,
    cash_stack: Optional[int] = Query(default=None, ge=10_000),
    slots: int = Query(default=8, ge=1, le=8),
    style: str = Query(default="balanced", pattern="^(balanced|safe|high_margin)$"),
    bed_hour: Optional[int] = Query(default=None, ge=0, le=23),
    wake_hour: Optional[int] = Query(default=None, ge=0, le=23),
    tz_offset_min: int = Query(default=0, ge=-720, le=840),
) -> dict[str, Any]:
    """Build a live Sleep-to-Day Flight Plan for any individual item."""
    state = request.app.state.market_state
    repo = request.app.state.repo
    settings = request.app.state.settings
    ml = getattr(request.app.state, "ml_predictor", None)
    m = state.metrics.get(item_id)
    if not m:
        raise HTTPException(status_code=404, detail="Item not found")

    saved = await repo.get_all_settings()
    eff_cash = cash_stack if cash_stack is not None else int(saved.get("cash_stack", settings.default_cash_stack))
    eff_bed = bed_hour if bed_hour is not None else int(saved.get("bed_hour", 23))
    eff_wake = wake_hour if wake_hour is not None else int(saved.get("wake_hour", 7))

    ml_allowed = has_feature(FeatureKey.ML_PREDICTIONS, settings)
    ml_loaded = bool(ml_allowed and ml and ml.loaded)
    ml_validated = bool(ml_allowed and ml and ml.validated)
    ml_pred = ml.predictions.get(item_id) if ml_loaded else None

    built = build_item_overnight_plan(
        m=m,
        state=state,
        cash_stack=eff_cash,
        slots=slots,
        style=style,
        bed_hour_local=eff_bed,
        wake_hour_local=eff_wake,
        tz_offset_min=tz_offset_min,
        ml_pred=ml_pred,
        ml_boost_active=ml_validated,
        relaxed=True,
    )
    if built is None:
        raise HTTPException(status_code=400, detail="Item has insufficient live quotes for an overnight plan")

    schedule = compute_sleep_schedule_context(
        bed_hour_local=eff_bed,
        wake_hour_local=eff_wake,
        tz_offset_min=tz_offset_min,
    )
    return {"schedule": schedule, "flip": built[1]}


@router.get("/overnight/picks")
async def list_overnight_picks(request: Request) -> dict[str, Any]:
    """Return user's lightweight Tonight's Picks hydrated with live quotes & post-tax P&L."""
    state = request.app.state.market_state
    repo = request.app.state.repo
    settings = request.app.state.settings
    ml = getattr(request.app.state, "ml_predictor", None)
    ml_allowed = has_feature(FeatureKey.ML_PREDICTIONS, settings)
    ml_loaded = bool(ml_allowed and ml and ml.loaded)

    raw_picks = await repo.get_overnight_picks()
    enriched: list[dict[str, Any]] = []
    total_capital = 0
    total_est_profit = 0

    for p in raw_picks:
        iid = int(p["item_id"])
        m = state.metrics.get(iid)
        buy_p = int(p["buy_price"])
        sell_p = int(p["sell_price"])
        qty = max(1, int(p["quantity"]))
        exempt = bool(m.is_tax_exempt) if m else False
        tax_u = calculate_ge_tax(sell_p, item_name=p["item_name"], exempt=exempt)
        net_u = sell_p - buy_p - tax_u
        est_prof = net_u * qty
        cap = buy_p * qty
        roi_pct = (net_u / buy_p * 100.0) if buy_p > 0 else 0.0
        total_capital += cap
        total_est_profit += est_prof
        best_h = p.get("best_sell_hour_local")
        ml_pred = ml.predictions.get(iid) if ml_loaded else None

        enriched.append(
            {
                "item_id": iid,
                "item_name": m.name if m else p["item_name"],
                "icon": m.icon if m else "",
                "tier": p["tier"],
                "buy_price": buy_p,
                "sell_price": sell_p,
                "quantity": qty,
                "live_low": m.low if m else None,
                "live_high": m.high if m else None,
                "tax_per_unit": tax_u,
                "net_margin_unit": net_u,
                "est_net_profit": est_prof,
                "net_roi_pct": round(roi_pct, 2),
                "capital_required": cap,
                "best_sell_hour_local": int(best_h) if best_h is not None else None,
                "sell_window_label": (
                    f"{int(best_h):02d}:00–{(int(best_h) + 2) % 24:02d}:00"
                    if best_h is not None
                    else None
                ),
                "added_at": int(p["added_at"]),
                "ml": ml_pred.to_dict() if ml_pred is not None else None,
            }
        )

    return {
        "picks": enriched,
        "summary": {
            "count": len(enriched),
            "total_capital": total_capital,
            "total_est_profit": total_est_profit,
            "avg_roi_pct": round((total_est_profit / total_capital * 100.0) if total_capital > 0 else 0.0, 2),
        },
    }


@router.post("/overnight/picks")
async def upsert_overnight_pick_endpoint(body: OvernightPickUpsertRequest, request: Request) -> dict[str, Any]:
    """Pin an item (with chosen Safe/Balanced/Bold tier) into Tonight's Overnight Picks."""
    state = request.app.state.market_state
    repo = request.app.state.repo
    settings = request.app.state.settings
    ml = getattr(request.app.state, "ml_predictor", None)

    m = state.metrics.get(body.item_id)
    if not m:
        raise HTTPException(status_code=404, detail="Item not found")

    buy_p = body.buy_price
    sell_p = body.sell_price
    qty = body.quantity
    best_h = body.best_sell_hour_local

    # If called via quick 1-click "+ Overnight" from Item Page without explicit prices, auto-fill from live Flight Plan!
    if buy_p is None or sell_p is None or qty is None or best_h is None:
        saved = await repo.get_all_settings()
        eff_cash = int(saved.get("cash_stack", settings.default_cash_stack))
        eff_members = bool(saved.get("members", settings.default_members))
        eff_bed = body.bed_hour if body.bed_hour is not None else int(saved.get("bed_hour", 23))
        eff_wake = body.wake_hour if body.wake_hour is not None else int(saved.get("wake_hour", 7))
        ml_allowed = has_feature(FeatureKey.ML_PREDICTIONS, settings)
        ml_pred = ml.predictions.get(body.item_id) if (ml_allowed and ml and ml.loaded) else None
        style_for_tier = "safe" if body.tier == "safe" else ("high_margin" if body.tier == "bold" else "balanced")
        built = build_item_overnight_plan(
            m=m,
            state=state,
            cash_stack=eff_cash,
            slots=8 if eff_members else 3,
            style=style_for_tier,
            bed_hour_local=eff_bed,
            wake_hour_local=eff_wake,
            tz_offset_min=body.tz_offset_min,
            ml_pred=ml_pred,
            relaxed=True,
        )
        if built is not None:
            tier_obj = built[1]["tiers"][body.tier]
            buy_p = buy_p if buy_p is not None else int(tier_obj["buy_price"])
            sell_p = sell_p if sell_p is not None else int(tier_obj["sell_price"])
            qty = qty if qty is not None else max(1, int(tier_obj["quantity"]))
            best_h = best_h if best_h is not None else int(built[1]["best_sell_hour_local"])

    if buy_p is None or sell_p is None:
        buy_p = int(m.suggested_buy or m.low or 1)
        sell_p = int(m.suggested_sell or m.high or (buy_p + 1))
    qty = max(1, int(qty or 1))

    await repo.upsert_overnight_pick(
        item_id=m.id,
        item_name=m.name,
        tier=body.tier,
        buy_price=buy_p,
        sell_price=sell_p,
        quantity=qty,
        best_sell_hour_local=best_h,
    )
    return await list_overnight_picks(request)


@router.delete("/overnight/picks/{item_id}")
async def remove_overnight_pick_endpoint(item_id: int, request: Request) -> dict[str, Any]:
    await request.app.state.repo.delete_overnight_pick(item_id)
    return await list_overnight_picks(request)


@router.delete("/overnight/picks")
async def clear_overnight_picks_endpoint(request: Request) -> dict[str, Any]:
    await request.app.state.repo.clear_overnight_picks()
    return await list_overnight_picks(request)


@router.get("/scanner")
async def market_scanner(
    request: Request,
    q: str = Query(default=""),
    preset: str = Query(
        default="top_flips",
        pattern="^(top_flips|all|fast_flip|overnight|dump_sniper|alch_floor|tax_exempt|mega_rares)$",
    ),
    members: Optional[bool] = Query(default=None),
    cash_stack: Optional[int] = Query(default=None, ge=10_000),
    min_price: Optional[int] = Query(default=None, ge=0),
    max_price: Optional[int] = Query(default=None, ge=0),
    min_vol_24h: int = Query(default=0, ge=0),
    min_roi: Optional[float] = Query(default=None),
    min_safety: int = Query(default=0, ge=0, le=100),
    tax_exempt_only: bool = Query(default=False),
    min_ml_prob: Optional[float] = Query(default=None, ge=0, le=100),
    ml_boost: bool = Query(default=True),
    hide_stale: bool = Query(default=True),
    sort_by: str = Query(default="overall_score"),
    sort_dir: str = Query(default="desc", pattern="^(asc|desc)$"),
    limit: int = Query(default=500, ge=1, le=5000),
) -> dict[str, Any]:
    state = request.app.state.market_state
    query_lower = q.strip().lower()

    ml = getattr(request.app.state, "ml_predictor", None)
    settings = getattr(request.app.state, "settings", None)
    ml_allowed = has_feature(FeatureKey.ML_PREDICTIONS, settings) if settings is not None else True
    ml_preds = ml.predictions if (ml_allowed and ml is not None and ml.loaded) else {}
    ml_validated = bool(ml_allowed and ml is not None and ml.validated)
    eff_ml_boost = bool(ml_boost and ml_validated)

    # Bank-aware affordable cap when user is on top_flips without a manual max_price
    eff_cash_cap = int(cash_stack * 0.85) if (cash_stack and preset == "top_flips" and max_price is None and not query_lower) else None

    filtered = []
    for m in state.metrics.values():
        if query_lower and query_lower not in m.name.lower() and query_lower != str(m.id):
            continue
        if members is False and m.members:
            continue
        if hide_stale and not query_lower:
            if m.high is None or m.low is None:
                continue
            if "STALE_QUOTE" in m.manipulation_flags and preset not in ("all", "mega_rares", "tax_exempt"):
                continue
        if min_price is not None and (m.low or 0) < min_price:
            continue
        if max_price is not None and (m.low or 0) > max_price:
            continue
        if eff_cash_cap is not None and (m.low or 0) > eff_cash_cap:
            continue
        if m.vol_24h < min_vol_24h:
            continue
        if min_roi is not None and m.net_roi_pct < min_roi:
            continue
        if m.safety_score < min_safety:
            continue
        if tax_exempt_only and not m.is_tax_exempt:
            continue

        pred = ml_preds.get(m.id)
        if min_ml_prob is not None:
            if pred is None or (pred.prob_12h_win * 100.0) < min_ml_prob:
                continue

        if preset == "top_flips" and not query_lower:
            if m.net_margin <= 0 or m.vol_1h < 5 or m.vol_24h < 60 or m.safety_score < 50:
                continue
            if "QUEUE_LOCKED" in m.manipulation_flags or "MANIP_TRAP" in m.manipulation_flags:
                continue
            hourly_gp = (m.mid_price or m.low or 0) * m.vol_1h
            if hourly_gp < 250_000 or m.max_profit_per_limit < 20_000:
                continue
            if max(m.fast_flip_score, m.overnight_score, m.alch_floor_score) < 22:
                continue
        elif preset == "fast_flip":
            if m.fast_flip_score < 20 or "QUEUE_LOCKED" in m.manipulation_flags:
                continue
        elif preset == "overnight":
            if m.overnight_score < 20 or "QUEUE_LOCKED" in m.manipulation_flags:
                continue
        elif preset == "dump_sniper" and m.dump_sniper_score < 20:
            continue
        elif preset == "alch_floor" and m.alch_floor_score < 15:
            continue
        elif preset == "tax_exempt" and not m.is_tax_exempt:
            continue
        elif preset == "mega_rares" and not m.is_mega_rare_capped:
            continue

        filtered.append(m)

    valid_sort_fields = {
        "overall_score",
        "fast_flip_score",
        "overnight_score",
        "dump_sniper_score",
        "alch_floor_score",
        "net_margin",
        "net_roi_pct",
        "max_profit_per_limit",
        "est_gp_per_hour_limit",
        "vol_1h",
        "vol_24h",
        "high",
        "low",
        "safety_score",
        "flip_sharpe",
        "zscore_7d",
        "ofi_1h",
        "ml_prob_12h",
        "ml_pred_12h_roi",
        "ml_prob_4h",
        "ml_prob_30m",
        "ml_pred_30m_roi",
        "name",
    }
    sort_field = sort_by if sort_by in valid_sort_fields else "overall_score"
    reverse = sort_dir == "desc"

    def _sort_key(item: Any) -> Any:
        if sort_field == "ml_prob_30m":
            p = ml_preds.get(item.id)
            if p is None:
                return -1e18
            return p.prob_30m_win if p.prob_30m_win is not None else p.prob_4h_win
        if sort_field == "ml_pred_30m_roi":
            p = ml_preds.get(item.id)
            if p is None:
                return -1e18
            return p.pred_30m_roi_pct if p.pred_30m_roi_pct is not None else p.pred_4h_roi_pct
        if sort_field == "ml_prob_12h":
            p = ml_preds.get(item.id)
            return p.prob_12h_win if p is not None else -1e18
        if sort_field == "ml_pred_12h_roi":
            p = ml_preds.get(item.id)
            return p.pred_12h_roi_pct if p is not None else -1e18
        if sort_field == "ml_prob_4h":
            p = ml_preds.get(item.id)
            return p.prob_4h_win if p is not None else -1e18
        val = getattr(item, sort_field, 0)
        if val is None:
            return "" if sort_field == "name" else -1e18
        if eff_ml_boost and sort_field in ("overall_score", "fast_flip_score", "overnight_score"):
            p = ml_preds.get(item.id)
            if p is not None:
                if sort_field == "overnight_score":
                    prob = p.prob_12h_win
                elif p.prob_30m_win is not None:
                    prob = 0.6 * p.prob_30m_win + 0.4 * p.prob_4h_win
                else:
                    prob = p.prob_4h_win
                val = float(val) * (0.78 + 0.44 * prob)
        return val

    filtered.sort(key=_sort_key, reverse=reverse)
    items_out = []
    for m in filtered[:limit]:
        d = m.to_dict()
        pred = ml_preds.get(m.id)
        d["ml"] = pred.to_dict() if pred is not None else None
        if cash_stack and m.low and m.low > 0 and m.net_margin > 0:
            max_qty = min(m.buy_limit if m.buy_limit > 0 else 5000, max(1, int((cash_stack * 0.35) // m.low)))
            d["bank_est_profit"] = int(max_qty * m.net_margin)
            d["bank_est_qty"] = int(max_qty)
        else:
            d["bank_est_profit"] = m.max_profit_per_limit
            d["bank_est_qty"] = m.buy_limit
        items_out.append(d)

    return {
        "total_matched": len(filtered),
        "recompute_ms": round(state.last_recompute_ms, 2),
        "ml_meta": {
            "loaded": bool(ml_preds),
            "validated": ml_validated,
            "boost_active": eff_ml_boost,
        },
        "items": items_out,
    }


@router.get("/drops")
async def get_market_drops(
    request: Request,
    q: str = Query(default=""),
    members: bool = Query(default=True),
    freshness: str = Query(default="active", pattern="^(fresh|active|all)$"),
    min_drop_pct: float = Query(default=2.5, ge=1.0, le=50.0),
    min_vol_24h: int = Query(default=50, ge=0),
    sort_by: str = Query(default="freshness_score"),
    sort_dir: str = Query(default="desc", pattern="^(asc|desc)$"),
    limit: int = Query(default=150, ge=1, le=500),
) -> dict[str, Any]:
    """Dedicated Drops / Dumps scanner with true dump age & staleness classification."""
    from app.engine.tax import calculate_ge_tax

    state = request.app.state.market_state
    ml = getattr(request.app.state, "ml_predictor", None)
    settings = getattr(request.app.state, "settings", None)
    ml_allowed = has_feature(FeatureKey.ML_PREDICTIONS, settings) if settings is not None else True
    ml_preds = ml.predictions if (ml_allowed and ml is not None and ml.loaded) else {}
    query_lower = q.strip().lower()

    fresh_rank_bonus = {"FRESH": 32.0, "ACTIVE": 18.0, "AGING": 4.0, "STALE": -22.0, "NONE": -30.0}
    drops: list[dict[str, Any]] = []
    counts = {"fresh": 0, "active": 0, "aging": 0, "stale": 0}

    for m in state.metrics.values():
        if not members and m.members:
            continue
        if query_lower and query_lower not in m.name.lower() and query_lower != str(m.id):
            continue
        if not m.low or m.low <= 0 or not m.dump_baseline_vwap:
            continue
        drop_mag = abs(m.dump_drop_pct) if m.dump_drop_pct < 0 else 0.0
        if drop_mag < min_drop_pct:
            continue
        if not query_lower:
            # Filter out 1-gp fat-finger fills and illiquid junk (e.g. Brass key / Greenman's ale)
            if m.low < 50 or drop_mag > 60.0:
                continue
            if m.vol_24h < max(100, min_vol_24h) or m.vol_1h < 5 or m.safety_score < 45:
                continue
            hourly_gp_vol = m.dump_baseline_vwap * m.vol_1h
            if hourly_gp_vol < 300_000:
                continue
            if "QUEUE_LOCKED" in m.manipulation_flags or "MANIP_TRAP" in m.manipulation_flags:
                continue
        else:
            if m.vol_24h < min_vol_24h:
                continue

        fr = m.dump_freshness or "STALE"
        if fr == "FRESH":
            counts["fresh"] += 1
        elif fr == "ACTIVE":
            counts["active"] += 1
        elif fr == "AGING":
            counts["aging"] += 1
        else:
            counts["stale"] += 1

        if freshness == "fresh" and fr != "FRESH":
            continue
        if freshness == "active" and fr not in ("FRESH", "ACTIVE"):
            continue

        target = m.dump_conservative_target or m.suggested_sell or m.high or m.low
        tax_rebound = calculate_ge_tax(target, item_name=m.name, exempt=m.is_tax_exempt)
        rebound_net = target - m.low - tax_rebound
        rebound_roi = (rebound_net / m.low * 100.0) if m.low > 0 else 0.0

        # Flow status: is it bouncing, stabilizing, or still a falling knife?
        if m.ofi_5m >= 0.18 or (m.ofi_5m >= 0.05 and m.ofi_1h >= 0.1):
            flow_status = "BOUNCING"
        elif m.ofi_5m <= -0.25 or (m.ofi_1h <= -0.35 and m.ofi_5m <= -0.08):
            flow_status = "BLEEDING"
        else:
            flow_status = "STABILIZING"

        pred = ml_preds.get(m.id)
        freshness_score = (
            m.dump_sniper_score * 0.65
            + drop_mag * 2.4
            + max(-10.0, min(25.0, rebound_roi * 2.5))
            + fresh_rank_bonus.get(fr, 0.0)
            + (8.0 if flow_status == "BOUNCING" else (-8.0 if flow_status == "BLEEDING" else 0.0))
        )

        drops.append(
            {
                "id": m.id,
                "name": m.name,
                "icon": m.icon,
                "buy_limit": m.buy_limit,
                "is_tax_exempt": m.is_tax_exempt,
                "is_mega_rare_capped": m.is_mega_rare_capped,
                "low": m.low,
                "high": m.high,
                "low_age_sec": m.low_age_sec,
                "high_age_sec": m.high_age_sec,
                "dump_timeframe": m.dump_timeframe,
                "dump_baseline_vwap": m.dump_baseline_vwap,
                "dump_drop_pct": round(m.dump_drop_pct, 2),
                "dump_age_sec": m.dump_age_sec,
                "dump_freshness": fr,
                "dump_bounce_outlook": m.dump_bounce_outlook,
                "dump_bounce_reason": m.dump_bounce_reason,
                "target_price": target,
                "full_target_price": m.dump_full_target,
                "rebound_net_unit": int(rebound_net),
                "rebound_roi_pct": round(rebound_roi, 2),
                "vol_5m": m.vol_5m,
                "vol_1h": m.vol_1h,
                "vol_1h_high": m.vol_1h_high,
                "vol_1h_low": m.vol_1h_low,
                "vol_24h": m.vol_24h,
                "volume_spike_ratio": round(m.volume_spike_ratio, 2),
                "ofi_5m": round(m.ofi_5m, 3),
                "ofi_1h": round(m.ofi_1h, 3),
                "flow_status": flow_status,
                "safety_score": m.safety_score,
                "freshness_score": round(freshness_score, 2),
                "ml": pred.to_dict() if pred is not None else None,
            }
        )

    reverse = sort_dir == "desc"

    def _drop_key(d: dict[str, Any]) -> Any:
        if sort_by == "dump_age_sec":
            return d["dump_age_sec"] if d["dump_age_sec"] is not None else 10**9
        if sort_by == "dump_drop_pct":
            return abs(d["dump_drop_pct"])
        if sort_by == "rebound_roi_pct":
            return d["rebound_roi_pct"]
        if sort_by == "ofi_1h":
            return d["ofi_1h"]
        if sort_by == "vol_1h":
            return d["vol_1h"]
        if sort_by == "ml_prob_12h":
            return (d["ml"] or {}).get("prob_12h_pct", -1.0)
        return d["freshness_score"]

    drops.sort(key=_drop_key, reverse=reverse)
    return {
        "timestamp": state.last_latest_update or int(time.time()),
        "total_matched": len(drops),
        "counts": counts,
        "drops": drops[:limit],
    }


@router.get("/pulse")
async def get_market_pulse(
    request: Request,
    members: bool = Query(default=True),
    limit: int = Query(default=6, ge=3, le=12),
) -> dict[str, Any]:
    """Live market-wide anomaly feed: Volume Spikes, Fresh Dumps (<15m), and Buying Pressure Surges."""
    state = request.app.state.market_state
    ml = getattr(request.app.state, "ml_predictor", None)
    settings = getattr(request.app.state, "settings", None)
    ml_allowed = has_feature(FeatureKey.ML_PREDICTIONS, settings) if settings is not None else True
    ml_preds = ml.predictions if (ml_allowed and ml is not None and ml.loaded) else {}

    vol_spikes: list[tuple[float, Any]] = []
    fresh_dumps: list[tuple[float, Any]] = []
    buying_surges: list[tuple[float, Any]] = []

    for m in state.metrics.values():
        if not members and m.members:
            continue
        if not m.high or not m.low or m.high <= 0 or m.low <= 0:
            continue
        if "STALE_QUOTE" in m.manipulation_flags or "QUEUE_LOCKED" in m.manipulation_flags:
            continue
        if m.safety_score < 35 or m.vol_24h < 40 or m.vol_1h < 5:
            continue
        mid = m.mid_price or ((m.high + m.low) // 2)
        hourly_gp_vol = mid * m.vol_1h
        if hourly_gp_vol < 150_000:
            continue

        # 1. Unusual Volume Spikes (>= 2.2x normal 24h pace)
        if m.volume_spike_ratio >= 2.2 and m.vol_1h >= 15:
            vol_spikes.append((m.volume_spike_ratio * (1.0 + min(2.0, hourly_gp_vol / 10_000_000)), m))

        # 2. Fresh Dumps (active quote < 15m old, meaningful negative drop/zscore)
        quote_age = min(
            m.low_age_sec if m.low_age_sec is not None else 9999,
            m.high_age_sec if m.high_age_sec is not None else 9999,
        )
        if quote_age <= 900 and (m.dump_drop_pct >= 3.0 or m.zscore_24h <= -1.8) and m.safety_score >= 45:
            dump_rank = m.dump_drop_pct * 2.0 + abs(min(0.0, m.zscore_24h)) * 4.0 + (m.dump_sniper_score * 0.15)
            fresh_dumps.append((dump_rank, m))

        # 3. Strong Buying Pressure Surges (aggressive ask-lifting with positive spread)
        if m.ofi_1h >= 0.35 and m.ofi_5m >= 0.15 and m.vol_1h >= 20 and m.net_margin > 0:
            buy_rank = (m.ofi_1h * 0.65 + m.ofi_5m * 0.35) * 100.0 + min(25.0, m.net_roi_pct * 3.0)
            buying_surges.append((buy_rank, m))

    vol_spikes.sort(key=lambda x: x[0], reverse=True)
    fresh_dumps.sort(key=lambda x: x[0], reverse=True)
    buying_surges.sort(key=lambda x: x[0], reverse=True)

    def _pack(m: Any) -> dict[str, Any]:
        pred = ml_preds.get(m.id)
        return {
            "id": m.id,
            "name": m.name,
            "icon": m.icon,
            "low": m.low,
            "high": m.high,
            "net_margin": m.net_margin,
            "net_roi_pct": round(m.net_roi_pct, 2),
            "vol_1h": m.vol_1h,
            "vol_24h": m.vol_24h,
            "volume_spike_ratio": round(m.volume_spike_ratio, 2),
            "ofi_5m": round(m.ofi_5m, 2),
            "ofi_1h": round(m.ofi_1h, 2),
            "price_change_1h_pct": round(m.price_change_1h_pct, 2),
            "dump_drop_pct": round(m.dump_drop_pct, 2),
            "zscore_24h": round(m.zscore_24h, 2),
            "low_age_sec": m.low_age_sec,
            "high_age_sec": m.high_age_sec,
            "safety_score": m.safety_score,
            "ml": pred.to_dict() if pred is not None else None,
        }

    return {
        "timestamp": state.last_latest_update or int(time.time()),
        "volume_spikes": [_pack(m) for _, m in vol_spikes[:limit]],
        "fresh_dumps": [_pack(m) for _, m in fresh_dumps[:limit]],
        "buying_pressure": [_pack(m) for _, m in buying_surges[:limit]],
    }


@router.get("/items/{item_id}")
async def get_item_detail(item_id: int, request: Request) -> dict[str, Any]:
    state = request.app.state.market_state
    ml = getattr(request.app.state, "ml_predictor", None)
    m = state.metrics.get(item_id)
    if not m:
        raise HTTPException(status_code=404, detail="Item not found")
    meta = state.items.get(item_id, {})
    ml_allowed = has_feature(FeatureKey.ML_PREDICTIONS, request.app.state.settings)
    pred = ml.predictions.get(item_id) if (ml_allowed and ml and ml.loaded) else None
    return {
        **m.to_dict(),
        "examine": meta.get("examine", ""),
        "value": meta.get("value"),
        "nature_rune_price": state.nature_rune_price,
        "ml": pred.to_dict() if pred is not None else None,
    }


def _merge_candles(
    local_pts: list[dict[str, Any]],
    wiki_pts: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge local SQLite candles with Wiki /timeseries without truncating history."""
    by_ts: dict[int, dict[str, Any]] = {}
    for p in local_pts:
        ts = int(p.get("timestamp", 0))
        if ts <= 0:
            continue
        if p.get("avgHighPrice") is None and p.get("avgLowPrice") is None:
            continue
        by_ts[ts] = p
    for p in wiki_pts:
        ts = int(p.get("timestamp", 0))
        if ts <= 0:
            continue
        if p.get("avgHighPrice") is None and p.get("avgLowPrice") is None:
            continue
        by_ts[ts] = {
            "timestamp": ts,
            "avgHighPrice": int(p["avgHighPrice"]) if p.get("avgHighPrice") is not None else None,
            "avgLowPrice": int(p["avgLowPrice"]) if p.get("avgLowPrice") is not None else None,
            "highPriceVolume": int(p.get("highPriceVolume") or 0),
            "lowPriceVolume": int(p.get("lowPriceVolume") or 0),
        }
    return [by_ts[ts] for ts in sorted(by_ts.keys())]


@router.get("/items/{item_id}/chart")
async def get_item_chart(
    item_id: int,
    request: Request,
    timestep: str = Query(default="5m", pattern="^(5m|1h|6h|24h)$"),
    window: Optional[str] = Query(default=None, pattern="^(live|6h|24h|7d|30d|90d|1y)$"),
) -> dict[str, Any]:
    """Fetch continuous full-resolution chart candles (live/24h/7d/30d/90d/1y) via SQLite + Wiki /timeseries.

    Returns the full continuous history available at the window's resolution (never hard-truncated to
    the initial viewport) so users can pan left smoothly without hitting an artificial cutoff.
    """
    state = request.app.state.market_state
    wiki = request.app.state.wiki_client
    db = request.app.state.db
    settings = request.app.state.settings

    if item_id not in state.items:
        raise HTTPException(status_code=404, detail="Item not found")

    now = int(time.time())
    window_cfg: dict[str, tuple[str, int]] = {
        "live": ("5m", 6 * 3600),
        "6h": ("5m", 6 * 3600),
        "24h": ("5m", 24 * 3600),
        "7d": ("1h", 7 * 86400),
        "30d": ("1h", 30 * 86400),
        "90d": ("6h", 90 * 86400),
        "1y": ("24h", 365 * 86400),
    }

    eff_step = window_cfg[window][0] if window else timestep
    window_sec = window_cfg[window][1] if window else None

    async def _fetch_wiki_step(step: str) -> tuple[list[dict[str, Any]], str]:
        cache_key = (item_id, step)
        cached = state.timeseries_cache.get(cache_key)
        now_f = time.time()
        ttl = 90 if step == "5m" else settings.timeseries_cache_ttl_seconds
        if cached and (now_f - cached[0]) < ttl:
            return cached[1], "cache"
        pts = await wiki.fetch_timeseries(item_id=item_id, timestep=step)
        state.timeseries_cache[cache_key] = (now_f, pts)
        return pts, "wiki_timeseries"

    async def _load_sqlite(table: str, max_days: int) -> list[dict[str, Any]]:
        since_ts = now - max_days * 86400
        async with db.conn.execute(
            f"""
            SELECT ts, avg_high, avg_low, high_vol, low_vol
            FROM {table}
            WHERE item_id = ? AND ts >= ?
            ORDER BY ts ASC
            """,
            (item_id, since_ts),
        ) as cur:
            rows = await cur.fetchall()
        return [
            {
                "timestamp": int(r["ts"]),
                "avgHighPrice": int(r["avg_high"]) if r["avg_high"] is not None else None,
                "avgLowPrice": int(r["avg_low"]) if r["avg_low"] is not None else None,
                "highPriceVolume": int(r["high_vol"] or 0),
                "lowPriceVolume": int(r["low_vol"] or 0),
            }
            for r in rows
        ]

    local_pts: list[dict[str, Any]] = []
    if eff_step == "5m":
        local_pts = await _load_sqlite("candles_5m", max(14, settings.retention_5m_days))
    elif eff_step == "1h":
        local_pts = await _load_sqlite("candles_1h", max(90, settings.retention_1h_days))
    elif eff_step == "24h":
        local_pts = await _load_sqlite("candles_24h", 366)

    wiki_pts, wiki_src = await _fetch_wiki_step(eff_step)
    points = _merge_candles(local_pts, wiki_pts)

    # Fallback for fresh installs without 30d local 1h history yet: ensure 30d has >= 30d span via 6h
    if window == "30d" and points:
        span_sec = points[-1]["timestamp"] - points[0]["timestamp"]
        if span_sec < 20 * 86400:
            wiki_6h, wiki_src = await _fetch_wiki_step("6h")
            if wiki_6h:
                points = _merge_candles([], wiki_6h)
                eff_step = "6h"

    source = f"sqlite+{wiki_src}" if local_pts else wiki_src

    return {
        "item_id": item_id,
        "timestep": eff_step,
        "window": window,
        "window_seconds": window_sec,
        "source": source,
        "points": points,
    }
