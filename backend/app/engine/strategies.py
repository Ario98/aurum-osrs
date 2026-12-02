"""Action-First Trade Call generator & cash-stack slot allocator."""

from __future__ import annotations

import time
from typing import Any, Optional

from app.engine.state import ItemMetrics, MarketState
from app.engine.tax import calculate_ge_tax


def _format_fill_time(minutes: float) -> str:
    if minutes < 60:
        return f"~{max(1, round(minutes))}m"
    hours = minutes / 60.0
    if hours < 24:
        return f"~{hours:.1f}h"
    return "24h+"


def generate_trade_calls(
    state: MarketState,
    cash_stack: int = 25_000_000,
    free_slots: int = 8,
    mode: str = "auto_mix",
    members: bool = True,
    exclude_item_ids: Optional[set[int]] = None,
    buy_limit_used: Optional[dict[int, int]] = None,
    min_safety: int = 45,
    count: int = 8,
    ml_predictions: Optional[dict[int, Any]] = None,
    ml_boost_active: bool = False,
) -> list[dict[str, Any]]:
    """Build exact, actionable Trade Calls sized to the player's bankroll & free GE slots."""
    exclude = exclude_item_ids or set()
    limit_used = buy_limit_used or {}
    max_ge_slots = 8 if members else 3
    slots_to_plan = max(1, min(free_slots, max_ge_slots))
    max_results = max(count, slots_to_plan)

    # Diversification budget per slot (F2P only has 3 slots, so allow slightly larger share per slot)
    if slots_to_plan == 1:
        per_slot_cap = cash_stack
    elif slots_to_plan == 2:
        per_slot_cap = int(cash_stack * 0.55)
    else:
        per_slot_cap = int(cash_stack / max(slots_to_plan * 0.72, 1.0))
        per_slot_cap = min(per_slot_cap, int(cash_stack * (0.45 if not members else 0.38)))

    candidates: list[tuple[float, str, ItemMetrics, int, int, int, int, float, int, str]] = []

    for m in state.metrics.values():
        if m.id in exclude:
            continue
        if not members and m.members:
            continue
        if not m.suggested_buy or not m.suggested_sell:
            continue
        if m.suggested_buy > per_slot_cap:
            continue

        # Respect remaining 4h buy limit
        eff_limit = m.buy_limit if m.buy_limit > 0 else 10_000
        remaining_limit = max(0, eff_limit - limit_used.get(m.id, 0))
        if remaining_limit <= 0:
            continue

        # Determine strategy fit & actionable pricing
        strategy_tag = mode
        score = 0.0
        buy_price = m.suggested_buy
        sell_price = m.suggested_sell
        reason_parts: list[str] = []

        if mode == "fast_flip":
            # Fast Flips require front-of-queue spreads (>=4 gp), fresh live quotes (<=10m),
            # active two-sided 5m tape, and non-dumping order flow so orders actually fill fast.
            if m.safety_score < min_safety or m.fast_flip_score < 20:
                continue
            if m.raw_margin < 4 or "QUEUE_LOCKED" in m.manipulation_flags:
                continue
            if max(m.high_age_sec or 999999, m.low_age_sec or 999999) > 600:
                continue
            if m.vol_1h_low < 6 or m.vol_1h_high < 6:
                continue
            if m.vol_5m_high < 1 or m.vol_5m_low < 1:
                continue
            if m.ofi_5m < -0.5:
                continue
            score = m.fast_flip_score
            reason_parts.append("Front-of-queue fast flip")
        elif mode == "overnight":
            if m.safety_score < max(35, min_safety - 10) or m.overnight_score < 20 or m.raw_margin < 4:
                continue
            score = m.overnight_score
            reason_parts.append("High margin per 4h limit")
        elif mode == "dump_sniper":
            if m.dump_sniper_score < 25 or not m.dump_conservative_target or not m.low or m.vol_1h < 2:
                continue
            strategy_tag = "dump_sniper"
            buy_price = m.low
            sell_price = m.dump_conservative_target
            score = m.dump_sniper_score
            ref_z = m.zscore_24h if m.dump_timeframe == "24h" else m.zscore_7d
            reason_parts.append(
                f"{ref_z:.1f}σ vs {m.dump_timeframe} hourly avg · Bounce: {m.dump_bounce_outlook}"
            )
        elif mode == "alch_floor":
            if m.alch_floor_score < 20 or m.raw_margin < 4:
                continue
            score = m.alch_floor_score
            reason_parts.append(f"Protected near High Alch floor ({m.alch_floor_pct:+.1f}%)")
        else:
            # auto_mix: pick strongest valid edge for this item (skip FIFO queue-locked 1-3 gp spreads)
            if (
                m.dump_sniper_score >= 65
                and m.dump_conservative_target
                and m.low
                and m.vol_1h >= 5
                and m.dump_bounce_outlook != "LOW"
            ):
                strategy_tag = "dump_sniper"
                buy_price = m.low
                sell_price = m.dump_conservative_target
                score = m.dump_sniper_score * 1.02
                ref_z = m.zscore_24h if m.dump_timeframe == "24h" else m.zscore_7d
                reason_parts.append(
                    f"{ref_z:.1f}σ vs {m.dump_timeframe} hourly avg · Bounce: {m.dump_bounce_outlook}"
                )
            elif (
                m.raw_margin >= 4
                and m.fast_flip_score >= m.overnight_score
                and m.fast_flip_score >= 25
                and m.safety_score >= min_safety
            ):
                strategy_tag = "fast_flip"
                score = m.fast_flip_score
                reason_parts.append("Fast high-volume flip")
            elif m.raw_margin >= 4 and m.alch_floor_score >= 45 and m.safety_score >= min_safety:
                strategy_tag = "alch_floor"
                score = m.alch_floor_score
                reason_parts.append("Safe High-Alch floor")
            elif m.raw_margin >= 4 and m.overnight_score >= 30 and m.safety_score >= max(40, min_safety - 5):
                strategy_tag = "overnight"
                score = m.overnight_score
                reason_parts.append("Big-margin swing")
            else:
                continue

        # Budget-aware sizing
        affordable_qty = per_slot_cap // buy_price
        # Size fast flips so the buy+sell round-trip finishes in ~<=30m (capture=25%) instead of hours
        if strategy_tag == "fast_flip" and m.vol_1h_low > 0 and m.vol_1h_high > 0:
            harmonic_side = (m.vol_1h_low * m.vol_1h_high) / (m.vol_1h_low + m.vol_1h_high)
            target_hours = 0.50 if mode == "fast_flip" else 1.0
            flow_cap = max(1, int((target_hours * 0.25) * harmonic_side))
            qty = min(remaining_limit, affordable_qty, flow_cap)
        elif strategy_tag == "fast_flip" and m.vol_1h > 0:
            flow_cap = max(1, int(min(m.vol_1h_low, m.vol_1h_high) * 0.15))
            qty = min(remaining_limit, affordable_qty, flow_cap)
        else:
            qty = min(remaining_limit, affordable_qty)

        if qty <= 0:
            continue

        tax_unit = calculate_ge_tax(sell_price, item_name=m.name, exempt=m.is_tax_exempt)
        net_unit = sell_price - buy_price - tax_unit
        if net_unit <= 0:
            continue

        est_net_profit = net_unit * qty
        capital_needed = buy_price * qty

        # Minimum worthwhile profit scaled to bank size (gentler floor in Fast Flips / F2P so snappy high-turn items show up)
        if mode == "fast_flip":
            min_profit = max(800, int(cash_stack * 0.0002))
        else:
            min_profit = max(1_500, int(cash_stack * 0.0004))
        if est_net_profit < min_profit:
            continue

        # Personalized fill time for THIS exact quantity
        capture = 0.25
        if m.vol_1h_low > 0 and m.vol_1h_high > 0:
            buy_hrs = qty / (m.vol_1h_low * capture)
            sell_hrs = qty / (m.vol_1h_high * capture)
            cycle_hrs = max(buy_hrs + sell_hrs, 0.05)
        else:
            cycle_hrs = 6.0 if strategy_tag != "fast_flip" else 2.0

        est_fill_min = min(cycle_hrs * 60.0, 720.0)
        # Hard cap Fast Flips to genuinely quick round-trips (<=45m)
        if mode == "fast_flip" and est_fill_min > 45.0:
            continue

        est_gp_hr = int(est_net_profit / max(cycle_hrs, 0.08))

        # Personalize ranking by real GP/hr for the player's actual cash stack!
        roi_pct = (net_unit / buy_price) * 100.0
        personalized_rank = score * 0.55 + min(45.0, (est_gp_hr / max(cash_stack * 0.02, 50_000)) * 20.0)
        if mode == "fast_flip":
            # Extra speed lift so sub-20m flips rise cleanly above slower 40m ones
            personalized_rank += max(0.0, (45.0 - est_fill_min) / 45.0) * 14.0
        ml_pred = ml_predictions.get(m.id) if ml_predictions else None
        if ml_boost_active and ml_pred is not None:
            # Guardrailed ML lift (±14 pts max) when walk-forward validation passed
            prob_ref = ml_pred.prob_12h_win if strategy_tag == "overnight" else ml_pred.prob_4h_win
            personalized_rank += max(-14.0, min(14.0, (prob_ref - 0.5) * 28.0))
        if m.is_tax_exempt:
            reason_parts.append("0% GE tax")
        elif m.is_mega_rare_capped:
            reason_parts.append("5M tax cap edge")
        if abs(m.ofi_1h) <= 0.25:
            reason_parts.append("Balanced flow")
        elif m.ofi_1h > 0.35:
            reason_parts.append("Strong buy pressure")
        if m.seasonality_bias_pct <= -1.2:
            reason_parts.append("Historically cheap hour")

        reason_parts.append(f"{roi_pct:.1f}% net ROI · fills {_format_fill_time(est_fill_min)}")

        candidates.append(
            (
                personalized_rank,
                strategy_tag,
                m,
                qty,
                buy_price,
                sell_price,
                est_net_profit,
                est_fill_min,
                est_gp_hr,
                " · ".join(reason_parts),
            )
        )

    candidates.sort(key=lambda x: x[0], reverse=True)

    # Allocate greedily within remaining cash_stack while keeping top alternatives visible
    results: list[dict[str, Any]] = []
    remaining_cash = cash_stack

    for rank, tag, m, qty, buy_p, sell_p, profit, fill_min, gp_hr, reason in candidates:
        if len(results) >= max_results:
            break

        # If we're filling the first `slots_to_plan` slots, size down if remaining_cash is tighter
        if len(results) < slots_to_plan and buy_p * qty > remaining_cash:
            adjusted_qty = remaining_cash // buy_p
            if adjusted_qty <= 0:
                continue
            qty = adjusted_qty
            tax_u = calculate_ge_tax(sell_p, item_name=m.name, exempt=m.is_tax_exempt)
            profit = (sell_p - buy_p - tax_u) * qty
            if profit <= 0:
                continue

        capital_required = buy_p * qty
        if len(results) < slots_to_plan:
            remaining_cash = max(0, remaining_cash - capital_required)

        tax_unit = calculate_ge_tax(sell_p, item_name=m.name, exempt=m.is_tax_exempt)
        roi_pct = ((sell_p - buy_p - tax_unit) / buy_p) * 100.0

        results.append(
            {
                "item_id": m.id,
                "item_name": m.name,
                "icon": m.icon,
                "members": m.members,
                "strategy": tag,
                "action": "BUY_AND_FLIP",
                "buy_price": buy_p,
                "sell_price": sell_p,
                "quantity": qty,
                "buy_limit": m.buy_limit,
                "capital_required": capital_required,
                "tax_per_unit": tax_unit,
                "total_tax": tax_unit * qty,
                "net_margin_unit": sell_p - buy_p - tax_unit,
                "est_net_profit": profit,
                "net_roi_pct": round(roi_pct, 2),
                "est_fill_minutes": round(fill_min, 1),
                "est_fill_label": _format_fill_time(fill_min),
                "est_gp_per_hour": gp_hr,
                "safety_score": m.safety_score,
                "confidence_score": round(min(99.0, rank), 1),
                "is_tax_exempt": m.is_tax_exempt,
                "is_mega_rare_capped": m.is_mega_rare_capped,
                "ofi_1h": round(m.ofi_1h, 2),
                "zscore_24h": round(m.zscore_24h, 2),
                "zscore_7d": round(m.zscore_7d, 2),
                "vol_5m": m.vol_5m,
                "vol_1h": m.vol_1h,
                "vol_1h_high": m.vol_1h_high,
                "vol_1h_low": m.vol_1h_low,
                "vol_24h": m.vol_24h,
                "vol_24h_high": m.vol_24h_high,
                "vol_24h_low": m.vol_24h_low,
                "high_age_sec": m.high_age_sec,
                "low_age_sec": m.low_age_sec,
                "reason": reason,
                "manipulation_flags": m.manipulation_flags,
                "dump_details": {
                    "timeframe": m.dump_timeframe,
                    "baseline_vwap": m.dump_baseline_vwap,
                    "drop_pct": round(m.dump_drop_pct, 2),
                    "bounce_outlook": m.dump_bounce_outlook,
                    "bounce_reason": m.dump_bounce_reason,
                    "conservative_target": m.dump_conservative_target,
                    "full_target": m.dump_full_target,
                    "target_basis": "99% of lower hourly VWAP (24h/7d)" if tag == "dump_sniper" else "Live high - 1 gp",
                },
                "ml": (ml_predictions[m.id].to_dict() if (ml_predictions and m.id in ml_predictions) else None),
            }
        )

    return results


def _fmt_hour(h: int) -> str:
    return f"{h % 24:02d}:00"


def compute_sleep_schedule_context(
    bed_hour_local: int = 23,
    wake_hour_local: int = 7,
    tz_offset_min: int = 0,
    now_ts: Optional[int] = None,
) -> dict[str, Any]:
    """Build live timezone-aware sleep-cycle status & phase banner metadata."""
    bed_h = int(bed_hour_local) % 24
    wake_h = int(wake_hour_local) % 24
    sleep_hours = (wake_h - bed_h) % 24
    if sleep_hours < 4 or sleep_hours > 14:
        sleep_hours = 8
        wake_h = (bed_h + 8) % 24

    ts = int(now_ts if now_ts is not None else time.time())
    local_total_min = ((ts // 60) + int(tz_offset_min)) % 1440
    local_hour = local_total_min // 60
    local_minute = local_total_min % 60

    bed_min = bed_h * 60
    wake_min = wake_h * 60
    mins_to_bed = (bed_min - local_total_min) % 1440
    mins_since_bed = (local_total_min - bed_min) % 1440
    mins_since_wake = (local_total_min - wake_min) % 1440

    if mins_to_bed <= 120 or mins_since_bed <= 60:
        phase = "buy_window"
        if mins_to_bed <= 120 and mins_to_bed > 10:
            hrs = mins_to_bed // 60
            mns = mins_to_bed % 60
            span = f"{hrs}h {mns:02d}m" if hrs > 0 else f"{mns}m"
            phase_label = f"Buy Window Open · Bed in {span}"
            phase_sublabel = f"Place GE buy bids now for { _fmt_hour(bed_h) } → { _fmt_hour(wake_h) } sleep"
        else:
            phase_label = "Buy Window Open · Bedtime Now"
            phase_sublabel = f"Lock in tonight's bids before sleep (wake { _fmt_hour(wake_h) })"
    elif mins_since_bed < sleep_hours * 60:
        phase = "sleeping"
        mins_to_wake = (wake_min - local_total_min) % 1440
        hrs = mins_to_wake // 60
        mns = mins_to_wake % 60
        phase_label = f"Overnight Hold · Wake in {hrs}h {mns:02d}m"
        phase_sublabel = f"Bids filling during { _fmt_hour(bed_h) }–{ _fmt_hour(wake_h) } window"
    elif mins_since_wake <= 240:
        phase = "morning_sell"
        phase_label = "Morning Sell Window"
        phase_sublabel = f"Check overnight fills & exit into { _fmt_hour(wake_h) }–{ _fmt_hour((wake_h + 4) % 24) } demand"
    else:
        phase = "day_preview"
        hrs = mins_to_bed // 60
        mns = mins_to_bed % 60
        phase_label = f"Tonight Preview · Bed in {hrs}h {mns:02d}m"
        phase_sublabel = f"Live pricing + 30d Sleep→Day curve ({ _fmt_hour(bed_h) } → { _fmt_hour(wake_h) })"

    return {
        "bed_hour": bed_h,
        "wake_hour": wake_h,
        "sleep_hours": sleep_hours,
        "tz_offset_min": int(tz_offset_min),
        "local_hour": local_hour,
        "local_minute": local_minute,
        "local_time_label": f"{local_hour:02d}:{local_minute:02d}",
        "mins_to_bed": mins_to_bed,
        "phase": phase,
        "phase_label": phase_label,
        "phase_sublabel": phase_sublabel,
    }


def build_item_overnight_plan(
    m: ItemMetrics,
    state: MarketState,
    cash_stack: int = 25_000_000,
    slots: int = 8,
    style: str = "balanced",
    bed_hour_local: int = 23,
    wake_hour_local: int = 7,
    tz_offset_min: int = 0,
    ml_pred: Optional[Any] = None,
    ml_boost_active: bool = False,
    buy_limit_used: Optional[dict[int, int]] = None,
    relaxed: bool = False,
) -> Optional[tuple[float, dict[str, Any]]]:
    """Compute a complete timezone-aware Sleep-to-Day Flight Plan + 3-tier pricing ladder for one item."""
    if not m.high or not m.low or m.high <= 0 or m.low <= 0:
        return None
    if not relaxed and (m.low < 25 or (m.high - m.low) < 3):
        return None

    limit_used = buy_limit_used or {}
    slots_to_plan = max(1, min(slots, 8))
    if slots_to_plan == 1:
        per_slot_cap = cash_stack
    elif slots_to_plan == 2:
        per_slot_cap = int(cash_stack * 0.55)
    else:
        per_slot_cap = min(int(cash_stack / max(slots_to_plan * 0.78, 1.0)), int(cash_stack * 0.35))

    ref_p25 = m.p25_48h or m.p25_7d or m.low
    ref_p75 = m.p75_48h or m.p75_7d or m.high
    if not relaxed and (not (m.p25_48h or m.p25_7d) or not (m.p75_48h or m.p75_7d) or not m.min_7d or not m.max_7d):
        return None

    if not relaxed:
        if "INVERTED_SPREAD" in m.manipulation_flags or "OUTLIER_SPREAD" in m.manipulation_flags:
            return None
        if "THIN_MANIPULATION_RISK" in m.manipulation_flags or "FALLING_KNIFE" in m.manipulation_flags:
            return None
        if m.trend_7d_pct < -4.5:
            return None
        max_age = max(m.high_age_sec or 999999, m.low_age_sec or 999999)
        if max_age > 3600:
            return None
        min_vol_24h = 200 if style == "safe" else (30 if style == "high_margin" else 60)
        if m.vol_24h < min_vol_24h or m.vol_24h_high < 10 or m.vol_24h_low < 10:
            return None
        if style == "safe" and (m.safety_score < 68 or m.volatility_24h_pct > 5.5):
            return None
        if style == "balanced" and m.safety_score < 50:
            return None
        if style == "high_margin" and m.safety_score < 38:
            return None

    bed_h = int(bed_hour_local) % 24
    wake_h = int(wake_hour_local) % 24
    sleep_hours = (wake_h - bed_h) % 24
    if sleep_hours < 4 or sleep_hours > 14:
        sleep_hours = 8
        wake_h = (bed_h + 8) % 24

    # 1. Shift 30-day UTC diurnal profile into the user's exact local timezone
    offset_hours = int(round(tz_offset_min / 60.0))
    utc_profile = state.get_item_diurnal_profile(m.id)
    has_diurnal_data = len(utc_profile) >= 12
    live_mid = float(m.mid_price or (m.low + m.high) / 2.0)

    def _lookup_local_hour(local_h: int) -> tuple[float, float, float, float]:
        uh = (local_h - offset_hours) % 24
        if uh in utc_profile:
            return utc_profile[uh]
        # Smooth nearest-neighbor fallback for sparse hours
        for delta in (1, -1, 2, -2, 3, -3):
            cand = (uh + delta) % 24
            if cand in utc_profile:
                return utc_profile[cand]
        return (0.0, 0.0, 0.0, 1.0)

    def _classify_zone(local_h: int) -> str:
        since_bed = (local_h - bed_h) % 24
        if since_bed < sleep_hours:
            return "sleep"
        since_wake = (local_h - wake_h) % 24
        if since_wake <= 4:
            return "morning"
        if since_wake <= 10:
            return "day"
        return "pre_bed"

    # Build 24-point ordered curve starting 2h before bedtime so Sleep -> Morning -> Day reads left-to-right
    start_hour = (bed_h - 2) % 24
    hourly_curve: list[dict[str, Any]] = []
    local_map: dict[int, tuple[float, float, float, float]] = {}
    for step in range(24):
        lh = (start_hour + step) % 24
        mid_b, lo_b, hi_b, v_rat = _lookup_local_hour(lh)
        local_map[lh] = (mid_b, lo_b, hi_b, v_rat)
        est_p = max(1, int(round(live_mid * (1.0 + mid_b / 100.0))))
        hourly_curve.append(
            {
                "hour": lh,
                "label": _fmt_hour(lh),
                "bias_pct": round(mid_b, 2),
                "low_bias_pct": round(lo_b, 2),
                "high_bias_pct": round(hi_b, 2),
                "est_price": est_p,
                "vol_ratio": round(v_rat, 2),
                "zone": _classify_zone(lh),
            }
        )

    # Best bedtime/early-sleep buy hour: [bed-1, bed, bed+1, bed+2]
    buy_window_hours = [(bed_h + d) % 24 for d in (-1, 0, 1, 2)]
    best_buy_h = min(
        buy_window_hours,
        key=lambda h: local_map[h][1] + (0.35 if local_map[h][3] < 0.45 else 0.0),
    )
    buy_low_bias = local_map[best_buy_h][1]
    buy_mid_bias = local_map[best_buy_h][0]

    # Awake sell window: Wake -> Wake + 10h, with Morning (Wake -> Wake + 4h) priority bonus
    awake_hours = [(wake_h + d) % 24 for d in range(0, 11)]
    liquid_awake = [h for h in awake_hours if local_map[h][3] >= 0.45] or awake_hours

    def _sell_hour_score(h: int) -> float:
        since_wake = (h - wake_h) % 24
        morning_bonus = 0.35 if since_wake <= 4 else (0.10 if since_wake <= 7 else 0.0)
        vol_adj = min(0.25, max(-0.35, (local_map[h][3] - 0.65) * 0.30))
        return local_map[h][2] + morning_bonus + vol_adj

    best_sell_h = max(liquid_awake, key=_sell_hour_score)
    sell_high_bias = local_map[best_sell_h][2]
    sell_mid_bias = local_map[best_sell_h][0]
    sell_end_h = (best_sell_h + 2) % 24

    since_wake_best = (best_sell_h - wake_h) % 24
    if since_wake_best <= 4:
        sell_timing_bucket = "morning"
        sell_bucket_title = "Morning"
    elif since_wake_best <= 7:
        sell_timing_bucket = "midday"
        sell_bucket_title = "Midday"
    else:
        sell_timing_bucket = "afternoon"
        sell_bucket_title = "Afternoon"

    sell_window_label = f"{sell_bucket_title} · {_fmt_hour(best_sell_h)}–{_fmt_hour(sell_end_h)}"
    diurnal_swing_pct = round(sell_mid_bias - buy_mid_bias, 2)

    # 2. Compute 3-Tier Price Ladder (Safe / Balanced / Bold) fusing Live Quotes + Diurnal Curve + ML 12h
    live_low = int(m.low)
    live_high = int(m.high)

    sleep_low_est = int(round(live_mid * (1.0 + buy_low_bias / 100.0)))
    sleep_low_est = max(int(live_low * 0.965), min(int(live_low * 1.008), sleep_low_est))

    peak_sell_est = int(round(live_mid * (1.0 + sell_high_bias / 100.0)))
    peak_sell_est = max(int(live_high * 0.992), min(int(live_high * 1.055), peak_sell_est))

    ml_t12 = int(ml_pred.target_12h_price) if (ml_pred is not None and getattr(ml_pred, "target_12h_price", None)) else None
    ml_bhi = int(ml_pred.band_high_12h) if (ml_pred is not None and getattr(ml_pred, "band_high_12h", None)) else None

    # Safe (Fastest Fill): jump front of live bid, exit cleanly at conservative morning level
    safe_buy = (live_low + 1) if (live_high - live_low) >= 4 else live_low
    safe_sell_candidates = [live_high, min(peak_sell_est, ref_p75)]
    if ml_t12 and ml_t12 > safe_buy:
        safe_sell_candidates.append(min(ml_t12, int(live_high * 1.018)))
    safe_sell_raw = int(round(sum(safe_sell_candidates) / len(safe_sell_candidates)))
    safe_sell = max(max(live_high - 1, safe_buy + 1), min(int(live_high * 1.016), safe_sell_raw))

    # Balanced (ML Optimal): catch early-sleep dip & fuse ML 12h target with awake peak
    bal_buy_raw = int(round(0.55 * live_low + 0.25 * ref_p25 + 0.20 * sleep_low_est))
    bal_buy = max(int(live_low * 0.986), min(safe_buy, bal_buy_raw))
    if ml_t12 and ml_t12 > bal_buy:
        bal_sell_raw = int(round(0.42 * ml_t12 + 0.36 * peak_sell_est + 0.22 * ref_p75))
    else:
        bal_sell_raw = int(round(0.55 * peak_sell_est + 0.45 * ref_p75))
    bal_sell = max(max(safe_sell, live_high), min(int(live_high * 1.032), bal_sell_raw))

    # Bold (Peak Swing): patient sleep trough bid & upper diurnal/ML band sell target
    bold_buy_raw = int(round(0.50 * sleep_low_est + 0.50 * ref_p25))
    bold_buy = max(int(live_low * 0.972), min(max(1, bal_buy - 1), bold_buy_raw))
    upper_ref = ml_bhi if (ml_bhi and ml_bhi > bal_sell) else (ml_t12 if (ml_t12 and ml_t12 > bal_sell) else peak_sell_est)
    bold_sell_raw = int(round(0.45 * max(peak_sell_est, ref_p75) + 0.35 * upper_ref + 0.20 * (m.max_48h or peak_sell_est)))
    bold_sell = max(max(bal_sell, live_high + 1), min(int(live_high * 1.055), bold_sell_raw))

    eff_limit = m.buy_limit if m.buy_limit > 0 else 5_000
    remaining_limit = max(0, eff_limit - limit_used.get(m.id, 0))
    if remaining_limit <= 0:
        if not relaxed:
            return None
        remaining_limit = eff_limit

    est_8h_low_vol = max(1, m.vol_24h_low // 3)
    est_8h_high_vol = max(1, m.vol_24h_high // 3)
    est_8h_total = max(1, m.vol_24h // 3)
    overnight_flow_cap = max(1, int(min(est_8h_low_vol, est_8h_high_vol) * 0.45))

    def _build_tier(key: str, label: str, hint: str, b_price: int, s_price: int, fill_bias: float) -> dict[str, Any]:
        bp = max(1, int(b_price))
        sp = max(bp + 1, int(s_price))
        tax_u = calculate_ge_tax(sp, item_name=m.name, exempt=m.is_tax_exempt)
        net_u = sp - bp - tax_u
        roi = (net_u / bp) * 100.0 if bp > 0 else 0.0
        afford = per_slot_cap // bp
        qty_t = max(1 if relaxed else 0, min(remaining_limit, afford, overnight_flow_cap))
        cap = bp * qty_t
        prof = net_u * qty_t
        flow_r = (min(est_8h_low_vol, est_8h_high_vol) / max(qty_t, 1)) * fill_bias
        fc = "HIGH" if flow_r >= 2.8 else ("MEDIUM" if flow_r >= 1.3 else "PATIENT")
        return {
            "tier": key,
            "label": label,
            "hint": hint,
            "buy_price": bp,
            "sell_price": sp,
            "quantity": qty_t,
            "tax_per_unit": tax_u,
            "total_tax": tax_u * qty_t,
            "net_margin_unit": net_u,
            "net_roi_pct": round(roi, 2),
            "est_net_profit": prof,
            "capital_required": cap,
            "fill_confidence": fc,
        }

    tiers = {
        "safe": _build_tier("safe", "Safe", "Fastest overnight fill & quick morning exit", safe_buy, safe_sell, 1.35),
        "balanced": _build_tier("balanced", "Balanced", "ML + diurnal optimal risk/reward", bal_buy, bal_sell, 1.0),
        "bold": _build_tier("bold", "Bold", "Patient sleep-dip bid targeting full peak", bold_buy, bold_sell, 0.72),
    }

    active_tier_key = "safe" if style == "safe" else ("bold" if style == "high_margin" else "balanced")
    active = tiers[active_tier_key]

    if not relaxed:
        if active["buy_price"] > per_slot_cap or active["quantity"] <= 0:
            return None
        if active["net_margin_unit"] <= 0 or active["net_roi_pct"] < 0.8:
            return None
        min_overnight_profit = max(15_000, int(cash_stack * 0.0012))
        if active["est_net_profit"] < min_overnight_profit:
            return None

    # Risk classification
    alch_protected = m.alch_floor_pct is not None and m.alch_floor_pct <= 4.0
    if (m.safety_score >= 78 and m.volatility_24h_pct <= 3.5) or alch_protected:
        overnight_risk = "LOW"
    elif m.safety_score >= 58 and m.volatility_24h_pct <= 6.5:
        overnight_risk = "MODERATE"
    else:
        overnight_risk = "SWING"

    # Composite Overnight Score blending Profit + Stability + Fill + Safety + Diurnal Awake Edge + ML 12h Fusion
    profit_score = min(38.0, (max(0, active["est_net_profit"]) / max(per_slot_cap * 0.035, 100_000)) * 20.0)
    stability_score = max(0.0, 18.0 - abs(m.trend_7d_pct) * 2.2 - max(0.0, m.volatility_24h_pct - 2.0) * 1.6)
    fill_score = 14.0 if active["fill_confidence"] == "HIGH" else (9.5 if active["fill_confidence"] == "MEDIUM" else 4.5)
    safety_pts = (m.safety_score / 100.0) * 14.0

    # Diurnal Awake-Window Edge (rewards real bedtime->awake rebounds + Morning priority bonus)
    if has_diurnal_data:
        diurnal_edge_pts = max(-6.0, min(12.5, diurnal_swing_pct * 4.2))
        if sell_timing_bucket == "morning" and diurnal_swing_pct > 0.15:
            diurnal_edge_pts += 3.5
        elif sell_timing_bucket == "midday" and diurnal_swing_pct > 0.3:
            diurnal_edge_pts += 1.5
    else:
        diurnal_edge_pts = 0.0

    bonus = (5.0 if alch_protected else 0.0) + (4.0 if (m.is_tax_exempt or m.is_mega_rare_capped) else 0.0)

    if style == "high_margin":
        total_score = profit_score * 1.25 + stability_score * 0.7 + fill_score * 0.8 + safety_pts + diurnal_edge_pts * 1.05 + bonus
    elif style == "safe":
        total_score = profit_score * 0.8 + stability_score * 1.3 + fill_score * 1.25 + safety_pts * 1.2 + diurnal_edge_pts + bonus
    else:
        total_score = profit_score + stability_score + fill_score + safety_pts + diurnal_edge_pts * 1.1 + bonus

    ml_verdict: Optional[str] = None
    if ml_pred is not None:
        p12 = float(ml_pred.prob_12h_win)
        r12 = float(ml_pred.pred_12h_roi_pct)
        if p12 >= 0.72 and r12 >= 1.2:
            ml_verdict = "Strong 12h Edge"
        elif p12 >= 0.58 and r12 >= 0.4:
            ml_verdict = "Positive 12h"
        elif p12 < 0.45 or r12 < 0.0:
            ml_verdict = "Weak 12h"
        else:
            ml_verdict = "Neutral"

        if ml_boost_active:
            # Lift high-conviction 12h plays AND actively penalize weak ML setups even if seasonality looks good
            ml_delta = (p12 - 0.52) * 32.0 + max(-8.0, min(10.0, r12 * 1.8))
            total_score += max(-22.0, min(18.0, ml_delta))

    reasons: list[str] = []
    if has_diurnal_data and diurnal_swing_pct >= 0.4:
        reasons.append(f"30d curve +{diurnal_swing_pct:.1f}% into {sell_bucket_title.lower()} ({_fmt_hour(best_sell_h)})")
    if alch_protected:
        reasons.append("Alch-floor protection")
    if m.is_tax_exempt:
        reasons.append("0% GE tax")
    elif m.is_mega_rare_capped:
        reasons.append("5M GE tax cap")
    if ml_verdict in ("Strong 12h Edge", "Positive 12h"):
        reasons.append(ml_verdict)
    reasons.append(f"8h vol {est_8h_total:,} ({active['fill_confidence'].lower()} fill)")

    payload: dict[str, Any] = {
        "item_id": m.id,
        "item_name": m.name,
        "icon": m.icon,
        "members": m.members,
        "active_tier": active_tier_key,
        "buy_price": active["buy_price"],
        "sell_price": active["sell_price"],
        "live_low": live_low,
        "live_high": live_high,
        "quantity": active["quantity"],
        "buy_limit": m.buy_limit,
        "capital_required": active["capital_required"],
        "tax_per_unit": active["tax_per_unit"],
        "total_tax": active["total_tax"],
        "net_margin_unit": active["net_margin_unit"],
        "est_net_profit": active["est_net_profit"],
        "net_roi_pct": active["net_roi_pct"],
        "est_8h_volume": est_8h_total,
        "vol_1h": m.vol_1h,
        "vol_24h": m.vol_24h,
        "vol_24h_high": m.vol_24h_high,
        "vol_24h_low": m.vol_24h_low,
        "fill_confidence": active["fill_confidence"],
        "overnight_risk": overnight_risk,
        "alch_protected": alch_protected,
        "is_tax_exempt": m.is_tax_exempt,
        "is_mega_rare_capped": m.is_mega_rare_capped,
        "safety_score": m.safety_score,
        "trend_7d_pct": round(m.trend_7d_pct, 2),
        "volatility_24h_pct": round(m.volatility_24h_pct, 2),
        "min_7d": m.min_48h or m.min_7d or live_low,
        "p25_7d": ref_p25,
        "p75_7d": ref_p75,
        "max_7d": m.max_48h or m.max_7d or live_high,
        "p25_48h": ref_p25,
        "p75_48h": ref_p75,
        "score": round(max(1.0, min(99.0, total_score)), 1),
        "reason": " · ".join(reasons),
        "best_buy_hour_local": best_buy_h,
        "best_sell_hour_local": best_sell_h,
        "sell_window_end_local": sell_end_h,
        "sell_timing_bucket": sell_timing_bucket,
        "sell_window_label": sell_window_label,
        "diurnal_swing_pct": diurnal_swing_pct,
        "has_diurnal_data": has_diurnal_data,
        "hourly_curve": hourly_curve,
        "tiers": tiers,
        "ml_verdict": ml_verdict,
        "ml": ml_pred.to_dict() if ml_pred is not None else None,
    }
    return total_score, payload


def generate_overnight_flips(
    state: MarketState,
    cash_stack: int = 25_000_000,
    slots: int = 8,
    style: str = "balanced",  # balanced | safe | high_margin
    members: bool = True,
    exclude_item_ids: Optional[set[int]] = None,
    buy_limit_used: Optional[dict[int, int]] = None,
    count: int = 16,
    ml_predictions: Optional[dict[int, Any]] = None,
    ml_boost_active: bool = False,
    bed_hour_local: int = 23,
    wake_hour_local: int = 7,
    tz_offset_min: int = 0,
) -> list[dict[str, Any]]:
    """Timezone-aware Sleep-to-Day Overnight Flip recommender fusing 30d diurnal curves + ML 12h."""
    exclude = exclude_item_ids or set()
    candidates: list[tuple[float, dict[str, Any]]] = []

    for m in state.metrics.values():
        if m.id in exclude:
            continue
        if not members and m.members:
            continue
        ml_pred = ml_predictions.get(m.id) if ml_predictions else None
        built = build_item_overnight_plan(
            m=m,
            state=state,
            cash_stack=cash_stack,
            slots=slots,
            style=style,
            bed_hour_local=bed_hour_local,
            wake_hour_local=wake_hour_local,
            tz_offset_min=tz_offset_min,
            ml_pred=ml_pred,
            ml_boost_active=ml_boost_active,
            buy_limit_used=buy_limit_used,
            relaxed=False,
        )
        if built is not None:
            candidates.append(built)

    candidates.sort(key=lambda x: x[0], reverse=True)
    return [c[1] for c in candidates[:count]]
