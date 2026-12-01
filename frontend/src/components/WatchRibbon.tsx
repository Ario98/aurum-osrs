import { useEffect, useRef, useState } from 'react';
import { Brain, ChevronDown, ChevronUp, Star, TrendingDown, TrendingUp, X } from 'lucide-react';
import type { WatchlistItem } from '../types';
import { formatGp, formatSignedGp, wikiIconUrl } from '../utils/format';

interface Props {
  items: WatchlistItem[];
  activeItemId: number | null;
  onOpenItem: (itemId: number) => void;
  onRemoveItem: (itemId: number) => Promise<void>;
}

function MiniSparkline({ data, positive }: { data: number[]; positive: boolean | null }) {
  if (!data || data.length < 2) return null;
  const w = 196;
  const h = 24;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1)) * w;
    const y = h - 2 - ((v - min) / span) * (h - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const stroke = positive === true ? '#34d399' : positive === false ? '#fb7185' : '#a1a1aa';
  const fill =
    positive === true
      ? 'rgba(52, 211, 153, 0.14)'
      : positive === false
        ? 'rgba(251, 113, 133, 0.14)'
        : 'rgba(161, 161, 170, 0.08)';
  const areaPath = `M 0,${h} L ${pts.join(' L ')} L ${w},${h} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-6 w-full overflow-visible" preserveAspectRatio="none">
      <path d={areaPath} fill={fill} />
      <polyline fill="none" stroke={stroke} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" points={pts.join(' ')} />
    </svg>
  );
}

/**
 * Persistent top strip of rich vertical mini-cards for watched items:
 * live 24h sparkline, ML 12h forecast pill, live green/red tick flash, and OFI flow bar.
 */
export function WatchRibbon({ items, activeItemId, onOpenItem, onRemoveItem }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [flashes, setFlashes] = useState<Record<number, 'up' | 'down'>>({});
  const prevPricesRef = useRef<Map<number, { low: number | null; high: number | null }>>(new Map());

  // Detect live Bid/Ask price ticks across 10s polls and flash cards subtly
  useEffect(() => {
    const nextFlashes: Record<number, 'up' | 'down'> = {};
    for (const w of items) {
      const prev = prevPricesRef.current.get(w.item_id);
      if (prev) {
        const prevMid = ((prev.low || 0) + (prev.high || 0)) / 2;
        const currMid = ((w.low || 0) + (w.high || 0)) / 2;
        if (prevMid > 0 && currMid > 0 && currMid !== prevMid) {
          nextFlashes[w.item_id] = currMid > prevMid ? 'up' : 'down';
        }
      }
      prevPricesRef.current.set(w.item_id, { low: w.low, high: w.high });
    }
    if (Object.keys(nextFlashes).length > 0) {
      setFlashes((curr) => ({ ...curr, ...nextFlashes }));
      const timer = window.setTimeout(() => {
        setFlashes((curr) => {
          const copy = { ...curr };
          for (const k of Object.keys(nextFlashes)) {
            delete copy[Number(k)];
          }
          return copy;
        });
      }, 950);
      return () => window.clearTimeout(timer);
    }
  }, [items]);

  return (
    <div className="border-b border-white/[0.06] bg-[#07070a]/92 backdrop-blur-md">
      <div className="mx-auto max-w-[1520px] px-4 py-2.5">
        {/* Compact Top Strip Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
            <Star className="h-3 w-3 text-amber-400 fill-amber-400/35" />
            <span>Watch Bar</span>
            <span className="rounded-md bg-white/[0.07] px-1.5 py-0.5 text-zinc-200 font-mono-num">
              {items.length}
            </span>
            {items.length === 0 && (
              <span className="normal-case tracking-normal font-normal text-[11px] text-zinc-500">
                — Click <strong className="text-amber-300 font-semibold">★ Watch</strong> on any item to pin a live card here
              </span>
            )}
            {collapsed && items.length > 0 && (
              <div className="hidden sm:flex items-center gap-1.5 ml-2 normal-case tracking-normal">
                {items.slice(0, 6).map((w) => {
                  const chg = w.price_change_1h_pct ?? 0;
                  const flash = flashes[w.item_id];
                  return (
                    <button
                      key={w.item_id}
                      type="button"
                      onClick={() => onOpenItem(w.item_id)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
                        flash === 'up'
                          ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-100'
                          : flash === 'down'
                            ? 'border-rose-400/60 bg-rose-500/20 text-rose-100'
                            : activeItemId === w.item_id
                              ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                              : 'border-white/[0.08] bg-[#0e0e13] text-zinc-300 hover:border-white/[0.2]'
                      }`}
                    >
                      {w.icon && <img src={wikiIconUrl(w.icon)} alt="" className="h-3.5 w-3.5 object-contain" />}
                      <span className="max-w-[84px] truncate">{w.item_name}</span>
                      <span
                        className={`font-mono-num text-[10px] font-bold ${
                          chg > 0.15 ? 'text-emerald-400' : chg < -0.15 ? 'text-rose-400' : 'text-zinc-500'
                        }`}
                      >
                        {chg >= 0 ? '+' : ''}
                        {chg.toFixed(1)}%
                      </span>
                    </button>
                  );
                })}
                {items.length > 6 && (
                  <span className="text-[10px] text-zinc-500">+{items.length - 6} more</span>
                )}
              </div>
            )}
          </div>

          {items.length > 0 && (
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="flex shrink-0 items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0d0d12] px-2 py-1 text-[10px] font-semibold text-zinc-400 transition hover:border-white/[0.18] hover:text-zinc-100"
              title={collapsed ? 'Expand Watch cards' : 'Collapse Watch bar'}
            >
              {collapsed ? (
                <>
                  <ChevronDown className="h-3 w-3" />
                  <span>Expand</span>
                </>
              ) : (
                <>
                  <ChevronUp className="h-3 w-3" />
                  <span>Collapse</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Horizontal Strip of Rich Vertical Mini-Cards */}
        {!collapsed && items.length > 0 && (
          <div className="mt-2.5 flex items-stretch gap-2.5 overflow-x-auto pb-1">
            {items.map((w) => {
              const isSelected = activeItemId === w.item_id;
              const chg1h = w.price_change_1h_pct ?? 0;
              const chg24h = w.price_change_24h_pct ?? 0;
              const ofi = w.ofi_1h ?? w.ofi_5m ?? 0;
              const buyFlowPct = Math.max(8, Math.min(92, Math.round(((ofi + 1) / 2) * 100)));
              const hasTrigger = w.triggered.length > 0;
              const isUp = chg1h > 0.15 || (Math.abs(chg1h) <= 0.15 && ofi > 0.25);
              const isDown = chg1h < -0.15 || (Math.abs(chg1h) <= 0.15 && ofi < -0.25);
              const flash = flashes[w.item_id];

              const spark = w.sparkline_24h || [];
              const sparkPos =
                spark.length >= 2
                  ? spark[spark.length - 1] > spark[0]
                    ? true
                    : spark[spark.length - 1] < spark[0]
                      ? false
                      : null
                  : null;

              const cardBorder =
                flash === 'up'
                  ? 'border-emerald-400/75 bg-emerald-500/[0.14] shadow-[0_0_24px_rgba(16,185,129,0.22)]'
                  : flash === 'down'
                    ? 'border-rose-400/75 bg-rose-500/[0.14] shadow-[0_0_24px_rgba(244,63,94,0.22)]'
                    : isSelected
                      ? 'border-amber-400/65 bg-amber-500/[0.09] shadow-[0_0_20px_rgba(245,158,11,0.14)]'
                      : hasTrigger
                        ? 'border-amber-500/45 bg-amber-500/[0.06] hover:border-amber-400/65'
                        : isUp
                          ? 'border-emerald-500/20 bg-[#0b0f0e] hover:border-emerald-400/45'
                          : isDown
                            ? 'border-rose-500/20 bg-[#110b0e] hover:border-rose-400/45'
                            : 'border-white/[0.08] bg-[#0c0c11] hover:border-white/[0.2]';

              const dotColor = hasTrigger
                ? 'bg-amber-400 animate-pulse'
                : isUp
                  ? 'bg-emerald-400'
                  : isDown
                    ? 'bg-rose-400'
                    : 'bg-zinc-500';

              const trendBadgeCls = isUp
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25'
                : isDown
                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/25'
                  : 'bg-white/[0.05] text-zinc-400 border-white/[0.08]';

              const mlProb = w.ml?.prob_12h_pct;
              const mlRoi = w.ml?.pred_12h_roi_pct;

              return (
                <div
                  key={w.item_id}
                  className={`group relative flex w-[236px] shrink-0 flex-col justify-between overflow-hidden rounded-xl border transition-all duration-300 ${cardBorder}`}
                >
                  {/* Unwatch × button */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(w.item_id);
                    }}
                    title={`Unwatch ${w.item_name}`}
                    className="absolute right-1.5 top-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-md text-zinc-500 opacity-50 transition hover:bg-white/[0.12] hover:text-rose-300 group-hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>

                  {/* Pure Click-to-Open Card Surface */}
                  <button
                    type="button"
                    onClick={() => onOpenItem(w.item_id)}
                    className="flex flex-1 flex-col gap-1.5 p-2.5 text-left"
                    title={`Open ${w.item_name} full chart & analytics`}
                  >
                    {/* Row 1: Dot + Icon + Name */}
                    <div className="flex items-center gap-2 pr-5 min-w-0">
                      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${dotColor}`} />
                      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#14141b]">
                        {w.icon && <img src={wikiIconUrl(w.icon)} alt="" className="h-4 w-4 object-contain" />}
                      </div>
                      <span className="truncate text-xs font-bold text-zinc-100">{w.item_name}</span>
                    </div>

                    {/* Row 2: Live Bid -> Ask & Net Margin / ROI */}
                    <div className="flex items-baseline justify-between gap-2 font-mono-num">
                      <div className="min-w-0">
                        <div className="font-sans text-[9px] uppercase tracking-wider text-zinc-500">Bid → Ask</div>
                        <div
                          className={`truncate text-[11px] font-semibold transition-colors ${
                            flash === 'up'
                              ? 'text-emerald-300'
                              : flash === 'down'
                                ? 'text-rose-300'
                                : 'text-zinc-200'
                          }`}
                        >
                          {formatGp(w.low, true)} <span className="text-zinc-600">→</span>{' '}
                          <span className="text-amber-300">{formatGp(w.high, true)}</span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div
                          className={`text-xs font-bold ${
                            w.net_margin > 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {formatSignedGp(w.net_margin, true)}
                        </div>
                        <div className="text-[10px] text-zinc-500">{w.net_roi_pct.toFixed(1)}% ROI</div>
                      </div>
                    </div>

                    {/* Row 3: 24h Micro-Sparkline */}
                    {spark.length >= 2 && (
                      <div className="pt-0.5">
                        <MiniSparkline data={spark} positive={sparkPos} />
                      </div>
                    )}

                    {/* Row 4: 1h Trend + ML 12h Signal (or Alert Hit / 24h Trend) */}
                    <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono-num">
                      <span
                        className={`inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 font-bold ${trendBadgeCls}`}
                      >
                        {isUp ? (
                          <TrendingUp className="h-2.5 w-2.5" />
                        ) : isDown ? (
                          <TrendingDown className="h-2.5 w-2.5" />
                        ) : null}
                        1h {chg1h >= 0 ? '+' : ''}
                        {chg1h.toFixed(1)}%
                      </span>

                      {hasTrigger ? (
                        <span className="rounded-md bg-amber-500/20 px-1.5 py-0.5 font-sans text-[9px] font-bold uppercase text-amber-300">
                          Alert Hit
                        </span>
                      ) : mlProb !== undefined && mlRoi !== undefined ? (
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-semibold ${
                            mlProb >= 62
                              ? 'border-cyan-400/35 bg-cyan-500/12 text-cyan-200'
                              : mlProb <= 38
                                ? 'border-rose-500/25 bg-rose-500/10 text-rose-300'
                                : 'border-white/[0.08] bg-white/[0.04] text-zinc-300'
                          }`}
                          title={`ML 12h forecast: ${mlProb.toFixed(0)}% win probability, ${mlRoi >= 0 ? '+' : ''}${mlRoi.toFixed(1)}% est. net ROI`}
                        >
                          <Brain className="h-2.5 w-2.5" />
                          {mlProb.toFixed(0)}% · {mlRoi >= 0 ? '+' : ''}
                          {mlRoi.toFixed(1)}%
                        </span>
                      ) : (
                        <span className="truncate text-zinc-500">
                          24h{' '}
                          <span
                            className={
                              chg24h > 0.2 ? 'text-emerald-400/90' : chg24h < -0.2 ? 'text-rose-400/90' : 'text-zinc-400'
                            }
                          >
                            {chg24h >= 0 ? '+' : ''}
                            {chg24h.toFixed(1)}%
                          </span>
                        </span>
                      )}
                    </div>
                  </button>

                  {/* Bottom Edge: Subtle Buy vs. Sell Flow Bar (OFI) */}
                  <div
                    className="flex h-[3px] w-full bg-rose-500/50"
                    title={`Order Flow: ${buyFlowPct}% Buy / ${100 - buyFlowPct}% Sell (OFI ${ofi >= 0 ? '+' : ''}${ofi.toFixed(2)})`}
                  >
                    <div className="h-full bg-emerald-400/85 transition-all" style={{ width: `${buyFlowPct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
