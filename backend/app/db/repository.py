"""Clean async repository layer over SQLite WAL (designed to be DB-swappable)."""

from __future__ import annotations

import json
import time
from typing import Any, Optional

from app.db.database import Database
from app.engine.tax import is_tax_exempt_name


class Repository:
    """Data access methods for market data, active slots, flip journal, alerts, and settings."""

    def __init__(self, db: Database):
        self.db = db

    # ------------------------------------------------------------------
    # Meta & Settings
    # ------------------------------------------------------------------
    async def get_meta(self, key: str) -> Optional[str]:
        async with self.db.conn.execute("SELECT value FROM meta_state WHERE key = ?", (key,)) as cur:
            row = await cur.fetchone()
            return str(row["value"]) if row else None

    async def set_meta(self, key: str, value: str) -> None:
        now = int(time.time())
        async with self.db.write_lock:
            await self.db.conn.execute(
                """
                INSERT INTO meta_state (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (key, value, now),
            )
            await self.db.conn.commit()

    async def get_all_settings(self) -> dict[str, Any]:
        async with self.db.conn.execute("SELECT key, value FROM user_settings") as cur:
            rows = await cur.fetchall()
        result: dict[str, Any] = {}
        for row in rows:
            try:
                result[row["key"]] = json.loads(row["value"])
            except json.JSONDecodeError:
                result[row["key"]] = row["value"]
        return result

    async def save_settings(self, updates: dict[str, Any]) -> None:
        now = int(time.time())
        records = [(k, json.dumps(v), now) for k, v in updates.items()]
        async with self.db.write_lock:
            await self.db.conn.executemany(
                """
                INSERT INTO user_settings (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                records,
            )
            await self.db.conn.commit()

    # ------------------------------------------------------------------
    # Items & Latest Prices
    # ------------------------------------------------------------------
    async def upsert_items(self, items: list[dict[str, Any]]) -> int:
        now = int(time.time())
        records = [
            (
                int(item["id"]),
                item.get("name", ""),
                item.get("examine", ""),
                1 if item.get("members", True) else 0,
                item.get("lowalch"),
                item.get("highalch"),
                item.get("limit"),
                item.get("value"),
                item.get("icon", ""),
                1 if is_tax_exempt_name(item.get("name")) else 0,
                now,
            )
            for item in items
            if "id" in item
        ]
        async with self.db.write_lock:
            await self.db.conn.executemany(
                """
                INSERT INTO items (id, name, examine, members, lowalch, highalch, buy_limit, value, icon, is_tax_exempt, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    examine = excluded.examine,
                    members = excluded.members,
                    lowalch = excluded.lowalch,
                    highalch = excluded.highalch,
                    buy_limit = excluded.buy_limit,
                    value = excluded.value,
                    icon = excluded.icon,
                    is_tax_exempt = excluded.is_tax_exempt,
                    updated_at = excluded.updated_at
                """,
                records,
            )
            await self.db.conn.commit()
        return len(records)

    async def get_all_items(self) -> list[dict[str, Any]]:
        async with self.db.conn.execute("SELECT * FROM items") as cur:
            rows = await cur.fetchall()
        return [dict(r) for r in rows]

    async def upsert_latest_prices(self, prices: dict[int, dict[str, Any]]) -> int:
        now = int(time.time())
        records = [
            (
                item_id,
                data.get("high"),
                data.get("highTime"),
                data.get("low"),
                data.get("lowTime"),
                now,
            )
            for item_id, data in prices.items()
        ]
        async with self.db.write_lock:
            await self.db.conn.executemany(
                """
                INSERT INTO latest_prices (item_id, high, high_time, low, low_time, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id) DO UPDATE SET
                    high = excluded.high,
                    high_time = excluded.high_time,
                    low = excluded.low,
                    low_time = excluded.low_time,
                    updated_at = excluded.updated_at
                """,
                records,
            )
            await self.db.conn.commit()
        return len(records)

    async def get_all_latest_prices(self) -> dict[int, dict[str, Any]]:
        async with self.db.conn.execute("SELECT * FROM latest_prices") as cur:
            rows = await cur.fetchall()
        return {
            int(r["item_id"]): {
                "high": r["high"],
                "highTime": r["high_time"],
                "low": r["low"],
                "lowTime": r["low_time"],
            }
            for r in rows
        }

    # ------------------------------------------------------------------
    # Candles (5m, 1h, 24h)
    # ------------------------------------------------------------------
    async def upsert_candles(
        self,
        table: str,
        ts: int,
        prices: dict[int, dict[str, Any]],
    ) -> int:
        if table not in ("candles_5m", "candles_1h", "candles_24h"):
            raise ValueError(f"Invalid candle table: {table}")
        records = [
            (
                item_id,
                ts,
                data.get("avgHighPrice"),
                data.get("avgLowPrice"),
                int(data.get("highPriceVolume") or 0),
                int(data.get("lowPriceVolume") or 0),
            )
            for item_id, data in prices.items()
        ]
        if not records:
            return 0
        async with self.db.write_lock:
            await self.db.conn.executemany(
                f"""
                INSERT INTO {table} (item_id, ts, avg_high, avg_low, high_vol, low_vol)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id, ts) DO UPDATE SET
                    avg_high = excluded.avg_high,
                    avg_low = excluded.avg_low,
                    high_vol = excluded.high_vol,
                    low_vol = excluded.low_vol
                """,
                records,
            )
            await self.db.conn.commit()
        return len(records)

    async def get_existing_bucket_timestamps(self, table: str, since_ts: int) -> set[int]:
        if table not in ("candles_5m", "candles_1h", "candles_24h"):
            raise ValueError(f"Invalid candle table: {table}")
        async with self.db.conn.execute(
            f"SELECT DISTINCT ts FROM {table} WHERE ts >= ?",
            (since_ts,),
        ) as cur:
            rows = await cur.fetchall()
        return {int(r["ts"]) for r in rows}

    async def get_recent_candles(self, table: str, since_ts: int) -> list[tuple[int, int, Optional[int], Optional[int], int, int]]:
        if table not in ("candles_5m", "candles_1h", "candles_24h"):
            raise ValueError(f"Invalid candle table: {table}")
        async with self.db.conn.execute(
            f"""
            SELECT item_id, ts, avg_high, avg_low, high_vol, low_vol
            FROM {table}
            WHERE ts >= ?
            ORDER BY ts ASC
            """,
            (since_ts,),
        ) as cur:
            rows = await cur.fetchall()
        return [
            (int(r[0]), int(r[1]), r[2], r[3], int(r[4]), int(r[5]))
            for r in rows
        ]

    async def get_item_candles(self, table: str, item_id: int, since_ts: int) -> list[dict[str, Any]]:
        if table not in ("candles_5m", "candles_1h", "candles_24h"):
            raise ValueError(f"Invalid candle table: {table}")
        async with self.db.conn.execute(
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
                "avgHighPrice": r["avg_high"],
                "avgLowPrice": r["avg_low"],
                "highPriceVolume": int(r["high_vol"]),
                "lowPriceVolume": int(r["low_vol"]),
            }
            for r in rows
        ]

    # ------------------------------------------------------------------
    # Active GE Slots & Flip Journal & 4-Hour Buy Limits
    # ------------------------------------------------------------------
    async def get_active_slots(self) -> list[dict[str, Any]]:
        async with self.db.conn.execute(
            "SELECT * FROM active_slots ORDER BY slot_number ASC"
        ) as cur:
            rows = await cur.fetchall()
        return [dict(r) for r in rows]

    async def get_slot(self, slot_number: int) -> Optional[dict[str, Any]]:
        async with self.db.conn.execute(
            "SELECT * FROM active_slots WHERE slot_number = ?", (slot_number,)
        ) as cur:
            row = await cur.fetchone()
        return dict(row) if row else None

    async def upsert_slot(
        self,
        slot_number: int,
        item_id: int,
        item_name: str,
        status: str,
        quantity: int,
        buy_price: int,
        target_sell_price: int,
        filled_quantity: int = 0,
        source: str = "manual",
        notes: str = "",
        opened_at: Optional[int] = None,
        flip_mode: str = "active",
    ) -> dict[str, Any]:
        now = int(time.time())
        open_ts = opened_at or now
        mode_val = "overnight" if flip_mode == "overnight" else "active"
        async with self.db.write_lock:
            await self.db.conn.execute(
                """
                INSERT INTO active_slots (
                    slot_number, item_id, item_name, status, quantity, filled_quantity,
                    buy_price, target_sell_price, opened_at, updated_at, source, notes, flip_mode
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(slot_number) DO UPDATE SET
                    item_id = excluded.item_id,
                    item_name = excluded.item_name,
                    status = excluded.status,
                    quantity = excluded.quantity,
                    filled_quantity = excluded.filled_quantity,
                    buy_price = excluded.buy_price,
                    target_sell_price = excluded.target_sell_price,
                    updated_at = excluded.updated_at,
                    source = excluded.source,
                    notes = excluded.notes,
                    flip_mode = excluded.flip_mode
                """,
                (
                    slot_number,
                    item_id,
                    item_name,
                    status,
                    quantity,
                    filled_quantity,
                    buy_price,
                    target_sell_price,
                    open_ts,
                    now,
                    source,
                    notes,
                    mode_val,
                ),
            )
            await self.db.conn.commit()
        slot = await self.get_slot(slot_number)
        assert slot is not None
        return slot

    async def delete_slot(self, slot_number: int) -> bool:
        async with self.db.write_lock:
            cur = await self.db.conn.execute(
                "DELETE FROM active_slots WHERE slot_number = ?", (slot_number,)
            )
            await self.db.conn.commit()
            return (cur.rowcount or 0) > 0

    async def record_completed_flip(
        self,
        item_id: int,
        item_name: str,
        quantity: int,
        buy_price: int,
        sell_price: int,
        tax_paid: int,
        net_profit: int,
        roi_pct: float,
        opened_at: int,
        closed_at: Optional[int] = None,
        source: str = "manual",
    ) -> int:
        close_ts = closed_at or int(time.time())
        duration_sec = max(1, close_ts - opened_at)
        async with self.db.write_lock:
            cur = await self.db.conn.execute(
                """
                INSERT INTO flip_history (
                    item_id, item_name, quantity, buy_price, sell_price,
                    tax_paid, net_profit, roi_pct, opened_at, closed_at, duration_sec, source
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item_id,
                    item_name,
                    quantity,
                    buy_price,
                    sell_price,
                    tax_paid,
                    net_profit,
                    roi_pct,
                    opened_at,
                    close_ts,
                    duration_sec,
                    source,
                ),
            )
            await self.db.conn.commit()
            return int(cur.lastrowid or 0)

    async def get_flip_history(self, limit: int = 100) -> list[dict[str, Any]]:
        async with self.db.conn.execute(
            "SELECT * FROM flip_history ORDER BY closed_at DESC LIMIT ?", (limit,)
        ) as cur:
            rows = await cur.fetchall()
        return [dict(r) for r in rows]

    async def get_flip_summary(self) -> dict[str, Any]:
        now = int(time.time())
        day_ago = now - 86400
        week_ago = now - 7 * 86400
        async with self.db.conn.execute(
            """
            SELECT
                COUNT(*) AS total_flips,
                COALESCE(SUM(net_profit), 0) AS total_profit,
                COALESCE(SUM(tax_paid), 0) AS total_tax_paid,
                COALESCE(SUM(CASE WHEN closed_at >= ? THEN net_profit ELSE 0 END), 0) AS profit_24h,
                COALESCE(SUM(CASE WHEN closed_at >= ? THEN net_profit ELSE 0 END), 0) AS profit_7d,
                COALESCE(SUM(CASE WHEN net_profit > 0 THEN 1 ELSE 0 END), 0) AS winning_flips,
                COALESCE(AVG(roi_pct), 0) AS avg_roi_pct,
                COALESCE(SUM(duration_sec), 0) AS total_duration_sec
            FROM flip_history
            """,
            (day_ago, week_ago),
        ) as cur:
            row = await cur.fetchone()
        if not row:
            return {
                "total_flips": 0,
                "total_profit": 0,
                "total_tax_paid": 0,
                "profit_24h": 0,
                "profit_7d": 0,
                "win_rate_pct": 0.0,
                "avg_roi_pct": 0.0,
                "realized_gp_per_hour": 0,
            }
        total_flips = int(row["total_flips"])
        total_profit = int(row["total_profit"])
        total_dur = int(row["total_duration_sec"])
        win_rate = (int(row["winning_flips"]) / total_flips * 100.0) if total_flips > 0 else 0.0
        gp_hr = int(total_profit / (total_dur / 3600.0)) if total_dur >= 60 else total_profit
        return {
            "total_flips": total_flips,
            "total_profit": total_profit,
            "total_tax_paid": int(row["total_tax_paid"]),
            "profit_24h": int(row["profit_24h"]),
            "profit_7d": int(row["profit_7d"]),
            "win_rate_pct": round(win_rate, 1),
            "avg_roi_pct": round(float(row["avg_roi_pct"]), 2),
            "realized_gp_per_hour": gp_hr,
            "avg_hold_minutes": round((total_dur / total_flips) / 60.0, 1) if total_flips > 0 else 0.0,
        }

    async def get_journal_analytics(self) -> dict[str, Any]:
        """Build cumulative realized P&L curve, 30d daily breakdown & per-item leaderboard."""
        from datetime import datetime, timezone

        async with self.db.conn.execute(
            """
            SELECT item_id, item_name, net_profit, tax_paid, roi_pct, duration_sec, closed_at
            FROM flip_history
            ORDER BY closed_at ASC, id ASC
            """
        ) as cur:
            rows = await cur.fetchall()

        equity_curve: list[dict[str, Any]] = []
        daily_map: dict[str, dict[str, Any]] = {}
        item_map: dict[int, dict[str, Any]] = {}
        cum_profit = 0

        for r in rows:
            profit = int(r["net_profit"])
            tax = int(r["tax_paid"])
            roi = float(r["roi_pct"])
            dur = max(0, int(r["duration_sec"]))
            closed_at = int(r["closed_at"])
            iid = int(r["item_id"])
            iname = str(r["item_name"])

            cum_profit += profit
            equity_curve.append(
                {
                    "ts": closed_at,
                    "profit": profit,
                    "cumulative_profit": cum_profit,
                    "item_name": iname,
                }
            )

            day_key = datetime.fromtimestamp(closed_at, tz=timezone.utc).strftime("%Y-%m-%d")
            d = daily_map.setdefault(
                day_key,
                {"date": day_key, "flips": 0, "wins": 0, "net_profit": 0, "tax_paid": 0},
            )
            d["flips"] += 1
            if profit > 0:
                d["wins"] += 1
            d["net_profit"] += profit
            d["tax_paid"] += tax

            it = item_map.setdefault(
                iid,
                {
                    "item_id": iid,
                    "item_name": iname,
                    "flips": 0,
                    "wins": 0,
                    "total_profit": 0,
                    "roi_sum": 0.0,
                    "dur_sum": 0,
                },
            )
            it["flips"] += 1
            if profit > 0:
                it["wins"] += 1
            it["total_profit"] += profit
            it["roi_sum"] += roi
            it["dur_sum"] += dur

        daily_pnl = sorted(daily_map.values(), key=lambda x: x["date"])[-30:]

        leaderboard = []
        for it in item_map.values():
            flips = it["flips"]
            dur_hrs = it["dur_sum"] / 3600.0
            leaderboard.append(
                {
                    "item_id": it["item_id"],
                    "item_name": it["item_name"],
                    "flips": flips,
                    "win_rate_pct": round((it["wins"] / flips) * 100.0, 1) if flips else 0.0,
                    "total_profit": it["total_profit"],
                    "avg_roi_pct": round(it["roi_sum"] / flips, 2) if flips else 0.0,
                    "avg_hold_minutes": round((it["dur_sum"] / flips) / 60.0, 1) if flips else 0.0,
                    "gp_per_hour": int(it["total_profit"] / dur_hrs) if dur_hrs >= 0.02 else it["total_profit"],
                }
            )

        top_winners = sorted(leaderboard, key=lambda x: x["total_profit"], reverse=True)[:10]
        worst_items = [x for x in sorted(leaderboard, key=lambda x: x["total_profit"]) if x["total_profit"] < 0][:5]

        return {
            "equity_curve": equity_curve[-200:],
            "daily_pnl": daily_pnl,
            "top_winners": top_winners,
            "worst_items": worst_items,
        }

    async def record_buy_limit_usage(self, item_id: int, item_name: str, qty: int, buy_limit: int) -> None:
        """Track OSRS 4-hour GE buy-limit window per item."""
        now = int(time.time())
        async with self.db.write_lock:
            async with self.db.conn.execute(
                "SELECT quantity_bought, window_start, window_reset_at FROM buy_limits WHERE item_id = ?",
                (item_id,),
            ) as cur:
                existing = await cur.fetchone()

            if existing and int(existing["window_reset_at"]) > now:
                new_qty = int(existing["quantity_bought"]) + qty
                window_start = int(existing["window_start"])
                window_reset = int(existing["window_reset_at"])
            else:
                new_qty = qty
                window_start = now
                window_reset = now + 4 * 3600  # 4-hour OSRS buy limit timer

            await self.db.conn.execute(
                """
                INSERT INTO buy_limits (item_id, item_name, quantity_bought, buy_limit, window_start, window_reset_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id) DO UPDATE SET
                    item_name = excluded.item_name,
                    quantity_bought = excluded.quantity_bought,
                    buy_limit = excluded.buy_limit,
                    window_start = excluded.window_start,
                    window_reset_at = excluded.window_reset_at
                """,
                (item_id, item_name, new_qty, buy_limit, window_start, window_reset),
            )
            await self.db.conn.commit()

    async def get_active_buy_limits(self) -> list[dict[str, Any]]:
        now = int(time.time())
        async with self.db.conn.execute(
            "SELECT * FROM buy_limits WHERE window_reset_at > ? ORDER BY window_reset_at ASC",
            (now,),
        ) as cur:
            rows = await cur.fetchall()
        results = []
        for r in rows:
            d = dict(r)
            d["seconds_remaining"] = max(0, int(d["window_reset_at"]) - now)
            d["remaining_qty"] = max(0, int(d["buy_limit"]) - int(d["quantity_bought"])) if d["buy_limit"] > 0 else None
            results.append(d)
        return results

    # ------------------------------------------------------------------
    # Alerts
    # ------------------------------------------------------------------
    async def log_alert(
        self,
        alert_type: str,
        title: str,
        message: str,
        severity: str = "info",
        item_id: Optional[int] = None,
        item_name: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
        discord_sent: bool = False,
    ) -> dict[str, Any]:
        now = int(time.time())
        meta_str = json.dumps(metadata or {})
        async with self.db.write_lock:
            cur = await self.db.conn.execute(
                """
                INSERT INTO alert_log (
                    alert_type, item_id, item_name, title, message, severity,
                    metadata_json, discord_sent, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    alert_type,
                    item_id,
                    item_name,
                    title,
                    message,
                    severity,
                    meta_str,
                    1 if discord_sent else 0,
                    now,
                ),
            )
            await self.db.conn.commit()
            alert_id = int(cur.lastrowid or 0)
        return {
            "id": alert_id,
            "alert_type": alert_type,
            "item_id": item_id,
            "item_name": item_name,
            "title": title,
            "message": message,
            "severity": severity,
            "metadata": metadata or {},
            "discord_sent": discord_sent,
            "created_at": now,
        }

    async def get_recent_alerts(self, limit: int = 50) -> list[dict[str, Any]]:
        async with self.db.conn.execute(
            "SELECT * FROM alert_log ORDER BY created_at DESC LIMIT ?", (limit,)
        ) as cur:
            rows = await cur.fetchall()
        results = []
        for r in rows:
            d = dict(r)
            try:
                d["metadata"] = json.loads(d.pop("metadata_json", "{}") or "{}")
            except json.JSONDecodeError:
                d["metadata"] = {}
            d["discord_sent"] = bool(d["discord_sent"])
            results.append(d)
        return results

    # ------------------------------------------------------------------
    # Daily 24h Rollup & 30-Day Seasonality Queries
    # ------------------------------------------------------------------
    async def rollup_candles_24h(self) -> int:
        """Roll up completed UTC days from candles_1h into permanent candles_24h."""
        today_start = (int(time.time()) // 86400) * 86400
        async with self.db.write_lock:
            cur = await self.db.conn.execute(
                """
                INSERT INTO candles_24h (item_id, ts, avg_high, avg_low, high_vol, low_vol)
                SELECT
                    item_id,
                    (ts / 86400) * 86400 AS day_ts,
                    CAST(ROUND(AVG(avg_high)) AS INTEGER) AS avg_high,
                    CAST(ROUND(AVG(avg_low)) AS INTEGER) AS avg_low,
                    SUM(high_vol) AS high_vol,
                    SUM(low_vol) AS low_vol
                FROM candles_1h
                WHERE ts < ?
                GROUP BY item_id, day_ts
                ON CONFLICT(item_id, ts) DO UPDATE SET
                    avg_high = excluded.avg_high,
                    avg_low = excluded.avg_low,
                    high_vol = excluded.high_vol,
                    low_vol = excluded.low_vol
                """,
                (today_start,),
            )
            await self.db.conn.commit()
            return cur.rowcount or 0

    async def compute_30d_hourly_diurnal(self) -> dict[int, dict[int, tuple[float, float, float, float]]]:
        """Compute 30-day hour-of-day UTC diurnal profiles per item directly in SQLite.

        Returns:
            item_id -> {utc_hour (0..23): (mid_bias_pct, low_bias_pct, high_bias_pct, vol_ratio)}
            where biases are % deviation relative to the item's 24h mean mid price, and
            vol_ratio is that hour's average total volume divided by the item's 24h average hourly volume.
        """
        since_ts = int(time.time()) - 30 * 86400
        async with self.db.conn.execute(
            """
            SELECT
                item_id,
                (ts / 3600) % 24 AS hr,
                AVG(COALESCE((avg_high + avg_low) / 2.0, avg_high, avg_low)) AS avg_mid,
                AVG(COALESCE(avg_low, avg_high)) AS avg_low,
                AVG(COALESCE(avg_high, avg_low)) AS avg_high,
                AVG(COALESCE(high_vol, 0) + COALESCE(low_vol, 0)) AS avg_vol,
                COUNT(*) AS cnt
            FROM candles_1h
            WHERE ts >= ? AND (avg_high IS NOT NULL OR avg_low IS NOT NULL)
            GROUP BY item_id, hr
            HAVING cnt >= 3
            """,
            (since_ts,),
        ) as cur:
            rows = await cur.fetchall()

        per_item: dict[int, dict[int, tuple[float, float, float, float]]] = {}
        for r in rows:
            if r[2] is None or float(r[2]) <= 0:
                continue
            mid = float(r[2])
            lo = float(r[3]) if r[3] is not None and float(r[3]) > 0 else mid
            hi = float(r[4]) if r[4] is not None and float(r[4]) > 0 else mid
            vol = float(r[5]) if r[5] is not None and float(r[5]) > 0 else 0.0
            per_item.setdefault(int(r[0]), {})[int(r[1])] = (mid, lo, hi, vol)

        profiles: dict[int, dict[int, tuple[float, float, float, float]]] = {}
        for item_id, hr_map in per_item.items():
            if len(hr_map) < 6:
                continue
            overall_mid = sum(v[0] for v in hr_map.values()) / len(hr_map)
            if overall_mid <= 0:
                continue
            overall_vol = sum(v[3] for v in hr_map.values()) / len(hr_map)
            profiles[item_id] = {
                hr: (
                    ((vals[0] - overall_mid) / overall_mid) * 100.0,
                    ((vals[1] - overall_mid) / overall_mid) * 100.0,
                    ((vals[2] - overall_mid) / overall_mid) * 100.0,
                    (vals[3] / overall_vol) if overall_vol > 0 else 1.0,
                )
                for hr, vals in hr_map.items()
            }
        return profiles

    async def compute_30d_hour_seasonality(self) -> dict[int, dict[int, float]]:
        """Compute multi-week hour-of-day price bias (%) per item directly in SQLite."""
        diurnal = await self.compute_30d_hourly_diurnal()
        return {
            item_id: {hr: vals[0] for hr, vals in hr_map.items()}
            for item_id, hr_map in diurnal.items()
        }

    # ------------------------------------------------------------------
    # Overnight Sleep Picks (Lightweight Per-Night Plan)
    # ------------------------------------------------------------------
    async def get_overnight_picks(self) -> list[dict[str, Any]]:
        async with self.db.conn.execute(
            "SELECT * FROM overnight_picks ORDER BY added_at ASC"
        ) as cur:
            rows = await cur.fetchall()
        return [dict(r) for r in rows]

    async def upsert_overnight_pick(
        self,
        item_id: int,
        item_name: str,
        tier: str,
        buy_price: int,
        sell_price: int,
        quantity: int,
        best_sell_hour_local: Optional[int] = None,
    ) -> dict[str, Any]:
        now = int(time.time())
        clean_tier = tier if tier in ("safe", "balanced", "bold") else "balanced"
        async with self.db.write_lock:
            await self.db.conn.execute(
                """
                INSERT INTO overnight_picks (
                    item_id, item_name, tier, buy_price, sell_price, quantity, best_sell_hour_local, added_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id) DO UPDATE SET
                    item_name = excluded.item_name,
                    tier = excluded.tier,
                    buy_price = excluded.buy_price,
                    sell_price = excluded.sell_price,
                    quantity = excluded.quantity,
                    best_sell_hour_local = excluded.best_sell_hour_local,
                    added_at = excluded.added_at
                """,
                (
                    int(item_id),
                    item_name,
                    clean_tier,
                    int(buy_price),
                    int(sell_price),
                    int(quantity),
                    int(best_sell_hour_local) if best_sell_hour_local is not None else None,
                    now,
                ),
            )
            await self.db.conn.commit()
        async with self.db.conn.execute(
            "SELECT * FROM overnight_picks WHERE item_id = ?", (int(item_id),)
        ) as cur:
            row = await cur.fetchone()
        return dict(row) if row else {}

    async def delete_overnight_pick(self, item_id: int) -> bool:
        async with self.db.write_lock:
            cur = await self.db.conn.execute(
                "DELETE FROM overnight_picks WHERE item_id = ?", (int(item_id),)
            )
            await self.db.conn.commit()
            return (cur.rowcount or 0) > 0

    async def clear_overnight_picks(self) -> int:
        async with self.db.write_lock:
            cur = await self.db.conn.execute("DELETE FROM overnight_picks")
            await self.db.conn.commit()
            return int(cur.rowcount or 0)

    # ------------------------------------------------------------------
    # Personal Watchlist & Custom Price/Margin Alerts
    # ------------------------------------------------------------------
    async def get_watchlist(self) -> list[dict[str, Any]]:
        async with self.db.conn.execute(
            "SELECT * FROM watchlist ORDER BY updated_at DESC"
        ) as cur:
            rows = await cur.fetchall()
        results = []
        for r in rows:
            d = dict(r)
            d["discord_notify"] = bool(d["discord_notify"])
            results.append(d)
        return results

    async def upsert_watchlist_item(
        self,
        item_id: int,
        item_name: str,
        buy_below: Optional[int] = None,
        sell_above: Optional[int] = None,
        min_net_margin: Optional[int] = None,
        discord_notify: bool = True,
        notes: str = "",
    ) -> dict[str, Any]:
        now = int(time.time())
        async with self.db.write_lock:
            await self.db.conn.execute(
                """
                INSERT INTO watchlist (
                    item_id, item_name, buy_below, sell_above, min_net_margin,
                    discord_notify, notes, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(item_id) DO UPDATE SET
                    item_name = excluded.item_name,
                    buy_below = excluded.buy_below,
                    sell_above = excluded.sell_above,
                    min_net_margin = excluded.min_net_margin,
                    discord_notify = excluded.discord_notify,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at
                """,
                (
                    item_id,
                    item_name,
                    buy_below,
                    sell_above,
                    min_net_margin,
                    1 if discord_notify else 0,
                    notes,
                    now,
                    now,
                ),
            )
            await self.db.conn.commit()
        async with self.db.conn.execute("SELECT * FROM watchlist WHERE item_id = ?", (item_id,)) as cur:
            row = await cur.fetchone()
        assert row is not None
        d = dict(row)
        d["discord_notify"] = bool(d["discord_notify"])
        return d

    async def delete_watchlist_item(self, item_id: int) -> bool:
        async with self.db.write_lock:
            cur = await self.db.conn.execute("DELETE FROM watchlist WHERE item_id = ?", (item_id,))
            await self.db.conn.commit()
            return (cur.rowcount or 0) > 0

    # ------------------------------------------------------------------
    # System & Data Health Diagnostics + Maintenance
    # ------------------------------------------------------------------

    async def get_system_db_stats(self, lookback_days: int = 30) -> dict[str, Any]:
        """Collect dataset coverage, row/bucket counts, alert counts & meta timestamps."""
        now = int(time.time())
        day_ago = now - 86400

        async def _table_stats(table: str) -> dict[str, Any]:
            async with self.db.conn.execute(
                f"SELECT COUNT(DISTINCT ts) AS buckets, COUNT(*) AS rows, MIN(ts) AS oldest_ts, MAX(ts) AS newest_ts FROM {table}"
            ) as cur:
                r = await cur.fetchone()
            return {
                "buckets": int(r["buckets"] or 0) if r else 0,
                "rows": int(r["rows"] or 0) if r else 0,
                "oldest_ts": int(r["oldest_ts"]) if (r and r["oldest_ts"] is not None) else None,
                "newest_ts": int(r["newest_ts"]) if (r and r["newest_ts"] is not None) else None,
            }

        c5 = await _table_stats("candles_5m")
        c1 = await _table_stats("candles_1h")
        c24 = await _table_stats("candles_24h")

        # Exact 30-day hourly gap calculation
        latest_closed_1h = (now // 3600) * 3600 - 3600
        expected_1h_30d = lookback_days * 24
        cutoff_30d = latest_closed_1h - (expected_1h_30d - 1) * 3600
        existing_1h_30d = await self.get_existing_bucket_timestamps("candles_1h", cutoff_30d)
        present_1h_30d = sum(1 for i in range(expected_1h_30d) if (latest_closed_1h - i * 3600) in existing_1h_30d)
        missing_1h_30d = max(0, expected_1h_30d - present_1h_30d)
        coverage_30d_pct = round((present_1h_30d / expected_1h_30d) * 100.0, 1) if expected_1h_30d > 0 else 0.0

        # 24h alert breakdown
        async with self.db.conn.execute(
            "SELECT alert_type, COUNT(*) AS cnt FROM alert_log WHERE created_at >= ? GROUP BY alert_type",
            (day_ago,),
        ) as cur:
            alert_rows = await cur.fetchall()
        alerts_by_type = {str(r["alert_type"]): int(r["cnt"]) for r in alert_rows}
        alerts_24h_total = sum(alerts_by_type.values())

        async with self.db.conn.execute("SELECT COUNT(*) FROM watchlist") as cur:
            watchlist_count = int((await cur.fetchone())[0])
        async with self.db.conn.execute("SELECT COUNT(*) FROM active_slots") as cur:
            active_slots_count = int((await cur.fetchone())[0])
        async with self.db.conn.execute("SELECT COUNT(*) FROM flip_history") as cur:
            journal_flips_count = int((await cur.fetchone())[0])

        last_dink_raw = await self.get_meta("last_dink_webhook_ts")
        dink_count_raw = await self.get_meta("dink_events_total")
        last_mapping_raw = await self.get_meta("last_mapping_fetch")

        return {
            "candles_5m": c5,
            "candles_1h": c1,
            "candles_24h": c24,
            "expected_1h_30d": expected_1h_30d,
            "present_1h_30d": present_1h_30d,
            "missing_1h_30d": missing_1h_30d,
            "coverage_30d_pct": coverage_30d_pct,
            "alerts_24h_total": alerts_24h_total,
            "alerts_24h_by_type": alerts_by_type,
            "watchlist_count": watchlist_count,
            "active_slots_count": active_slots_count,
            "journal_flips_count": journal_flips_count,
            "last_dink_ts": int(last_dink_raw) if last_dink_raw and last_dink_raw.isdigit() else None,
            "dink_events_total": int(dink_count_raw) if dink_count_raw and dink_count_raw.isdigit() else 0,
            "last_mapping_fetch": int(last_mapping_raw) if last_mapping_raw and last_mapping_raw.isdigit() else None,
        }

    async def run_wal_checkpoint(self) -> dict[str, Any]:
        """Flush SQLite WAL journal cleanly back into the main DB file."""
        async with self.db.write_lock:
            async with self.db.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)") as cur:
                row = await cur.fetchone()
            await self.db.conn.commit()
        if not row:
            return {"busy": 0, "log_frames": 0, "checkpointed_frames": 0}
        return {
            "busy": int(row[0]),
            "log_frames": int(row[1]),
            "checkpointed_frames": int(row[2]),
        }

    async def create_online_backup(self, backup_dir: Any, keep_last: int = 14) -> dict[str, Any]:
        """Create a consistent hot SQLite backup via SQLite's online backup API (cross-platform)."""
        from datetime import datetime, timezone
        from pathlib import Path
        import aiosqlite

        dest_dir = Path(backup_dir)
        dest_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        dest_file = dest_dir / f"osrs_terminal_{stamp}.db"

        t0 = time.perf_counter()
        async with aiosqlite.connect(str(dest_file)) as target_conn:
            await self.db.conn.backup(target_conn)
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)

        # Prune oldest backups beyond retention limit
        existing = sorted(
            [p for p in dest_dir.iterdir() if p.is_file() and p.name.startswith("osrs_terminal_") and p.suffix == ".db"],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        pruned = 0
        for old in existing[keep_last:]:
            try:
                old.unlink()
                pruned += 1
            except OSError:
                pass

        size_mb = round(dest_file.stat().st_size / (1024 * 1024), 2) if dest_file.exists() else 0.0
        return {
            "filename": dest_file.name,
            "size_mb": size_mb,
            "elapsed_ms": elapsed_ms,
            "pruned": pruned,
            "total_backups": min(len(existing), keep_last),
        }

    # ------------------------------------------------------------------
    # Live Out-of-Sample ML Prediction Accuracy Tracking
    # ------------------------------------------------------------------
    async def log_ml_snapshots(self, state: Any, ml_predictor: Any, max_items: int = 50) -> int:
        """Record hourly out-of-sample snapshots of top liquid ML predictions for live grading."""
        if not ml_predictor or not ml_predictor.loaded or not ml_predictor.predictions:
            return 0
        now = int(time.time())
        # Bucket to current hour so restarts never duplicate the same hour's snapshot
        snap_ts = (now // 3600) * 3600
        async with self.db.conn.execute(
            "SELECT COUNT(*) FROM ml_prediction_log WHERE snapshot_ts = ?", (snap_ts,)
        ) as cur:
            already = int((await cur.fetchone())[0])
        if already >= 10:
            return 0

        # Pick top liquid items with real volume (sorted by conviction + liquidity)
        candidates: list[tuple[float, Any, Any]] = []
        for item_id, pred in ml_predictor.predictions.items():
            m = state.metrics.get(item_id)
            if not m or not m.low or not m.high or m.low <= 0 or m.high <= 0:
                continue
            if m.vol_1h < 5 or m.vol_24h < 40 or m.safety_score < 45:
                continue
            if "STALE_QUOTE" in m.manipulation_flags or "QUEUE_LOCKED" in m.manipulation_flags:
                continue
            score = pred.prob_12h_win * 0.55 + pred.prob_4h_win * 0.45
            candidates.append((score, m, pred))

        if not candidates:
            return 0
        candidates.sort(key=lambda x: x[0], reverse=True)
        # Keep top half high-conviction + stratified sample across middle so calibration is honest
        picked = candidates[: max(20, max_items // 2)]
        rest = candidates[len(picked) :]
        if rest:
            step = max(1, len(rest) // max(1, max_items - len(picked)))
            picked.extend(rest[::step][: max_items - len(picked)])

        rows = [
            (
                snap_ts,
                int(m.id),
                str(m.name),
                int(m.suggested_buy or m.low),
                int(m.suggested_sell or m.high),
                1 if m.is_tax_exempt else 0,
                round(pred.prob_4h_pct if hasattr(pred, "prob_4h_pct") else pred.prob_4h_win * 100.0, 2),
                round(pred.prob_12h_pct if hasattr(pred, "prob_12h_pct") else pred.prob_12h_win * 100.0, 2),
                round(pred.pred_4h_roi_pct, 3),
                round(pred.pred_12h_roi_pct, 3),
                pred.target_4h_price,
                pred.target_12h_price,
                round(pred.prob_30m_win * 100.0, 2) if pred.prob_30m_win is not None else None,
                round(pred.pred_30m_roi_pct, 3) if pred.pred_30m_roi_pct is not None else None,
            )
            for _, m, pred in picked
        ]
        async with self.db.write_lock:
            await self.db.conn.executemany(
                """
                INSERT OR IGNORE INTO ml_prediction_log (
                    snapshot_ts, item_id, item_name, entry_low, entry_high, is_tax_exempt,
                    prob_4h_pct, prob_12h_pct, pred_4h_roi_pct, pred_12h_roi_pct,
                    target_4h_price, target_12h_price, prob_30m_pct, pred_30m_roi_pct
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
            await self.db.conn.commit()
        return len(rows)

    async def grade_ml_snapshots(self) -> dict[str, int]:
        """Grade matured 30m, 4h, and 12h ML snapshots against realized post-2%-tax GE candle prices."""
        import numpy as np
        from app.engine.tax import calculate_ge_tax

        now = int(time.time())
        graded_30m = 0
        graded_4h = 0
        graded_12h = 0

        # 0. Grade 30m horizon (>= 35m matured against candles_5m!)
        cutoff_30m = now - 35 * 60
        async with self.db.conn.execute(
            """
            SELECT id, snapshot_ts, item_id, entry_low, is_tax_exempt
            FROM ml_prediction_log
            WHERE graded_30m_at IS NULL AND prob_30m_pct IS NOT NULL AND snapshot_ts <= ?
            ORDER BY snapshot_ts ASC
            LIMIT 400
            """,
            (cutoff_30m,),
        ) as cur:
            due_30m = await cur.fetchall()

        updates_30m: list[tuple[Any, ...]] = []
        for r in due_30m:
            snap_ts = int(r["snapshot_ts"])
            iid = int(r["item_id"])
            entry = max(1, int(r["entry_low"]))
            exempt = bool(r["is_tax_exempt"])
            async with self.db.conn.execute(
                """
                SELECT avg_high, high_vol, low_vol
                FROM candles_5m
                WHERE item_id = ? AND ts >= ? AND ts <= ? AND avg_high IS NOT NULL
                """,
                (iid, snap_ts + 300, snap_ts + 30 * 60),
            ) as ccur:
                crows = await ccur.fetchall()
            if not crows:
                if now - snap_ts > 12 * 3600:
                    updates_30m.append((None, None, None, now, int(r["id"])))
                continue
            highs = [int(c["avg_high"]) for c in crows]
            tot_hvol = sum(int(c["high_vol"] or 0) for c in crows)
            tot_lvol = sum(int(c["low_vol"] or 0) for c in crows)
            two_sided = tot_hvol >= 2 and tot_lvol >= 2
            realized_sell = int(round(float(np.percentile(highs, 60)) * 0.999)) if two_sided else entry
            tax = calculate_ge_tax(realized_sell, exempt=exempt)
            roi_pct = max(-15.0, min(20.0, (realized_sell - entry - tax) / float(entry) * 100.0))
            won = 1 if (two_sided and roi_pct >= 0.25) else 0
            updates_30m.append((realized_sell, round(roi_pct, 2), won, now, int(r["id"])))
            graded_30m += 1

        if updates_30m:
            async with self.db.write_lock:
                await self.db.conn.executemany(
                    """
                    UPDATE ml_prediction_log
                    SET actual_30m_high = ?, actual_30m_roi_pct = ?, won_30m = ?, graded_30m_at = ?
                    WHERE id = ?
                    """,
                    updates_30m,
                )
                await self.db.conn.commit()

        # 1. Grade 4h horizon (>= 4.5h matured so all 4 hourly buckets are closed)
        cutoff_4h = now - int(4.5 * 3600)
        async with self.db.conn.execute(
            """
            SELECT id, snapshot_ts, item_id, entry_low, is_tax_exempt
            FROM ml_prediction_log
            WHERE graded_4h_at IS NULL AND snapshot_ts <= ?
            ORDER BY snapshot_ts ASC
            LIMIT 400
            """,
            (cutoff_4h,),
        ) as cur:
            due_4h = await cur.fetchall()

        updates_4h: list[tuple[Any, ...]] = []
        for r in due_4h:
            snap_ts = int(r["snapshot_ts"])
            iid = int(r["item_id"])
            entry = max(1, int(r["entry_low"]))
            exempt = bool(r["is_tax_exempt"])
            async with self.db.conn.execute(
                """
                SELECT avg_high, high_vol
                FROM candles_1h
                WHERE item_id = ? AND ts >= ? AND ts <= ? AND avg_high IS NOT NULL
                """,
                (iid, snap_ts + 3600, snap_ts + 4 * 3600),
            ) as ccur:
                crows = await ccur.fetchall()
            if not crows:
                if now - snap_ts > 48 * 3600:
                    updates_4h.append((None, None, None, now, int(r["id"])))
                continue
            highs = [int(c["avg_high"]) for c in crows]
            tot_hvol = sum(int(c["high_vol"] or 0) for c in crows)
            realized_sell = int(round(float(np.percentile(highs, 75)) * 0.998)) if tot_hvol >= 2 else entry
            tax = calculate_ge_tax(realized_sell, exempt=exempt)
            roi_pct = max(-25.0, min(40.0, (realized_sell - entry - tax) / float(entry) * 100.0))
            won = 1 if roi_pct >= 0.5 else 0
            updates_4h.append((realized_sell, round(roi_pct, 2), won, now, int(r["id"])))
            graded_4h += 1

        if updates_4h:
            async with self.db.write_lock:
                await self.db.conn.executemany(
                    """
                    UPDATE ml_prediction_log
                    SET actual_4h_high = ?, actual_4h_roi_pct = ?, won_4h = ?, graded_4h_at = ?
                    WHERE id = ?
                    """,
                    updates_4h,
                )
                await self.db.conn.commit()

        # 2. Grade 12h horizon (>= 12.5h matured)
        cutoff_12h = now - int(12.5 * 3600)
        async with self.db.conn.execute(
            """
            SELECT id, snapshot_ts, item_id, entry_low, is_tax_exempt
            FROM ml_prediction_log
            WHERE graded_12h_at IS NULL AND snapshot_ts <= ?
            ORDER BY snapshot_ts ASC
            LIMIT 400
            """,
            (cutoff_12h,),
        ) as cur:
            due_12h = await cur.fetchall()

        updates_12h: list[tuple[Any, ...]] = []
        for r in due_12h:
            snap_ts = int(r["snapshot_ts"])
            iid = int(r["item_id"])
            entry = max(1, int(r["entry_low"]))
            exempt = bool(r["is_tax_exempt"])
            async with self.db.conn.execute(
                """
                SELECT avg_high, high_vol
                FROM candles_1h
                WHERE item_id = ? AND ts >= ? AND ts <= ? AND avg_high IS NOT NULL
                """,
                (iid, snap_ts + 2 * 3600, snap_ts + 12 * 3600),
            ) as ccur:
                crows = await ccur.fetchall()
            if not crows:
                if now - snap_ts > 48 * 3600:
                    updates_12h.append((None, None, None, now, int(r["id"])))
                continue
            highs = [int(c["avg_high"]) for c in crows]
            tot_hvol = sum(int(c["high_vol"] or 0) for c in crows)
            realized_sell = int(round(float(np.percentile(highs, 75)) * 0.998)) if tot_hvol >= 4 else entry
            tax = calculate_ge_tax(realized_sell, exempt=exempt)
            roi_pct = max(-25.0, min(50.0, (realized_sell - entry - tax) / float(entry) * 100.0))
            won = 1 if roi_pct >= 1.2 else 0
            updates_12h.append((realized_sell, round(roi_pct, 2), won, now, int(r["id"])))
            graded_12h += 1

        if updates_12h:
            async with self.db.write_lock:
                await self.db.conn.executemany(
                    """
                    UPDATE ml_prediction_log
                    SET actual_12h_high = ?, actual_12h_roi_pct = ?, won_12h = ?, graded_12h_at = ?
                    WHERE id = ?
                    """,
                    updates_12h,
                )
                await self.db.conn.commit()

        return {"graded_30m": graded_30m, "graded_4h": graded_4h, "graded_12h": graded_12h}

    async def get_ml_live_accuracy(self, days: int = 14) -> dict[str, Any]:
        """Aggregate live out-of-sample ML hit rates and recent graded predictions."""
        since_ts = int(time.time()) - days * 86400
        async with self.db.conn.execute(
            "SELECT COUNT(*), MIN(snapshot_ts), MAX(snapshot_ts) FROM ml_prediction_log WHERE snapshot_ts >= ?",
            (since_ts,),
        ) as cur:
            tot_row = await cur.fetchone()
        total_logged = int(tot_row[0] or 0)
        first_ts = int(tot_row[1]) if tot_row and tot_row[1] is not None else None
        last_ts = int(tot_row[2]) if tot_row and tot_row[2] is not None else None

        async with self.db.conn.execute(
            """
            SELECT
                COUNT(*) AS cnt,
                AVG(won_30m) AS win_rate,
                AVG(actual_30m_roi_pct) AS avg_roi,
                SUM(CASE WHEN prob_30m_pct >= 60 THEN 1 ELSE 0 END) AS hi_cnt,
                AVG(CASE WHEN prob_30m_pct >= 60 THEN won_30m END) AS hi_win_rate,
                AVG(CASE WHEN prob_30m_pct >= 60 THEN actual_30m_roi_pct END) AS hi_avg_roi
            FROM ml_prediction_log
            WHERE snapshot_ts >= ? AND won_30m IS NOT NULL
            """,
            (since_ts,),
        ) as cur:
            r30 = await cur.fetchone()

        async with self.db.conn.execute(
            """
            SELECT
                COUNT(*) AS cnt,
                AVG(won_4h) AS win_rate,
                AVG(actual_4h_roi_pct) AS avg_roi,
                SUM(CASE WHEN prob_4h_pct >= 60 THEN 1 ELSE 0 END) AS hi_cnt,
                AVG(CASE WHEN prob_4h_pct >= 60 THEN won_4h END) AS hi_win_rate,
                AVG(CASE WHEN prob_4h_pct >= 60 THEN actual_4h_roi_pct END) AS hi_avg_roi
            FROM ml_prediction_log
            WHERE snapshot_ts >= ? AND won_4h IS NOT NULL
            """,
            (since_ts,),
        ) as cur:
            r4 = await cur.fetchone()

        async with self.db.conn.execute(
            """
            SELECT
                COUNT(*) AS cnt,
                AVG(won_12h) AS win_rate,
                AVG(actual_12h_roi_pct) AS avg_roi,
                SUM(CASE WHEN prob_12h_pct >= 60 THEN 1 ELSE 0 END) AS hi_cnt,
                AVG(CASE WHEN prob_12h_pct >= 60 THEN won_12h END) AS hi_win_rate,
                AVG(CASE WHEN prob_12h_pct >= 60 THEN actual_12h_roi_pct END) AS hi_avg_roi
            FROM ml_prediction_log
            WHERE snapshot_ts >= ? AND won_12h IS NOT NULL
            """,
            (since_ts,),
        ) as cur:
            r12 = await cur.fetchone()

        async with self.db.conn.execute(
            """
            SELECT
                snapshot_ts, item_id, item_name, entry_low,
                prob_4h_pct, pred_4h_roi_pct, actual_4h_high, actual_4h_roi_pct, won_4h,
                prob_12h_pct, pred_12h_roi_pct, actual_12h_high, actual_12h_roi_pct, won_12h
            FROM ml_prediction_log
            WHERE snapshot_ts >= ? AND (won_4h IS NOT NULL OR won_12h IS NOT NULL)
            ORDER BY COALESCE(graded_12h_at, graded_4h_at) DESC, prob_12h_pct DESC
            LIMIT 12
            """,
            (since_ts,),
        ) as cur:
            recent_rows = await cur.fetchall()

        return {
            "window_days": days,
            "total_logged": total_logged,
            "first_snapshot_ts": first_ts,
            "last_snapshot_ts": last_ts,
            "horizon_30m": {
                "graded_count": int(r30["cnt"] or 0),
                "win_rate_pct": round(float(r30["win_rate"] or 0.0) * 100.0, 1) if r30["cnt"] else None,
                "avg_realized_roi_pct": round(float(r30["avg_roi"] or 0.0), 2) if r30["cnt"] else None,
                "high_conf_count": int(r30["hi_cnt"] or 0),
                "high_conf_win_rate_pct": round(float(r30["hi_win_rate"] or 0.0) * 100.0, 1) if r30["hi_cnt"] else None,
                "high_conf_avg_roi_pct": round(float(r30["hi_avg_roi"] or 0.0), 2) if r30["hi_cnt"] else None,
            },
            "horizon_4h": {
                "graded_count": int(r4["cnt"] or 0),
                "win_rate_pct": round(float(r4["win_rate"] or 0.0) * 100.0, 1) if r4["cnt"] else None,
                "avg_realized_roi_pct": round(float(r4["avg_roi"] or 0.0), 2) if r4["cnt"] else None,
                "high_conf_count": int(r4["hi_cnt"] or 0),
                "high_conf_win_rate_pct": round(float(r4["hi_win_rate"] or 0.0) * 100.0, 1) if r4["hi_cnt"] else None,
                "high_conf_avg_roi_pct": round(float(r4["hi_avg_roi"] or 0.0), 2) if r4["hi_cnt"] else None,
            },
            "horizon_12h": {
                "graded_count": int(r12["cnt"] or 0),
                "win_rate_pct": round(float(r12["win_rate"] or 0.0) * 100.0, 1) if r12["cnt"] else None,
                "avg_realized_roi_pct": round(float(r12["avg_roi"] or 0.0), 2) if r12["cnt"] else None,
                "high_conf_count": int(r12["hi_cnt"] or 0),
                "high_conf_win_rate_pct": round(float(r12["hi_win_rate"] or 0.0) * 100.0, 1) if r12["hi_cnt"] else None,
                "high_conf_avg_roi_pct": round(float(r12["hi_avg_roi"] or 0.0), 2) if r12["hi_cnt"] else None,
            },
            "recent": [
                {
                    "snapshot_ts": int(x["snapshot_ts"]),
                    "item_id": int(x["item_id"]),
                    "item_name": str(x["item_name"]),
                    "entry_low": int(x["entry_low"]),
                    "prob_4h_pct": float(x["prob_4h_pct"]),
                    "pred_4h_roi_pct": float(x["pred_4h_roi_pct"]),
                    "actual_4h_high": int(x["actual_4h_high"]) if x["actual_4h_high"] is not None else None,
                    "actual_4h_roi_pct": float(x["actual_4h_roi_pct"]) if x["actual_4h_roi_pct"] is not None else None,
                    "won_4h": bool(x["won_4h"]) if x["won_4h"] is not None else None,
                    "prob_12h_pct": float(x["prob_12h_pct"]),
                    "pred_12h_roi_pct": float(x["pred_12h_roi_pct"]),
                    "actual_12h_high": int(x["actual_12h_high"]) if x["actual_12h_high"] is not None else None,
                    "actual_12h_roi_pct": float(x["actual_12h_roi_pct"]) if x["actual_12h_roi_pct"] is not None else None,
                    "won_12h": bool(x["won_12h"]) if x["won_12h"] is not None else None,
                }
                for x in recent_rows
            ],
        }
