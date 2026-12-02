import { useId, useMemo, useState } from 'react';
import type { OvernightFlip, OvernightHourlyPoint, OvernightTier, SleepScheduleContext } from '../types';
import { formatGp } from '../utils/format';

function buildSmoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

/** Compact inline 24h Sleep->Day sparkline for each row in the Overnight ranked list */
export function SleepMiniSpark({
  curve,
  bestBuyHour,
  bestSellHour,
}: {
  curve: OvernightHourlyPoint[];
  bestBuyHour: number;
  bestSellHour: number;
}) {
  const uid = useId().replace(/:/g, '');
  const w = 104;
  const h = 26;
  const padX = 3;
  const padY = 4;

  const geom = useMemo(() => {
    if (!curve || curve.length < 4) return null;
    const biases = curve.map((p) => p.bias_pct);
    const minB = Math.min(...biases);
    const maxB = Math.max(...biases);
    const span = Math.max(0.4, maxB - minB);

    const stepX = (w - padX * 2) / (curve.length - 1);
    const pts = curve.map((p, idx) => ({
      x: padX + idx * stepX,
      y: padY + (1 - (p.bias_pct - minB) / span) * (h - padY * 2),
      point: p,
    }));

    const sleepIndices = curve
      .map((p, i) => (p.zone === 'sleep' ? i : -1))
      .filter((i) => i >= 0);
    const sleepX1 = sleepIndices.length > 0 ? pts[sleepIndices[0]].x : padX;
    const sleepX2 = sleepIndices.length > 0 ? pts[sleepIndices[sleepIndices.length - 1]].x : padX;

    const buyIdx = curve.findIndex((p) => p.hour === bestBuyHour);
    const sellIdx = curve.findIndex((p) => p.hour === bestSellHour);
    const lineD = buildSmoothPath(pts);
    const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${h} L ${pts[0].x.toFixed(1)} ${h} Z`;

    return {
      pts,
      lineD,
      areaD,
      sleepX1,
      sleepW: Math.max(4, sleepX2 - sleepX1),
      buyPt: buyIdx >= 0 ? pts[buyIdx] : null,
      sellPt: sellIdx >= 0 ? pts[sellIdx] : null,
    };
  }, [curve, bestBuyHour, bestSellHour]);

  if (!geom) {
    return <div className="h-[26px] w-[104px] rounded bg-white/[0.03]" />;
  }

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="overflow-visible shrink-0">
      <defs>
        <linearGradient id={`msLine-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#818cf8" />
          <stop offset="45%" stopColor="#22d3ee" />
          <stop offset="100%" stopColor="#fbbf24" />
        </linearGradient>
        <linearGradient id={`msArea-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.0" />
        </linearGradient>
      </defs>

      {/* Shaded sleep window */}
      <rect
        x={geom.sleepX1}
        y={1}
        width={geom.sleepW}
        height={h - 2}
        rx={3}
        fill="rgba(99, 102, 241, 0.16)"
      />

      {/* Area + smooth diurnal curve */}
      <path d={geom.areaD} fill={`url(#msArea-${uid})`} />
      <path
        d={geom.lineD}
        fill="none"
        stroke={`url(#msLine-${uid})`}
        strokeWidth={1.6}
        strokeLinecap="round"
      />

      {/* Buy & Peak Sell nodes */}
      {geom.buyPt && (
        <circle
          cx={geom.buyPt.x}
          cy={geom.buyPt.y}
          r={2.2}
          fill="#34d399"
          stroke="#0a0a0e"
          strokeWidth={1}
        />
      )}
      {geom.sellPt && (
        <circle
          cx={geom.sellPt.x}
          cy={geom.sellPt.y}
          r={2.8}
          fill="#fbbf24"
          stroke="#0a0a0e"
          strokeWidth={1.1}
        />
      )}
    </svg>
  );
}

/** Flagship 24-Hour Sleep-to-Day Visual Chart for the sticky Flight Plan inspector */
export function SleepFlightChart({
  flip,
  schedule,
  selectedTier,
}: {
  flip: OvernightFlip;
  schedule: SleepScheduleContext | null;
  selectedTier: OvernightTier;
}) {
  const uid = useId().replace(/:/g, '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const W = 440;
  const H = 178;
  const padL = 12;
  const padR = 54;
  const padT = 28;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const curve = flip.hourly_curve || [];
  const mlTarget12 = flip.ml?.target_12h_price ?? null;

  const geom = useMemo(() => {
    if (curve.length < 4) return null;
    const allPrices: number[] = curve.map((p) => p.est_price);
    allPrices.push(selectedTier.buy_price, selectedTier.sell_price);
    if (mlTarget12 && mlTarget12 > 0) allPrices.push(mlTarget12);

    const rawMin = Math.min(...allPrices);
    const rawMax = Math.max(...allPrices);
    const span = Math.max(2, rawMax - rawMin);
    const yMin = rawMin - span * 0.14;
    const yMax = rawMax + span * 0.16;
    const yRange = Math.max(1, yMax - yMin);

    const xAt = (idx: number) => padL + (idx / (curve.length - 1)) * plotW;
    const yAt = (price: number) => padT + (1 - (price - yMin) / yRange) * plotH;

    const pts = curve.map((p, idx) => ({
      x: xAt(idx),
      y: yAt(p.est_price),
      point: p,
    }));

    const lineD = buildSmoothPath(pts);
    const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

    const spanOfZone = (z: OvernightHourlyPoint['zone']) => {
      const idxs = curve.map((p, i) => (p.zone === z ? i : -1)).filter((i) => i >= 0);
      if (idxs.length === 0) return null;
      const x1 = xAt(idxs[0]);
      const x2 = xAt(Math.min(curve.length - 1, idxs[idxs.length - 1] + 0.65));
      return { x1, width: Math.max(8, x2 - x1), cx: (x1 + x2) / 2 };
    };

    const sleepBand = spanOfZone('sleep');
    const morningBand = spanOfZone('morning');

    const buyIdx = curve.findIndex((p) => p.hour === flip.best_buy_hour_local);
    const sellIdx = curve.findIndex((p) => p.hour === flip.best_sell_hour_local);
    const nowIdx = schedule ? curve.findIndex((p) => p.hour === schedule.local_hour) : -1;
    const nowX =
      nowIdx >= 0 && schedule
        ? Math.min(
            padL + plotW,
            xAt(nowIdx) + (schedule.local_minute / 60) * (plotW / (curve.length - 1)),
          )
        : null;

    // 4 clean tick hours across the 24h cycle (every 4h + key bed/wake anchors)
    const ticks = [0, 2, 6, 10, 14, 18, 22].filter((i) => i < curve.length).map((i) => ({
      x: xAt(i),
      label: curve[i].label,
      isBed: schedule ? curve[i].hour === schedule.bed_hour : false,
      isWake: schedule ? curve[i].hour === schedule.wake_hour : false,
    }));

    return {
      pts,
      lineD,
      areaD,
      sleepBand,
      morningBand,
      buyPt: buyIdx >= 0 ? pts[buyIdx] : null,
      sellPt: sellIdx >= 0 ? pts[sellIdx] : null,
      nowX,
      yBuy: yAt(selectedTier.buy_price),
      ySell: yAt(selectedTier.sell_price),
      yMl: mlTarget12 && mlTarget12 > 0 ? yAt(mlTarget12) : null,
      ticks,
    };
  }, [curve, selectedTier.buy_price, selectedTier.sell_price, mlTarget12, flip.best_buy_hour_local, flip.best_sell_hour_local, schedule, plotW, plotH]);

  if (!geom) {
    return (
      <div className="flex h-[178px] items-center justify-center rounded-xl border border-white/[0.06] bg-[#06070c] text-xs text-zinc-500">
        Building 24-hour Sleep-to-Day curve...
      </div>
    );
  }

  const hovered = hoverIdx !== null ? geom.pts[hoverIdx] : null;
  const sellPillX = geom.sellPt
    ? Math.max(padL + 58, Math.min(padL + plotW - 58, geom.sellPt.x))
    : padL + plotW / 2;
  const sellPillY = geom.sellPt ? Math.max(14, geom.sellPt.y - 16) : 16;

  return (
    <div className="rounded-xl border border-white/[0.07] bg-[#06070c]/90 p-2.5">
      {/* Live hover readout or legend */}
      <div className="mb-1 flex items-center justify-between gap-2 px-1 text-[10px]">
        {hovered ? (
          <div className="flex items-center gap-2 font-mono-num text-zinc-200">
            <span className="font-bold text-cyan-300">{hovered.point.label}</span>
            <span>Avg {formatGp(hovered.point.est_price)}</span>
            <span className={hovered.point.bias_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
              ({hovered.point.bias_pct >= 0 ? '+' : ''}
              {hovered.point.bias_pct.toFixed(2)}%)
            </span>
            <span className="text-zinc-500">· {Math.round(hovered.point.vol_ratio * 100)}% vol</span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-zinc-400">
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-indigo-400/70" />
              Sleep
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-amber-400/80" />
              Morning Peak
            </span>
            {mlTarget12 && (
              <span className="flex items-center gap-1 text-cyan-300/90">
                <span className="h-0.5 w-2.5 bg-cyan-400" />
                AI 12h
              </span>
            )}
          </div>
        )}
        <span className="font-mono-num text-[9.5px] text-zinc-500">
          {flip.has_diurnal_data ? '30d local curve' : '7d local curve'}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto select-none"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id={`sfLine-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#818cf8" />
            <stop offset="40%" stopColor="#38bdf8" />
            <stop offset="72%" stopColor="#fbbf24" />
            <stop offset="100%" stopColor="#a78bfa" />
          </linearGradient>
          <linearGradient id={`sfFill-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.0" />
          </linearGradient>
          <linearGradient id={`sfSleep-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#6366f1" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#6366f1" stopOpacity="0.04" />
          </linearGradient>
          <linearGradient id={`sfMorn-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Subtle horizontal baseline */}
        <line
          x1={padL}
          x2={padL + plotW}
          y1={padT + plotH}
          y2={padT + plotH}
          stroke="rgba(255,255,255,0.06)"
          strokeWidth={1}
        />

        {/* Indigo Sleep Band (Bed -> Wake) */}
        {geom.sleepBand && (
          <g>
            <rect
              x={geom.sleepBand.x1}
              y={padT - 8}
              width={geom.sleepBand.width}
              height={plotH + 8}
              rx={6}
              fill={`url(#sfSleep-${uid})`}
              stroke="rgba(129, 140, 248, 0.18)"
              strokeWidth={1}
            />
            <text
              x={geom.sleepBand.cx}
              y={padT + 3}
              textAnchor="middle"
              fill="#a5b4fc"
              fontSize={9}
              fontWeight={700}
              letterSpacing="0.06em"
            >
              SLEEP
            </text>
          </g>
        )}

        {/* Warm Amber Morning Band (Wake -> Wake + 4h) */}
        {geom.morningBand && (
          <g>
            <rect
              x={geom.morningBand.x1}
              y={padT - 8}
              width={geom.morningBand.width}
              height={plotH + 8}
              rx={6}
              fill={`url(#sfMorn-${uid})`}
            />
            <text
              x={geom.morningBand.cx}
              y={padT + 3}
              textAnchor="middle"
              fill="#fcd34d"
              fontSize={8.5}
              fontWeight={700}
              letterSpacing="0.05em"
              opacity={0.85}
            >
              MORNING
            </text>
          </g>
        )}

        {/* Selected Tier Buy & Sell dashed guide lines */}
        <line
          x1={padL}
          x2={padL + plotW}
          y1={geom.yBuy}
          y2={geom.yBuy}
          stroke="rgba(52, 211, 153, 0.35)"
          strokeWidth={1}
          strokeDasharray="3 4"
        />
        <text
          x={padL + plotW + 5}
          y={geom.yBuy + 3}
          fill="#34d399"
          fontSize={9}
          fontFamily="ui-monospace, monospace"
          fontWeight={700}
        >
          {formatGp(selectedTier.buy_price, true)}
        </text>

        <line
          x1={padL}
          x2={padL + plotW}
          y1={geom.ySell}
          y2={geom.ySell}
          stroke="rgba(251, 191, 36, 0.45)"
          strokeWidth={1}
          strokeDasharray="3 4"
        />
        <text
          x={padL + plotW + 5}
          y={geom.ySell + 3}
          fill="#fbbf24"
          fontSize={9}
          fontFamily="ui-monospace, monospace"
          fontWeight={700}
        >
          {formatGp(selectedTier.sell_price, true)}
        </text>

        {/* AI 12h target line (cyan) */}
        {geom.yMl !== null && mlTarget12 && (
          <g>
            <line
              x1={padL}
              x2={padL + plotW}
              y1={geom.yMl}
              y2={geom.yMl}
              stroke="rgba(34, 211, 238, 0.55)"
              strokeWidth={1.1}
              strokeDasharray="5 3"
            />
            {Math.abs(geom.yMl - geom.ySell) > 13 && Math.abs(geom.yMl - geom.yBuy) > 13 && (
              <text
                x={padL + plotW + 5}
                y={geom.yMl + 3}
                fill="#22d3ee"
                fontSize={8.5}
                fontFamily="ui-monospace, monospace"
                fontWeight={700}
              >
                AI {formatGp(mlTarget12, true)}
              </text>
            )}
          </g>
        )}

        {/* Current Local Time vertical indicator */}
        {geom.nowX !== null && (
          <g>
            <line
              x1={geom.nowX}
              x2={geom.nowX}
              y1={padT - 6}
              y2={padT + plotH}
              stroke="rgba(255, 255, 255, 0.28)"
              strokeWidth={1}
              strokeDasharray="2 3"
            />
            <circle cx={geom.nowX} cy={padT + plotH} r={2.2} fill="#e4e4e7" />
          </g>
        )}

        {/* Smooth Diurnal Area + Curve */}
        <path d={geom.areaD} fill={`url(#sfFill-${uid})`} />
        <path
          d={geom.lineD}
          fill="none"
          stroke={`url(#sfLine-${uid})`}
          strokeWidth={2.2}
          strokeLinecap="round"
        />

        {/* Buy Entry Node */}
        {geom.buyPt && (
          <g>
            <circle
              cx={geom.buyPt.x}
              cy={geom.buyPt.y}
              r={4.2}
              fill="#34d399"
              stroke="#06070c"
              strokeWidth={2}
            />
          </g>
        )}

        {/* Best Sell Peak Node + Frosted Pill */}
        {geom.sellPt && (
          <g>
            <circle
              cx={geom.sellPt.x}
              cy={geom.sellPt.y}
              r={7}
              fill="rgba(251, 191, 36, 0.22)"
            />
            <circle
              cx={geom.sellPt.x}
              cy={geom.sellPt.y}
              r={4.5}
              fill="#fbbf24"
              stroke="#06070c"
              strokeWidth={2}
            />
            <rect
              x={sellPillX - 52}
              y={sellPillY - 9}
              width={104}
              height={17}
              rx={8.5}
              fill="#0c101b"
              fillOpacity={0.94}
              stroke="rgba(251, 191, 36, 0.5)"
              strokeWidth={1}
            />
            <text
              x={sellPillX}
              y={sellPillY + 2.5}
              textAnchor="middle"
              fill="#fde68a"
              fontSize={9}
              fontFamily="ui-monospace, monospace"
              fontWeight={700}
            >
              Sell ~{geom.sellPt.point.label}
              {flip.diurnal_swing_pct !== 0
                ? ` (${flip.diurnal_swing_pct >= 0 ? '+' : ''}${flip.diurnal_swing_pct.toFixed(1)}%)`
                : ''}
            </text>
          </g>
        )}

        {/* Hover Crosshair Node */}
        {hovered && (
          <g>
            <line
              x1={hovered.x}
              x2={hovered.x}
              y1={padT}
              y2={padT + plotH}
              stroke="rgba(56, 189, 248, 0.35)"
              strokeWidth={1}
            />
            <circle
              cx={hovered.x}
              cy={hovered.y}
              r={4}
              fill="#38bdf8"
              stroke="#06070c"
              strokeWidth={1.8}
            />
          </g>
        )}

        {/* X-axis local hour ticks */}
        {geom.ticks.map((t, idx) => (
          <text
            key={idx}
            x={t.x}
            y={H - 8}
            textAnchor="middle"
            fill={t.isBed ? '#a5b4fc' : t.isWake ? '#fcd34d' : '#71717a'}
            fontSize={9}
            fontFamily="ui-monospace, monospace"
            fontWeight={t.isBed || t.isWake ? 700 : 500}
          >
            {t.label}
          </text>
        ))}

        {/* Invisible hover hit zones across all 24 hours */}
        {geom.pts.map((pt, idx) => {
          const sliceW = plotW / Math.max(1, geom.pts.length - 1);
          return (
            <rect
              key={idx}
              x={Math.max(padL, pt.x - sliceW / 2)}
              y={padT - 8}
              width={sliceW}
              height={plotH + 14}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(idx)}
            />
          );
        })}
      </svg>
    </div>
  );
}
