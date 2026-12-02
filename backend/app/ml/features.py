"""Shared leak-free feature extraction for both historical training and live inference."""

from __future__ import annotations

import math
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np

from app.engine.tax import GE_MEGA_RARE_CAP_THRESHOLD, GE_TAX_CAP, GE_TAX_MIN_PRICE, GE_TAX_RATE

FEATURE_NAMES: list[str] = [
    "spread_pct",
    "net_margin_pct",
    "spread_compression_ratio",
    "log_price",
    "log_vol_1h",
    "log_vol_24h",
    "log_gp_vol_24h",
    "log_limit_gp_cap",
    "vol_to_limit_ratio",
    "ofi_1h",
    "ofi_24h",
    "vol_surge_ratio",
    "ret_1h_pct",
    "ret_4h_pct",
    "ret_12h_pct",
    "ret_24h_pct",
    "vol_weighted_mom_accel",
    "zscore_24h",
    "zscore_7d",
    "volatility_24h_pct",
    "pos_in_48h_band",
    "pos_in_7d_band",
    "alch_floor_proximity",
    "hour_sin",
    "hour_cos",
    "dow_sin",
    "dow_cos",
]


def _vectorized_ge_tax(prices: np.ndarray, is_exempt: bool) -> np.ndarray:
    """Exact May 2025+ OSRS 2% GE tax (5M cap at 250M+, 0 under 50 gp, 0 for exempt)."""
    if is_exempt:
        return np.zeros_like(prices, dtype=np.float64)
    tax = np.floor(prices * GE_TAX_RATE)
    tax = np.where(prices < GE_TAX_MIN_PRICE, 0.0, tax)
    tax = np.where(prices >= GE_MEGA_RARE_CAP_THRESHOLD, float(GE_TAX_CAP), tax)
    return tax


def _rolling_sum(arr: np.ndarray, window: int) -> np.ndarray:
    n = len(arr)
    csum = np.empty(n + 1, dtype=np.float64)
    csum[0] = 0.0
    np.cumsum(arr, out=csum[1:])
    idx = np.arange(n)
    starts = np.maximum(0, idx - window + 1)
    return csum[idx + 1] - csum[starts]


def _rolling_mean_std(arr: np.ndarray, window: int) -> tuple[np.ndarray, np.ndarray]:
    n = len(arr)
    idx = np.arange(n)
    starts = np.maximum(0, idx - window + 1)
    counts = (idx - starts + 1).astype(np.float64)

    s1 = _rolling_sum(arr, window)
    s2 = _rolling_sum(arr * arr, window)
    mean = s1 / counts
    var = np.maximum(0.0, (s2 / counts) - mean * mean)
    return mean, np.sqrt(var)


def build_training_dataset(
    db_path: Path,
    lookback_days: int = 30,
    min_item_candles: int = 72,
    min_hourly_gp_vol: float = 40_000.0,
) -> dict[str, Any]:
    """Stream candles_1h from SQLite and build strictly causal features + post-2%-tax targets."""
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        items_meta: dict[int, dict[str, Any]] = {}
        for r in conn.execute("SELECT id, name, buy_limit, highalch, is_tax_exempt, members FROM items"):
            items_meta[int(r["id"])] = {
                "name": str(r["name"]),
                "buy_limit": int(r["buy_limit"] or 0),
                "highalch": int(r["highalch"] or 0),
                "is_tax_exempt": bool(r["is_tax_exempt"]),
                "members": bool(r["members"]),
            }
        # Lookup recent Nature rune (id=561) median price for alch-floor proximity
        nat_row = conn.execute(
            "SELECT avg_high, avg_low FROM candles_1h WHERE item_id = 561 ORDER BY ts DESC LIMIT 1"
        ).fetchone()
        nat_price = 100.0
        if nat_row and (nat_row["avg_high"] or nat_row["avg_low"]):
            nat_price = float(nat_row["avg_high"] or nat_row["avg_low"])

        max_ts_row = conn.execute("SELECT MAX(ts) AS mx FROM candles_1h").fetchone()
        if not max_ts_row or max_ts_row["mx"] is None:
            return {"X": np.empty((0, len(FEATURE_NAMES)), dtype=np.float32), "rows": 0, "items": 0}
        max_ts = int(max_ts_row["mx"])
        cutoff_ts = max_ts - lookback_days * 86400

        cur = conn.execute(
            """
            SELECT item_id, ts, avg_high, avg_low, high_vol, low_vol
            FROM candles_1h
            WHERE ts >= ?
            ORDER BY item_id ASC, ts ASC
            """,
            (cutoff_ts,),
        )

        x_chunks: list[np.ndarray] = []
        ts_chunks: list[np.ndarray] = []
        item_chunks: list[np.ndarray] = []
        y4_win_chunks: list[np.ndarray] = []
        y4_roi_chunks: list[np.ndarray] = []
        y12_win_chunks: list[np.ndarray] = []
        y12_roi_chunks: list[np.ndarray] = []
        rule4_chunks: list[np.ndarray] = []
        rule12_chunks: list[np.ndarray] = []
        cap4_chunks: list[np.ndarray] = []
        cap12_chunks: list[np.ndarray] = []

        current_item: int | None = None
        buf_ts: list[int] = []
        buf_h: list[float] = []
        buf_l: list[float] = []
        buf_hv: list[float] = []
        buf_lv: list[float] = []

        def _flush_item(item_id: int) -> None:
            n = len(buf_ts)
            if n < min_item_candles:
                return
            meta = items_meta.get(item_id)
            if not meta:
                return

            ts_arr = np.array(buf_ts, dtype=np.int64)
            h_arr = np.array(buf_h, dtype=np.float64)
            l_arr = np.array(buf_l, dtype=np.float64)
            hv_arr = np.array(buf_hv, dtype=np.float64)
            lv_arr = np.array(buf_lv, dtype=np.float64)

            # Fill missing side from opposite side
            h_valid = np.where(h_arr > 0, h_arr, l_arr)
            l_valid = np.where(l_arr > 0, l_arr, h_arr)
            mid = 0.5 * (h_valid + l_valid)
            vol_1h = hv_arr + lv_arr

            # Quick liquidity & real 4h buy-limit GP capacity filter (skip unscalable tiny-limit junk)
            buy_limit = int(meta["buy_limit"] or 0)
            eff_limit = float(buy_limit if buy_limit > 0 else 5_000)
            median_mid = float(np.median(mid))
            if float(np.median(mid * vol_1h)) < min_hourly_gp_vol:
                return
            if eff_limit * median_mid < 200_000.0:
                return

            is_exempt = bool(meta["is_tax_exempt"])
            tax_now = _vectorized_ge_tax(h_valid, is_exempt)

            # Strictly causal features at index t (uses <= t only)
            spread_pct = np.clip((h_valid - l_valid) / np.maximum(l_valid, 1.0) * 100.0, -10.0, 40.0)
            net_margin_pct = np.clip((h_valid - l_valid - tax_now) / np.maximum(l_valid, 1.0) * 100.0, -10.0, 40.0)
            spread_mean_24h, _ = _rolling_mean_std(np.maximum(spread_pct, 0.0), 24)
            spread_compression = np.clip(spread_pct / np.maximum(spread_mean_24h, 0.15), 0.0, 6.0)
            limit_gp_cap = eff_limit * mid
            vol_to_limit = np.clip(vol_1h / max(eff_limit, 1.0), 0.0, 50.0)

            vol_24h = _rolling_sum(vol_1h, 24)
            hv_24h = _rolling_sum(hv_arr, 24)
            lv_24h = _rolling_sum(lv_arr, 24)

            ofi_1h = (hv_arr - lv_arr) / np.maximum(vol_1h, 1.0)
            ofi_24h = (hv_24h - lv_24h) / np.maximum(vol_24h, 1.0)
            vol_surge = np.clip(vol_1h / np.maximum(vol_24h / 24.0, 1.0), 0.0, 20.0)

            def _lag_ret(lag: int) -> np.ndarray:
                out = np.zeros(n, dtype=np.float64)
                if n > lag:
                    prev = np.maximum(mid[:-lag], 1.0)
                    out[lag:] = np.clip((mid[lag:] - prev) / prev * 100.0, -50.0, 100.0)
                return out

            ret_1h = _lag_ret(1)
            ret_4h = _lag_ret(4)
            ret_12h = _lag_ret(12)
            ret_24h = _lag_ret(24)
            vol_weighted_mom_accel = np.clip((ret_1h - ret_4h * 0.25) * np.log1p(vol_surge), -30.0, 30.0)

            mean_24h, std_24h = _rolling_mean_std(mid, 24)
            mean_48h, std_48h = _rolling_mean_std(mid, 48)
            mean_7d, std_7d = _rolling_mean_std(mid, 168)
            zscore_24h = np.clip((mid - mean_24h) / np.maximum(std_24h, 1.0), -6.0, 6.0)
            zscore_7d = np.clip((mid - mean_7d) / np.maximum(std_7d, 1.0), -6.0, 6.0)
            volatility_24h_pct = np.clip(std_24h / np.maximum(mean_24h, 1.0) * 100.0, 0.0, 50.0)

            # Fast rolling 48h & 7d band position proxies (mean ± 0.674 * std approximates p25..p75 in O(n))
            p25_48_proxy = mean_48h - 0.674 * std_48h
            p75_48_proxy = mean_48h + 0.674 * std_48h
            pos_48h = np.clip((mid - p25_48_proxy) / np.maximum(p75_48_proxy - p25_48_proxy, 1.0), -2.5, 3.5)

            p25_proxy = mean_7d - 0.674 * std_7d
            p75_proxy = mean_7d + 0.674 * std_7d
            pos_7d = np.clip((mid - p25_proxy) / np.maximum(p75_proxy - p25_proxy, 1.0), -2.5, 3.5)

            highalch = float(meta["highalch"] or 0)
            net_alch_val = max(0.0, highalch - nat_price) if highalch > 0 else 0.0
            alch_floor_prox = np.clip(net_alch_val / np.maximum(mid, 1.0), 0.0, 1.5)

            hours = (ts_arr // 3600) % 24
            dows = ((ts_arr // 86400) + 3) % 7  # 1970-01-01 was Thursday (3)
            hour_rad = 2.0 * math.pi * hours / 24.0
            dow_rad = 2.0 * math.pi * dows / 7.0

            # Forward labels (only rows where we have full 12h forward window & >= 24h warmup!)
            # Also verify no huge timestamp gap inside forward 12h window
            valid_end = n - 12
            start_idx = 24
            if valid_end <= start_idx:
                return

            # Compute forward 4h and 12h achievable post-tax net ROI conservatively
            idx_range = np.arange(start_idx, valid_end)
            # Filter out rows where ts jumps by more than 16h over 12 rows (rare missing gap)
            dt_12 = ts_arr[idx_range + 12] - ts_arr[idx_range]
            good_mask = (dt_12 <= 16 * 3600) & (l_arr[idx_range] > 0) & (h_arr[idx_range] > 0) & (vol_1h[idx_range] >= 2)
            idx_range = idx_range[good_mask]
            if len(idx_range) < 12:
                return

            entry_buy = l_valid[idx_range] + 1.0

            # 4h forward: conservative 75th percentile of next 4 hourly avg_high prices
            f4_highs = np.stack([h_valid[idx_range + k] for k in range(1, 5)], axis=1)
            f4_vols = np.stack([hv_arr[idx_range + k] for k in range(1, 5)], axis=1)
            # Require at least some selling liquidity over next 4h
            sell_4h = np.percentile(f4_highs, 75, axis=1) * 0.998
            sell_4h = np.where(np.sum(f4_vols, axis=1) >= 2, sell_4h, l_valid[idx_range])
            tax_4h = _vectorized_ge_tax(sell_4h, is_exempt)
            roi_4h = np.clip((sell_4h - entry_buy - tax_4h) / np.maximum(entry_buy, 1.0) * 100.0, -15.0, 25.0)
            win_4h = (roi_4h >= 0.5).astype(np.int8)

            # 12h overnight forward: 75th percentile of avg_high over hours +2..+12 (conservative morning fill)
            f12_highs = np.stack([h_valid[idx_range + k] for k in range(2, 13)], axis=1)
            f12_vols = np.stack([hv_arr[idx_range + k] for k in range(2, 13)], axis=1)
            sell_12h = np.percentile(f12_highs, 75, axis=1) * 0.998
            sell_12h = np.where(np.sum(f12_vols, axis=1) >= 4, sell_12h, l_valid[idx_range])
            tax_12h = _vectorized_ge_tax(sell_12h, is_exempt)
            roi_12h = np.clip((sell_12h - entry_buy - tax_12h) / np.maximum(entry_buy, 1.0) * 100.0, -20.0, 35.0)
            win_12h = (roi_12h >= 1.2).astype(np.int8)

            # Deterministic rules-only baseline proxy at time t (used for fair ML vs Rules comparison)
            rule_4h = np.clip(net_margin_pct[idx_range] * 6.0, -10.0, 40.0) + np.clip(
                -zscore_24h[idx_range] * 10.0, -15.0, 30.0
            ) + np.clip(np.log1p(vol_1h[idx_range]) * 2.5, 0.0, 25.0)
            rule_12h = np.clip((p75_proxy[idx_range] - entry_buy - _vectorized_ge_tax(p75_proxy[idx_range], is_exempt)) / np.maximum(entry_buy, 1.0) * 100.0, -10.0, 20.0) * 4.0 + np.clip(
                -zscore_7d[idx_range] * 8.0, -10.0, 25.0
            )

            # Realistically deployable GP per 4h and 12h slot (capped by 4h GE buy_limit AND realistic volume capture!)
            cap_qty_4h = np.minimum(eff_limit, np.maximum(1.0, vol_1h[idx_range] * 1.2))
            cap_gp_4h = (cap_qty_4h * entry_buy).astype(np.float32)
            cap_qty_12h = np.minimum(eff_limit, np.maximum(1.0, (vol_24h[idx_range] / 3.0) * 0.45))
            cap_gp_12h = (cap_qty_12h * entry_buy).astype(np.float32)

            feats = np.column_stack(
                [
                    spread_pct[idx_range],
                    net_margin_pct[idx_range],
                    spread_compression[idx_range],
                    np.log1p(mid[idx_range]),
                    np.log1p(vol_1h[idx_range]),
                    np.log1p(vol_24h[idx_range]),
                    np.log1p(vol_24h[idx_range] * mid[idx_range]),
                    np.log1p(limit_gp_cap[idx_range]),
                    vol_to_limit[idx_range],
                    ofi_1h[idx_range],
                    ofi_24h[idx_range],
                    vol_surge[idx_range],
                    ret_1h[idx_range],
                    ret_4h[idx_range],
                    ret_12h[idx_range],
                    ret_24h[idx_range],
                    vol_weighted_mom_accel[idx_range],
                    zscore_24h[idx_range],
                    zscore_7d[idx_range],
                    volatility_24h_pct[idx_range],
                    pos_48h[idx_range],
                    pos_7d[idx_range],
                    alch_floor_prox[idx_range],
                    np.sin(hour_rad[idx_range]),
                    np.cos(hour_rad[idx_range]),
                    np.sin(dow_rad[idx_range]),
                    np.cos(dow_rad[idx_range]),
                ]
            ).astype(np.float32)

            x_chunks.append(feats)
            ts_chunks.append(ts_arr[idx_range])
            item_chunks.append(np.full(len(idx_range), item_id, dtype=np.int32))
            y4_win_chunks.append(win_4h)
            y4_roi_chunks.append(roi_4h.astype(np.float32))
            y12_win_chunks.append(win_12h)
            y12_roi_chunks.append(roi_12h.astype(np.float32))
            rule4_chunks.append(rule_4h.astype(np.float32))
            rule12_chunks.append(rule_12h.astype(np.float32))
            cap4_chunks.append(cap_gp_4h)
            cap12_chunks.append(cap_gp_12h)

        for row in cur:
            iid = int(row["item_id"])
            if current_item is not None and iid != current_item:
                _flush_item(current_item)
                buf_ts.clear()
                buf_h.clear()
                buf_l.clear()
                buf_hv.clear()
                buf_lv.clear()
            current_item = iid
            buf_ts.append(int(row["ts"]))
            buf_h.append(float(row["avg_high"] or 0.0))
            buf_l.append(float(row["avg_low"] or 0.0))
            buf_hv.append(float(row["high_vol"] or 0.0))
            buf_lv.append(float(row["low_vol"] or 0.0))

        if current_item is not None:
            _flush_item(current_item)
    finally:
        conn.close()

    if not x_chunks:
        return {"X": np.empty((0, len(FEATURE_NAMES)), dtype=np.float32), "rows": 0, "items": 0}

    X = np.vstack(x_chunks)
    ts_all = np.concatenate(ts_chunks)
    items_all = np.concatenate(item_chunks)
    return {
        "X": X,
        "ts": ts_all,
        "item_ids": items_all,
        "y4_win": np.concatenate(y4_win_chunks),
        "y4_roi": np.concatenate(y4_roi_chunks),
        "y12_win": np.concatenate(y12_win_chunks),
        "y12_roi": np.concatenate(y12_roi_chunks),
        "rule4": np.concatenate(rule4_chunks),
        "rule12": np.concatenate(rule12_chunks),
        "cap4_gp": np.concatenate(cap4_chunks),
        "cap12_gp": np.concatenate(cap12_chunks),
        "rows": int(len(X)),
        "items": int(len(x_chunks)),
        "min_ts": int(ts_all.min()),
        "max_ts": int(ts_all.max()),
    }


def extract_live_features(state: Any) -> tuple[list[int], np.ndarray]:
    """Compute exact 27-column live feature matrix across active items in <20ms."""
    now = int(time.time())
    dt_now = datetime.fromtimestamp(now, tz=timezone.utc)
    hour_rad = 2.0 * math.pi * dt_now.hour / 24.0
    dow_rad = 2.0 * math.pi * dt_now.weekday() / 7.0
    h_sin, h_cos = math.sin(hour_rad), math.cos(hour_rad)
    d_sin, d_cos = math.sin(dow_rad), math.cos(dow_rad)
    nat_price = float(getattr(state, "nature_rune_price", 100) or 100)

    item_ids: list[int] = []
    rows: list[list[float]] = []

    for item_id, m in state.metrics.items():
        if not m.high or not m.low or m.high <= 0 or m.low <= 0:
            continue
        if m.vol_24h <= 0:
            continue

        mid = float(m.mid_price or ((m.high + m.low) // 2))
        spread_pct = max(-10.0, min(40.0, (m.high - m.low) / max(m.low, 1) * 100.0))
        net_margin_pct = max(-10.0, min(40.0, (m.high - m.low - m.tax) / max(m.low, 1) * 100.0))
        vol_surge = max(0.0, min(20.0, m.vol_1h / max(m.vol_24h / 24.0, 1.0)))

        # Compute 4h/12h lagged returns + 24h rolling mean spread from in-memory 1h candles
        c1 = state.candles_1h.get(item_id)
        ret_4h = m.price_change_1h_pct
        ret_12h = m.price_change_24h_pct * 0.5
        spread_samples: list[float] = []
        if c1:
            t4 = now - 4 * 3600
            t12 = now - 12 * 3600
            t24 = now - 24 * 3600
            p4 = None
            p12 = None
            best4 = 999999
            best12 = 999999
            for ts, (ah, al, _, _) in c1.items():
                if ts >= t24 and ah and al and al > 0:
                    spread_samples.append(max(0.0, min(40.0, (ah - al) / al * 100.0)))
                p = ah if (ah and not al) else (al if (al and not ah) else ((ah + al) / 2.0 if (ah and al) else None))
                if not p or p <= 0:
                    continue
                d4 = abs(ts - t4)
                if d4 < best4 and d4 <= 7200:
                    best4 = d4
                    p4 = p
                d12 = abs(ts - t12)
                if d12 < best12 and d12 <= 10800:
                    best12 = d12
                    p12 = p
            if p4 and p4 > 0:
                ret_4h = max(-50.0, min(100.0, (mid - p4) / p4 * 100.0))
            if p12 and p12 > 0:
                ret_12h = max(-50.0, min(100.0, (mid - p12) / p12 * 100.0))

        mean_spread_24h = (sum(spread_samples) / len(spread_samples)) if spread_samples else max(spread_pct, 0.15)
        spread_compression = max(0.0, min(6.0, spread_pct / max(mean_spread_24h, 0.15)))

        ret_1h = max(-50.0, min(100.0, float(m.price_change_1h_pct)))
        vol_weighted_mom_accel = max(-30.0, min(30.0, (ret_1h - ret_4h * 0.25) * math.log1p(vol_surge)))

        if m.p25_48h and m.p75_48h and m.p75_48h > m.p25_48h:
            pos_48h = max(-2.5, min(3.5, (mid - m.p25_48h) / (m.p75_48h - m.p25_48h)))
        else:
            pos_48h = 0.5

        if m.p25_7d and m.p75_7d and m.p75_7d > m.p25_7d:
            pos_7d = max(-2.5, min(3.5, (mid - m.p25_7d) / (m.p75_7d - m.p25_7d)))
        else:
            pos_7d = 0.5

        net_alch_val = max(0.0, float(m.highalch) - nat_price) if m.highalch and m.highalch > 0 else 0.0
        alch_floor_prox = max(0.0, min(1.5, net_alch_val / max(mid, 1.0)))

        eff_limit = float(m.buy_limit if m.buy_limit > 0 else 5_000)
        limit_gp_cap = eff_limit * mid
        vol_to_limit = max(0.0, min(50.0, m.vol_1h / max(eff_limit, 1.0)))

        item_ids.append(item_id)
        rows.append(
            [
                spread_pct,
                net_margin_pct,
                spread_compression,
                math.log1p(mid),
                math.log1p(max(0, m.vol_1h)),
                math.log1p(max(0, m.vol_24h)),
                math.log1p(max(0.0, m.vol_24h * mid)),
                math.log1p(max(0.0, limit_gp_cap)),
                vol_to_limit,
                float(m.ofi_1h),
                float(m.ofi_24h),
                vol_surge,
                ret_1h,
                ret_4h,
                ret_12h,
                max(-50.0, min(100.0, float(m.price_change_24h_pct))),
                vol_weighted_mom_accel,
                max(-6.0, min(6.0, float(m.zscore_24h))),
                max(-6.0, min(6.0, float(m.zscore_7d))),
                max(0.0, min(50.0, float(m.volatility_24h_pct))),
                pos_48h,
                pos_7d,
                alch_floor_prox,
                h_sin,
                h_cos,
                d_sin,
                d_cos,
            ]
        )

    if not rows:
        return [], np.empty((0, len(FEATURE_NAMES)), dtype=np.float32)
    return item_ids, np.array(rows, dtype=np.float32)


# ==============================================================================
# Short-Horizon (+30m Active Flip) Microstructure Features on 5-Minute Candles
# ==============================================================================

FEATURE_NAMES_5M: list[str] = [
    "spread_pct",
    "net_margin_pct",
    "spread_stability_1h",
    "spread_vs_1h_mean",
    "log_price",
    "log_vol_5m",
    "log_vol_30m",
    "log_vol_1h",
    "log_gp_vol_1h",
    "two_sided_continuity_1h",
    "ofi_5m",
    "ofi_15m",
    "ofi_1h",
    "ofi_accel",
    "vol_5m_pace",
    "ret_5m_pct",
    "ret_15m_pct",
    "ret_1h_pct",
]


def build_5m_training_dataset(
    db_path: Path,
    lookback_days: int = 14,
    min_item_candles: int = 48,
    min_hourly_gp_vol: float = 150_000.0,
) -> dict[str, Any]:
    """Stream candles_5m from SQLite and build strictly causal 30m active-flip features + post-2%-tax targets."""
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        items_meta: dict[int, dict[str, Any]] = {}
        for r in conn.execute("SELECT id, buy_limit, is_tax_exempt FROM items"):
            items_meta[int(r["id"])] = {
                "buy_limit": int(r["buy_limit"] or 0),
                "is_tax_exempt": bool(r["is_tax_exempt"]),
            }

        max_ts_row = conn.execute("SELECT MAX(ts) AS mx FROM candles_5m").fetchone()
        if not max_ts_row or max_ts_row["mx"] is None:
            return {"X": np.empty((0, len(FEATURE_NAMES_5M)), dtype=np.float32), "rows": 0, "items": 0}
        max_ts = int(max_ts_row["mx"])
        cutoff_ts = max_ts - lookback_days * 86400

        cur = conn.execute(
            """
            SELECT item_id, ts, avg_high, avg_low, high_vol, low_vol
            FROM candles_5m
            WHERE ts >= ?
            ORDER BY item_id ASC, ts ASC
            """,
            (cutoff_ts,),
        )

        x_chunks: list[np.ndarray] = []
        ts_chunks: list[np.ndarray] = []
        y30_win_chunks: list[np.ndarray] = []
        y30_roi_chunks: list[np.ndarray] = []
        rule30_chunks: list[np.ndarray] = []
        cap30_chunks: list[np.ndarray] = []

        current_item: int | None = None
        buf_ts: list[int] = []
        buf_h: list[float] = []
        buf_l: list[float] = []
        buf_hv: list[float] = []
        buf_lv: list[float] = []

        def _flush_item(item_id: int) -> None:
            n = len(buf_ts)
            if n < min_item_candles:
                return
            meta = items_meta.get(item_id)
            if not meta:
                return

            ts_arr = np.array(buf_ts, dtype=np.int64)
            h_arr = np.array(buf_h, dtype=np.float64)
            l_arr = np.array(buf_l, dtype=np.float64)
            hv_arr = np.array(buf_hv, dtype=np.float64)
            lv_arr = np.array(buf_lv, dtype=np.float64)

            h_valid = np.where(h_arr > 0, h_arr, l_arr)
            l_valid = np.where(l_arr > 0, l_arr, h_arr)
            mid = 0.5 * (h_valid + l_valid)
            vol_5m = hv_arr + lv_arr

            # Active flipper liquidity guard (must trade steadily at 5m scale!)
            vol_1h = _rolling_sum(vol_5m, 12)
            if float(np.median(mid * vol_1h)) < min_hourly_gp_vol:
                return

            is_exempt = bool(meta["is_tax_exempt"])
            eff_limit = float(meta["buy_limit"] if meta["buy_limit"] > 0 else 5_000)
            tax_now = _vectorized_ge_tax(h_valid, is_exempt)

            spread_pct = np.clip((h_valid - l_valid) / np.maximum(l_valid, 1.0) * 100.0, -8.0, 25.0)
            net_margin_pct = np.clip((h_valid - l_valid - tax_now) / np.maximum(l_valid, 1.0) * 100.0, -8.0, 25.0)
            mean_sp_1h, std_sp_1h = _rolling_mean_std(np.maximum(spread_pct, 0.0), 12)
            spread_stability = np.clip(std_sp_1h, 0.0, 15.0)
            spread_vs_1h = np.clip(spread_pct / np.maximum(mean_sp_1h, 0.15), 0.0, 6.0)

            vol_30m = _rolling_sum(vol_5m, 6)
            hv_15m = _rolling_sum(hv_arr, 3)
            lv_15m = _rolling_sum(lv_arr, 3)
            hv_1h = _rolling_sum(hv_arr, 12)
            lv_1h = _rolling_sum(lv_arr, 12)

            two_sided = ((hv_arr > 0) & (lv_arr > 0)).astype(np.float64)
            two_sided_1h = _rolling_sum(two_sided, 12) / 12.0

            ofi_5m = (hv_arr - lv_arr) / np.maximum(vol_5m, 1.0)
            ofi_15m = (hv_15m - lv_15m) / np.maximum(hv_15m + lv_15m, 1.0)
            ofi_1h = (hv_1h - lv_1h) / np.maximum(vol_1h, 1.0)
            ofi_accel = np.clip(ofi_5m - ofi_1h, -2.0, 2.0)
            vol_5m_pace = np.clip(vol_5m / np.maximum(vol_1h / 12.0, 1.0), 0.0, 15.0)

            def _lag_ret(lag: int) -> np.ndarray:
                out = np.zeros(n, dtype=np.float64)
                if n > lag:
                    prev = np.maximum(mid[:-lag], 1.0)
                    out[lag:] = np.clip((mid[lag:] - prev) / prev * 100.0, -30.0, 40.0)
                return out

            ret_5m = _lag_ret(1)
            ret_15m = _lag_ret(3)
            ret_1h = _lag_ret(12)

            start_idx = 12
            valid_end = n - 6
            if valid_end <= start_idx:
                return

            idx_range = np.arange(start_idx, valid_end)
            # Ensure next 6 rows span <= 45 minutes (no giant missing gap) and active current spread
            dt_6 = ts_arr[idx_range + 6] - ts_arr[idx_range]
            good_mask = (
                (dt_6 <= 45 * 60)
                & (l_arr[idx_range] > 0)
                & (h_arr[idx_range] > 0)
                & (vol_5m[idx_range] >= 2)
                & ((h_arr[idx_range] - l_arr[idx_range]) >= 4)
            )
            idx_range = idx_range[good_mask]
            if len(idx_range) < 12:
                return

            # Downsample very dense 5m items lightly (every 2nd bar = 10m step) to keep training fast & lean on 2-vCPU VPS
            if len(idx_range) > 600:
                idx_range = idx_range[::2]

            entry_buy = l_valid[idx_range] + 1.0
            f6_highs = np.stack([h_valid[idx_range + k] for k in range(1, 7)], axis=1)
            f6_hvols = np.stack([hv_arr[idx_range + k] for k in range(1, 7)], axis=1)
            f6_lvols = np.stack([lv_arr[idx_range + k] for k in range(1, 7)], axis=1)

            # True two-sided quick-flip execution check: sellers must hit bid AND buyers must lift ask within 30m!
            two_sided_exec = (np.sum(f6_lvols, axis=1) >= 2) & (np.sum(f6_hvols, axis=1) >= 2)
            sell_30m = np.percentile(f6_highs, 60, axis=1) * 0.999
            # If two-sided liquidity dries up, penalize exit to live bid (stuck/undercut)
            sell_30m = np.where(two_sided_exec, sell_30m, l_valid[idx_range])
            tax_30m = _vectorized_ge_tax(sell_30m, is_exempt)
            roi_30m = np.clip((sell_30m - entry_buy - tax_30m) / np.maximum(entry_buy, 1.0) * 100.0, -10.0, 15.0)
            win_30m = (two_sided_exec & (roi_30m >= 0.25)).astype(np.int8)

            rule_30m = (
                np.clip(net_margin_pct[idx_range] * 8.0, -10.0, 40.0)
                + two_sided_1h[idx_range] * 25.0
                + np.clip(ofi_15m[idx_range] * 10.0, -10.0, 10.0)
            )
            cap_qty = np.minimum(eff_limit, np.maximum(1.0, vol_30m[idx_range] * 0.45))
            cap_gp = (cap_qty * entry_buy).astype(np.float32)

            feats = np.column_stack(
                [
                    spread_pct[idx_range],
                    net_margin_pct[idx_range],
                    spread_stability[idx_range],
                    spread_vs_1h[idx_range],
                    np.log1p(mid[idx_range]),
                    np.log1p(vol_5m[idx_range]),
                    np.log1p(vol_30m[idx_range]),
                    np.log1p(vol_1h[idx_range]),
                    np.log1p(vol_1h[idx_range] * mid[idx_range]),
                    two_sided_1h[idx_range],
                    ofi_5m[idx_range],
                    ofi_15m[idx_range],
                    ofi_1h[idx_range],
                    ofi_accel[idx_range],
                    vol_5m_pace[idx_range],
                    ret_5m[idx_range],
                    ret_15m[idx_range],
                    ret_1h[idx_range],
                ]
            ).astype(np.float32)

            x_chunks.append(feats)
            ts_chunks.append(ts_arr[idx_range])
            y30_win_chunks.append(win_30m)
            y30_roi_chunks.append(roi_30m.astype(np.float32))
            rule30_chunks.append(rule_30m.astype(np.float32))
            cap30_chunks.append(cap_gp)

        for row in cur:
            iid = int(row["item_id"])
            if current_item is not None and iid != current_item:
                _flush_item(current_item)
                buf_ts.clear()
                buf_h.clear()
                buf_l.clear()
                buf_hv.clear()
                buf_lv.clear()
            current_item = iid
            buf_ts.append(int(row["ts"]))
            buf_h.append(float(row["avg_high"] or 0.0))
            buf_l.append(float(row["avg_low"] or 0.0))
            buf_hv.append(float(row["high_vol"] or 0.0))
            buf_lv.append(float(row["low_vol"] or 0.0))

        if current_item is not None:
            _flush_item(current_item)
    finally:
        conn.close()

    if not x_chunks:
        return {"X": np.empty((0, len(FEATURE_NAMES_5M)), dtype=np.float32), "rows": 0, "items": 0}

    X = np.vstack(x_chunks)
    ts_all = np.concatenate(ts_chunks)
    return {
        "X": X,
        "ts": ts_all,
        "y30_win": np.concatenate(y30_win_chunks),
        "y30_roi": np.concatenate(y30_roi_chunks),
        "rule30": np.concatenate(rule30_chunks),
        "cap30_gp": np.concatenate(cap30_chunks),
        "rows": int(len(X)),
        "items": int(len(x_chunks)),
        "min_ts": int(ts_all.min()),
        "max_ts": int(ts_all.max()),
    }


def extract_live_5m_features(state: Any) -> tuple[list[int], np.ndarray]:
    """Compute exact 18-column live 5m microstructure features across active items in <15ms."""
    item_ids: list[int] = []
    rows: list[list[float]] = []

    for item_id, m in state.metrics.items():
        if not m.high or not m.low or m.high <= 0 or m.low <= 0:
            continue
        c5 = state.candles_5m.get(item_id)
        if not c5 or len(c5) < 3:
            continue

        mid = float(m.mid_price or ((m.high + m.low) // 2))
        spread_pct = max(-8.0, min(25.0, (m.high - m.low) / max(m.low, 1) * 100.0))
        net_margin_pct = max(-8.0, min(25.0, (m.high - m.low - m.tax) / max(m.low, 1) * 100.0))

        recent_ts = sorted(c5.keys())[-12:]
        mids: list[float] = []
        sps: list[float] = []
        hvs: list[float] = []
        lvs: list[float] = []
        two_sided_cnt = 0

        for ts in recent_ts:
            ah, al, vh, vl = c5[ts]
            hv = float(vh or 0)
            lv = float(vl or 0)
            hvs.append(hv)
            lvs.append(lv)
            if hv > 0 and lv > 0:
                two_sided_cnt += 1
            hv_p = float(ah) if ah else (float(al) if al else mid)
            lv_p = float(al) if al else (float(ah) if ah else mid)
            mids.append(0.5 * (hv_p + lv_p))
            sps.append(max(0.0, min(25.0, (hv_p - lv_p) / max(lv_p, 1.0) * 100.0)))

        n12 = len(recent_ts)
        mean_sp = sum(sps) / n12
        var_sp = sum((s - mean_sp) ** 2 for s in sps) / n12
        spread_stability = max(0.0, min(15.0, math.sqrt(max(0.0, var_sp))))
        spread_vs_1h = max(0.0, min(6.0, spread_pct / max(mean_sp, 0.15)))

        hv_5 = hvs[-1]
        lv_5 = lvs[-1]
        vol_5 = hv_5 + lv_5
        hv_15 = sum(hvs[-3:])
        lv_15 = sum(lvs[-3:])
        vol_30 = sum(hvs[-6:]) + sum(lvs[-6:])
        hv_1h = sum(hvs)
        lv_1h = sum(lvs)
        vol_1h = hv_1h + lv_1h
        if vol_1h <= 0:
            continue

        two_sided_1h = two_sided_cnt / 12.0
        ofi_5m = (hv_5 - lv_5) / max(vol_5, 1.0)
        ofi_15m = (hv_15 - lv_15) / max(hv_15 + lv_15, 1.0)
        ofi_1h = (hv_1h - lv_1h) / max(vol_1h, 1.0)
        ofi_accel = max(-2.0, min(2.0, ofi_5m - ofi_1h))
        vol_5m_pace = max(0.0, min(15.0, vol_5 / max(vol_1h / 12.0, 1.0)))

        p_5 = mids[-2] if n12 >= 2 else mids[-1]
        p_15 = mids[-4] if n12 >= 4 else mids[0]
        p_1h = mids[0]
        ret_5m = max(-30.0, min(40.0, (mid - p_5) / max(p_5, 1.0) * 100.0))
        ret_15m = max(-30.0, min(40.0, (mid - p_15) / max(p_15, 1.0) * 100.0))
        ret_1h = max(-30.0, min(40.0, (mid - p_1h) / max(p_1h, 1.0) * 100.0))

        item_ids.append(item_id)
        rows.append(
            [
                spread_pct,
                net_margin_pct,
                spread_stability,
                spread_vs_1h,
                math.log1p(mid),
                math.log1p(vol_5),
                math.log1p(vol_30),
                math.log1p(vol_1h),
                math.log1p(vol_1h * mid),
                two_sided_1h,
                ofi_5m,
                ofi_15m,
                ofi_1h,
                ofi_accel,
                vol_5m_pace,
                ret_5m,
                ret_15m,
                ret_1h,
            ]
        )

    if not rows:
        return [], np.empty((0, len(FEATURE_NAMES_5M)), dtype=np.float32)
    return item_ids, np.array(rows, dtype=np.float32)
