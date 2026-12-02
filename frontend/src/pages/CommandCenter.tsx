import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Brain,
  Check,
  Copy,
  Flame,
  Layers,
  Shield,
  Sparkles,
  Star,
  Zap,
} from 'lucide-react';
import { BadgePill, STRATEGY_META } from '../components/BadgePill';
import { MarketPulseStrip } from '../components/MarketPulseStrip';
import { MLSignalBadge } from '../components/MLSignalBadge';
import { VolumeIndicator } from '../components/VolumeIndicator';
import type { StrategyMode, TradeCall, TradeCallsResponse } from '../types';
import { formatGp, formatSignedGp, wikiIconUrl } from '../utils/format';

const MODE_OPTIONS: { key: StrategyMode; label: string; desc: string }[] = [
  { key: 'auto_mix', label: 'Auto-Mix', desc: 'Best blend for your bank' },
  { key: 'fast_flip', label: 'Fast Flips', desc: 'High-volume quick fills' },
  { key: 'overnight', label: 'Big Margin', desc: 'High profit / 4h limit' },
  { key: 'dump_sniper', label: 'Dump Sniper', desc: 'Crash rebounds (hourly σ)' },
  { key: 'alch_floor', label: 'Alch Floor', desc: 'Protected near High-Alch' },
];

interface Props {
  members: boolean;
  tickVersion: number;
  mode: StrategyMode;
  onChangeMode: (m: StrategyMode) => void;
  mlBoost: boolean;
  onToggleMlBoost: () => void;
  tradeData: TradeCallsResponse | null;
  starredIds: Set<number>;
  loading: boolean;
  onToggleWatch: (item: { id: number; name: string; low?: number | null }) => Promise<void>;
  onOpenChart: (itemId: number) => void;
  onOpenMlLab: () => void;
}

export function CommandCenter({
  members,
  tickVersion,
  mode,
  onChangeMode,
  mlBoost,
  onToggleMlBoost,
  tradeData,
  starredIds,
  loading,
  onToggleWatch,
  onOpenChart,
  onOpenMlLab,
}: Props) {
  const [pulseOpen, setPulseOpen] = useState(false);

  return (
    <div className="space-y-3.5">
      {/* Unified Single Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.07] bg-[#0a0a0e] p-1">
          {MODE_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onChangeMode(opt.key)}
              title={opt.desc}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                mode === opt.key
                  ? 'bg-white/[0.11] text-white shadow-xs'
                  : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              {opt.key === 'auto_mix' && <Sparkles className="h-3.5 w-3.5 text-amber-400" />}
              {opt.key === 'fast_flip' && <Zap className="h-3.5 w-3.5 text-emerald-400" />}
              {opt.key === 'overnight' && <Layers className="h-3.5 w-3.5 text-zinc-300" />}
              {opt.key === 'dump_sniper' && <Flame className="h-3.5 w-3.5 text-rose-400" />}
              {opt.key === 'alch_floor' && <Shield className="h-3.5 w-3.5 text-amber-300" />}
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {/* On-Demand Market Pulse Toggle (collapsed by default) */}
          <button
            type="button"
            onClick={() => setPulseOpen((v) => !v)}
            title="Toggle live Market Pulse (Volume Spikes, Fresh Dumps & Buying Surges)"
            className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition ${
              pulseOpen
                ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                : 'border-white/[0.08] bg-[#0a0a0e] text-zinc-400 hover:border-white/[0.18] hover:text-zinc-200'
            }`}
          >
            <Activity className="h-3.5 w-3.5 text-amber-400" />
            <span>Market Pulse</span>
          </button>

          {/* Guardrailed ML Boost Toggle */}
          {tradeData?.ml_meta?.loaded ? (
            <button
              type="button"
              onClick={onToggleMlBoost}
              title={
                tradeData.ml_meta.validated
                  ? 'Toggle ML ranking boost (validated out-of-sample)'
                  : 'ML model is in advisory-only mode (did not clear walk-forward gate)'
              }
              className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                tradeData.ml_meta.boost_active
                  ? 'border-cyan-500/35 bg-cyan-500/12 text-cyan-200'
                  : 'border-white/[0.08] bg-[#0a0a0e] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Brain className="h-3.5 w-3.5" />
              <span>
                {!tradeData.ml_meta.validated
                  ? 'ML: Advisory'
                  : mlBoost
                    ? 'ML Boost: On'
                    : 'ML Boost: Off'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenMlLab}
              title="Open ML & Backtest lab"
              className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#0a0a0e] px-2.5 py-1.5 text-[11px] font-medium text-zinc-500 hover:border-white/[0.18] hover:text-zinc-300 transition"
            >
              <Brain className="h-3.5 w-3.5" />
              <span>ML Lab</span>
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Live Market Pulse Drawer */}
      {pulseOpen && (
        <MarketPulseStrip
          members={members}
          tickVersion={tickVersion}
          starredIds={starredIds}
          onToggleWatch={onToggleWatch}
          onOpenChart={onOpenChart}
          onClose={() => setPulseOpen(false)}
        />
      )}

      {/* Streamlined 5-Column Obsidian Quant Tape */}
      {!tradeData || tradeData.calls.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.07] bg-[#0b0b0f] p-14 text-center text-sm text-zinc-500">
          {loading
            ? 'Calculating live OSRS flipping opportunities...'
            : 'No items matched this filter right now. Try Auto-Mix or adjust your Cash Stack in the top bar.'}
        </div>
      ) : (
        <div className="rounded-2xl border border-white/[0.08] bg-[#0a0a0e]">
          {/* Clean 5-Column Header */}
          <div className="hidden lg:grid grid-cols-[2.15fr_1.7fr_1fr_1.45fr_44px] items-center gap-4 rounded-t-2xl border-b border-white/[0.06] bg-[#08080b] px-5 py-2.5 text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
            <span>Item</span>
            <span>Buy → Sell (Click to Copy)</span>
            <span className="text-right">Return</span>
            <span>Activity &amp; AI</span>
            <span className="text-center" title="Pin to top Watch Bar">
              ★
            </span>
          </div>

          <div className="divide-y divide-white/[0.05]">
            {tradeData.calls.map((call, idx) => (
              <TradeCallRow
                key={call.item_id}
                call={call}
                rank={idx + 1}
                activeMode={mode}
                isWatched={starredIds.has(call.item_id)}
                onToggleWatch={onToggleWatch}
                onOpenChart={onOpenChart}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TradeCallRow({
  call,
  rank,
  activeMode,
  isWatched,
  onToggleWatch,
  onOpenChart,
}: {
  call: TradeCall;
  rank: number;
  activeMode: StrategyMode;
  isWatched: boolean;
  onToggleWatch: (item: { id: number; name: string; low?: number | null }) => Promise<void>;
  onOpenChart: (itemId: number) => void;
}) {
  const [copied, setCopied] = useState<'buy' | 'sell' | null>(null);
  const [toggling, setToggling] = useState(false);

  const meta = STRATEGY_META[call.strategy] || STRATEGY_META.auto_mix;
  const isDump = call.strategy === 'dump_sniper' && Boolean(call.dump_details);
  const showStrategyTag = activeMode === 'auto_mix' || isDump;
  const dumpDrop = call.dump_details?.drop_pct ?? 0;
  const dumpLabel = isDump ? `DUMP ${dumpDrop.toFixed(1)}%` : meta.label;
  const dumpDetails =
    isDump && call.dump_details
      ? [
          {
            label: `${call.dump_details.timeframe} Hourly Avg`,
            value: `${formatGp(call.dump_details.baseline_vwap)} gp`,
          },
          {
            label: 'Drop vs Avg',
            value: `${call.dump_details.drop_pct.toFixed(1)}%`,
            highlight: 'rose' as const,
          },
          {
            label: 'Bounce Outlook',
            value: call.dump_details.bounce_outlook,
            highlight:
              call.dump_details.bounce_outlook === 'HIGH'
                ? ('emerald' as const)
                : call.dump_details.bounce_outlook === 'MEDIUM'
                  ? ('amber' as const)
                  : ('rose' as const),
          },
          {
            label: 'Sell Target Basis',
            value: call.dump_details.target_basis,
          },
        ]
      : undefined;

  const b = call.vol_1h_high ?? 0;
  const s = call.vol_1h_low ?? 0;
  const tot = b + s;
  const bPct = tot > 0 ? Math.round((b / tot) * 100) : 50;

  const copyPrice = (e: React.MouseEvent, kind: 'buy' | 'sell', val: number) => {
    e.stopPropagation();
    navigator.clipboard.writeText(String(val));
    setCopied(kind);
    window.setTimeout(() => setCopied(null), 1050);
  };

  const hasSubTags =
    showStrategyTag || call.is_tax_exempt || call.is_mega_rare_capped || call.safety_score < 65;

  return (
    <div
      onClick={() => onOpenChart(call.item_id)}
      className="group cursor-pointer px-4 py-3 lg:px-5 transition-colors hover:bg-white/[0.03]"
    >
      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-[2.15fr_1.7fr_1fr_1.45fr_44px] lg:items-center lg:gap-4">
        {/* 1. Item */}
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-4 text-center text-[11px] font-mono-num text-zinc-600 shrink-0">{rank}</span>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-[#121218] transition group-hover:border-amber-400/35">
            {call.icon ? (
              <img src={wikiIconUrl(call.icon)} alt="" className="h-6 w-6 object-contain" loading="lazy" />
            ) : (
              <Sparkles className="h-4 w-4 text-amber-400" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="truncate text-sm font-semibold text-zinc-100 group-hover:text-amber-300 transition">
                {call.item_name}
              </span>
              {call.safety_score < 65 && (
                <span
                  title={`Borderline safety score (${call.safety_score}/100) — check spread & volume on chart`}
                  className="shrink-0 text-amber-400"
                >
                  <AlertTriangle className="h-3 w-3" />
                </span>
              )}
            </div>
            {hasSubTags && (
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                {showStrategyTag && (
                  <BadgePill
                    label={dumpLabel}
                    cls={meta.cls}
                    tooltipTitle={meta.title}
                    tooltipText={
                      isDump && call.dump_details?.bounce_reason ? call.dump_details.bounce_reason : meta.desc
                    }
                    icon={isDump ? <Flame className="h-2.5 w-2.5 text-rose-400" /> : undefined}
                    details={dumpDetails}
                  />
                )}
                {call.is_tax_exempt && (
                  <BadgePill
                    label="0% TAX"
                    cls="border-emerald-500/25 bg-emerald-500/10 text-emerald-400"
                    tooltipTitle="0% GE Tax Exempt"
                    tooltipText="Official OSRS GE tax-exempt item. You keep 100% of the spread."
                  />
                )}
                {call.is_mega_rare_capped && (
                  <BadgePill
                    label="5M CAP"
                    cls="border-amber-500/25 bg-amber-500/10 text-amber-300"
                    tooltipTitle="5M GP Tax Cap"
                    tooltipText="Items ≥ 250M gp cap GE tax at 5,000,000 gp per unit."
                  />
                )}
              </div>
            )}
          </div>
        </div>

        {/* 2. Prices (clean inline copy, zero heavy boxes) */}
        <div className="font-mono-num">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => copyPrice(e, 'buy', call.buy_price)}
              title={`Copy Buy price (${formatGp(call.buy_price)} gp)`}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-bold text-zinc-100 hover:bg-white/[0.08] transition"
            >
              <span>{formatGp(call.buy_price)}</span>
              {copied === 'buy' ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-60 group-hover:opacity-100" />
              )}
            </button>

            <ArrowRight className="h-3 w-3 text-zinc-700 shrink-0" />

            <button
              type="button"
              onClick={(e) => copyPrice(e, 'sell', call.sell_price)}
              title={`Copy Sell price (${formatGp(call.sell_price)} gp)`}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-bold text-amber-300 hover:bg-amber-500/10 transition"
            >
              <span>{formatGp(call.sell_price)}</span>
              {copied === 'sell' ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-60 group-hover:opacity-100" />
              )}
            </button>
          </div>
          <div className="mt-0.5 px-1.5 text-[11px] text-zinc-500">
            Net{' '}
            <span className={call.net_margin_unit > 0 ? 'text-emerald-400/90 font-semibold' : 'text-rose-400'}>
              {formatSignedGp(call.net_margin_unit)}
            </span>{' '}
            / unit
          </div>
        </div>

        {/* 3. Return */}
        <div className="flex items-baseline justify-between lg:flex-col lg:items-end font-mono-num">
          <span className="text-sm font-bold text-emerald-400">
            {call.net_roi_pct >= 0 ? '+' : ''}
            {call.net_roi_pct.toFixed(1)}%
          </span>
          <span
            className="text-[11px] text-zinc-500"
            title={`Estimated post-tax profit for ${call.quantity.toLocaleString()}x (${formatGp(call.capital_required, true)} capital)`}
          >
            {formatSignedGp(call.est_net_profit, true)} · {call.quantity.toLocaleString()}x
          </span>
        </div>

        {/* 4. Activity & AI */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-[104px] flex-1 font-mono-num">
            <div className="flex items-center justify-between gap-1.5">
              <VolumeIndicator
                vol5m={call.vol_5m}
                vol1h={call.vol_1h}
                vol24h={call.vol_24h}
                unitPrice={call.buy_price}
                compact
              />
              <span className="text-[11px] text-zinc-400">{formatGp(call.vol_1h, true)}/h</span>
            </div>
            <div
              className="mt-1.5 flex h-[3px] w-full overflow-hidden rounded-full bg-rose-500/50"
              title={`1h Order Flow: ${bPct}% Buyers / ${100 - bPct}% Sellers`}
            >
              <div className="h-full bg-emerald-400" style={{ width: `${bPct}%` }} />
            </div>
          </div>

          <div className="shrink-0">
            {call.ml ? (
              <MLSignalBadge ml={call.ml} horizon={call.strategy === 'overnight' ? '12h' : '4h'} compact />
            ) : (
              <span className="text-[10px] font-mono-num text-zinc-600">—</span>
            )}
          </div>
        </div>

        {/* 5. Quiet ★ Watch Toggle */}
        <div className="flex items-center justify-end lg:justify-center">
          <button
            type="button"
            onClick={async (e) => {
              e.stopPropagation();
              setToggling(true);
              try {
                await onToggleWatch({ id: call.item_id, name: call.item_name, low: call.buy_price });
              } finally {
                setToggling(false);
              }
            }}
            disabled={toggling}
            title={isWatched ? 'Unpin from top Watch Bar' : 'Pin live card to top Watch Bar'}
            className={`flex h-8 w-8 items-center justify-center rounded-lg border transition ${
              isWatched
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                : 'border-white/[0.06] bg-transparent text-zinc-500 hover:border-amber-400/35 hover:bg-white/[0.05] hover:text-amber-300'
            }`}
          >
            <Star className={`h-3.5 w-3.5 ${isWatched ? 'fill-current' : ''}`} />
          </button>
        </div>
      </div>
    </div>
  );
}
