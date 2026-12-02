import { useCallback, useEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Brain,
  Check,
  Copy,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { VolumeIndicator } from '../components/VolumeIndicator';
import type { ItemMetrics, MLMeta, ScannerPreset } from '../types';
import { formatGp, formatSignedGp, parseGpInput, wikiIconUrl } from '../utils/format';

const FOCUS_PRESETS: { key: ScannerPreset; label: string; defaultSort: string }[] = [
  { key: 'top_flips', label: 'Top Flips', defaultSort: 'overall_score' },
  { key: 'fast_flip', label: 'Fast', defaultSort: 'fast_flip_score' },
  { key: 'overnight', label: 'Big Margin', defaultSort: 'overnight_score' },
  { key: 'alch_floor', label: 'Alch', defaultSort: 'alch_floor_score' },
  { key: 'all', label: 'All', defaultSort: 'vol_24h' },
];

interface Props {
  cashStack: number;
  members: boolean;
  mlBoost: boolean;
  onToggleMlBoost: () => void;
  tickVersion: number;
  starredIds: Set<number>;
  onToggleWatch: (item: { id: number; name: string; low?: number | null }) => Promise<void>;
  onOpenChart: (itemId: number) => void;
  onOpenMlLab: () => void;
}

export function Market({
  cashStack,
  members,
  mlBoost,
  onToggleMlBoost,
  tickVersion,
  starredIds,
  onToggleWatch,
  onOpenChart,
  onOpenMlLab,
}: Props) {
  const [query, setQuery] = useState('');
  const [preset, setPreset] = useState<ScannerPreset>('top_flips');
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Collapsible filter drawer controls
  const [minPriceDraft, setMinPriceDraft] = useState('');
  const [maxPriceDraft, setMaxPriceDraft] = useState('');
  const [minVol, setMinVol] = useState(0);
  const [minRoi, setMinRoi] = useState<number | null>(null);
  const [minSafety, setMinSafety] = useState(0);
  const [taxExemptOnly, setTaxExemptOnly] = useState(false);
  const [highAiOnly, setHighAiOnly] = useState(false);
  const [hideStale, setHideStale] = useState(true);

  const [sortBy, setSortBy] = useState('overall_score');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [items, setItems] = useState<ItemMetrics[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [mlMeta, setMlMeta] = useState<MLMeta | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const parentRef = useRef<HTMLDivElement | null>(null);

  const activeFilterCount =
    (minPriceDraft.trim() ? 1 : 0) +
    (maxPriceDraft.trim() ? 1 : 0) +
    (minVol > 0 ? 1 : 0) +
    (minRoi !== null ? 1 : 0) +
    (minSafety > 0 ? 1 : 0) +
    (taxExemptOnly ? 1 : 0) +
    (highAiOnly ? 1 : 0) +
    (!hideStale ? 1 : 0);

  const resetFilters = () => {
    setMinPriceDraft('');
    setMaxPriceDraft('');
    setMinVol(0);
    setMinRoi(null);
    setMinSafety(0);
    setTaxExemptOnly(false);
    setHighAiOnly(false);
    setHideStale(true);
  };

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const parsedMin = minPriceDraft.trim() ? parseGpInput(minPriceDraft) : null;
      const parsedMax = maxPriceDraft.trim() ? parseGpInput(maxPriceDraft) : null;
      const res = await api.scanner({
        q: query,
        preset,
        members,
        cash_stack: cashStack,
        min_price: parsedMin && parsedMin > 0 ? parsedMin : undefined,
        max_price: parsedMax && parsedMax > 0 ? parsedMax : undefined,
        min_vol_24h: query ? 0 : minVol,
        min_roi: minRoi ?? undefined,
        min_safety: query ? 0 : minSafety,
        tax_exempt_only: taxExemptOnly,
        min_ml_prob: highAiOnly ? 60 : undefined,
        ml_boost: mlBoost,
        hide_stale: hideStale,
        sort_by: sortBy,
        sort_dir: sortDir,
        limit: 1200,
      });
      setItems(res.items);
      setTotalMatched(res.total_matched);
      setMlMeta(res.ml_meta);
    } finally {
      setLoading(false);
    }
  }, [
    query,
    preset,
    members,
    cashStack,
    minPriceDraft,
    maxPriceDraft,
    minVol,
    minRoi,
    minSafety,
    taxExemptOnly,
    highAiOnly,
    mlBoost,
    hideStale,
    sortBy,
    sortDir,
  ]);

  useEffect(() => {
    const delay = query || minPriceDraft || maxPriceDraft ? 160 : 0;
    const id = window.setTimeout(fetchItems, delay);
    return () => window.clearTimeout(id);
  }, [fetchItems, tickVersion, query, minPriceDraft, maxPriceDraft]);

  const rowVirtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 58,
    overscan: 14,
  });

  const toggleSort = (col: string) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(col);
      setSortDir('desc');
    }
  };

  const copyPrice = (e: React.MouseEvent, key: string, val: number | null) => {
    e.stopPropagation();
    if (!val || val <= 0) return;
    navigator.clipboard.writeText(String(Math.round(val)));
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1000);
  };

  const SortHeader = ({
    field,
    label,
    align = 'right',
  }: {
    field: string;
    label: string;
    align?: 'left' | 'right';
  }) => (
    <button
      type="button"
      onClick={() => toggleSort(field)}
      className={`flex items-center gap-1 text-[10px] font-semibold uppercase tracking-widest transition hover:text-zinc-200 ${
        sortBy === field ? 'text-zinc-100' : 'text-zinc-500'
      } ${align === 'right' ? 'ml-auto justify-end' : ''}`}
    >
      {label}
      {sortBy === field &&
        (sortDir === 'desc' ? (
          <ArrowDown className="h-3 w-3 text-amber-400" />
        ) : (
          <ArrowUp className="h-3 w-3 text-amber-400" />
        ))}
    </button>
  );

  const gridCols = 'grid-cols-[2.1fr_1.7fr_1.05fr_1.3fr_0.95fr_44px]';

  return (
    <div className="space-y-3">
      {/* Unified Single Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Quick Focus Pills */}
          <div className="inline-flex items-center gap-0.5 rounded-xl border border-white/[0.08] bg-[#0a0a0e] p-1">
            {FOCUS_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => {
                  setPreset(p.key);
                  setSortBy(p.defaultSort);
                  setSortDir('desc');
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  preset === p.key
                    ? 'bg-zinc-100 text-zinc-950 shadow-xs'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Inline Search */}
          <div className="relative w-52 sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter items..."
              className="w-full rounded-xl border border-white/[0.08] bg-[#0a0a0e] py-2 pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/25 outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 top-2 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Collapsible Filters Toggle */}
          <button
            type="button"
            onClick={() => setFiltersOpen((o) => !o)}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              filtersOpen || activeFilterCount > 0
                ? 'border-amber-400/40 bg-amber-500/12 text-amber-200'
                : 'border-white/[0.08] bg-[#0a0a0e] text-zinc-300 hover:border-white/[0.18] hover:text-white'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="rounded-md bg-amber-400 px-1.5 py-0.2 text-[10px] font-bold text-zinc-950 font-mono-num">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>

        {/* Right: ML Boost + Count */}
        <div className="flex items-center gap-2.5">
          {mlMeta?.loaded ? (
            <button
              type="button"
              onClick={onToggleMlBoost}
              title={
                mlMeta.validated
                  ? 'Toggle ML ranking boost (validated out-of-sample)'
                  : 'ML model is in advisory-only mode'
              }
              className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                mlMeta.boost_active
                  ? 'border-cyan-500/35 bg-cyan-500/12 text-cyan-200'
                  : 'border-white/[0.08] bg-[#0a0a0e] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Brain className="h-3.5 w-3.5" />
              <span>{!mlMeta.validated ? 'ML: Advisory' : mlBoost ? 'ML Boost' : 'ML Off'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenMlLab}
              className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#0a0a0e] px-2.5 py-1.5 text-[11px] font-medium text-zinc-500 hover:text-zinc-200 transition"
            >
              <Brain className="h-3.5 w-3.5" />
              <span>ML Lab</span>
            </button>
          )}

          <span className="text-[11px] font-mono-num text-zinc-500">
            {loading ? 'Updating...' : `${totalMatched.toLocaleString()} items`}
          </span>
        </div>
      </div>

      {/* Collapsible Filter Drawer (clean, shown only on press) */}
      {filtersOpen && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#0b0b10] px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {/* Price Range */}
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-zinc-500">Price</span>
              <input
                value={minPriceDraft}
                onChange={(e) => setMinPriceDraft(e.target.value)}
                placeholder="Min (50k)"
                className="w-24 rounded-lg border border-white/[0.1] bg-[#060609] px-2 py-1 text-xs font-mono-num text-zinc-100 placeholder:text-zinc-600 focus:border-white/25 outline-none"
              />
              <span className="text-zinc-600">–</span>
              <input
                value={maxPriceDraft}
                onChange={(e) => setMaxPriceDraft(e.target.value)}
                placeholder="Max (50m)"
                className="w-24 rounded-lg border border-white/[0.1] bg-[#060609] px-2 py-1 text-xs font-mono-num text-zinc-100 placeholder:text-zinc-600 focus:border-white/25 outline-none"
              />
            </div>

            {/* Min 24h Vol */}
            <label className="flex items-center gap-1.5">
              <span className="text-[11px] text-zinc-500">Min Vol</span>
              <select
                value={minVol}
                onChange={(e) => setMinVol(Number(e.target.value))}
                className="rounded-lg border border-white/[0.1] bg-[#060609] px-2 py-1 text-xs text-zinc-200 outline-none"
              >
                <option value={0}>Any</option>
                <option value={50}>50+/d</option>
                <option value={250}>250+/d</option>
                <option value={1000}>1k+/d</option>
                <option value={10000}>10k+/d</option>
              </select>
            </label>

            {/* Min ROI */}
            <label className="flex items-center gap-1.5">
              <span className="text-[11px] text-zinc-500">Min ROI</span>
              <select
                value={minRoi === null ? '' : String(minRoi)}
                onChange={(e) => setMinRoi(e.target.value === '' ? null : Number(e.target.value))}
                className="rounded-lg border border-white/[0.1] bg-[#060609] px-2 py-1 text-xs text-zinc-200 outline-none"
              >
                <option value="">Any</option>
                <option value="0.5">0.5%+</option>
                <option value="1">1%+</option>
                <option value="2">2%+</option>
                <option value="4">4%+</option>
              </select>
            </label>

            {/* Min Safety */}
            <label className="flex items-center gap-1.5">
              <span className="text-[11px] text-zinc-500">Safety</span>
              <select
                value={minSafety}
                onChange={(e) => setMinSafety(Number(e.target.value))}
                className="rounded-lg border border-white/[0.1] bg-[#060609] px-2 py-1 text-xs text-zinc-200 outline-none"
              >
                <option value={0}>Any</option>
                <option value={45}>45+</option>
                <option value={65}>65+</option>
                <option value={80}>80+</option>
              </select>
            </label>

            {/* Quick Toggle Pills */}
            <button
              type="button"
              onClick={() => setTaxExemptOnly((v) => !v)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                taxExemptOnly
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/[0.08] bg-[#060609] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              0% Tax Only
            </button>

            <button
              type="button"
              onClick={() => setHighAiOnly((v) => !v)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                highAiOnly
                  ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                  : 'border-white/[0.08] bg-[#060609] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              AI ≥ 60%
            </button>

            <button
              type="button"
              onClick={() => setHideStale((v) => !v)}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                hideStale
                  ? 'border-white/[0.16] bg-white/[0.08] text-zinc-200'
                  : 'border-white/[0.08] bg-[#060609] text-zinc-500 hover:text-zinc-200'
              }`}
            >
              Hide Stale
            </button>
          </div>

          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={resetFilters}
              className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#060609] px-2.5 py-1 text-[11px] font-semibold text-zinc-400 hover:text-white transition"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>
      )}

      {/* Clean 6-Column Virtualized Market Tape (Zero Strategy Labels on Rows) */}
      <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0a0a0e]">
        <div className="min-w-[820px]">
          <div
            className={`grid ${gridCols} items-center gap-3 rounded-t-2xl border-b border-white/[0.07] bg-[#08080b] px-4 py-2.5`}
          >
            <SortHeader field="name" label="Item" align="left" />
            <div className="flex items-center gap-2">
              <SortHeader field="low" label="Buy → Sell" align="left" />
              <button
                type="button"
                onClick={() => toggleSort('net_margin')}
                className={`text-[9px] font-semibold uppercase tracking-wider ${
                  sortBy === 'net_margin' ? 'text-amber-400' : 'text-zinc-600 hover:text-zinc-300'
                }`}
              >
                (Net)
              </button>
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <SortHeader field="net_roi_pct" label="ROI" />
              <button
                type="button"
                onClick={() => toggleSort('max_profit_per_limit')}
                className={`text-[9px] font-semibold uppercase tracking-wider ${
                  sortBy === 'max_profit_per_limit' ? 'text-amber-400' : 'text-zinc-600 hover:text-zinc-300'
                }`}
              >
                /Lim
              </button>
            </div>
            <SortHeader field="vol_1h" label="Activity" align="left" />
            <div className="flex items-center justify-end gap-1">
              <SortHeader field="ml_prob_12h" label="AI" />
              <button
                type="button"
                onClick={() => toggleSort('ml_pred_12h_roi')}
                className={`text-[9px] font-semibold uppercase tracking-wider ${
                  sortBy === 'ml_pred_12h_roi' ? 'text-cyan-300' : 'text-zinc-600 hover:text-zinc-300'
                }`}
              >
                /ROI
              </button>
            </div>
            <span className="text-center text-[11px] text-zinc-600" title="Watch">
              ★
            </span>
          </div>

          {items.length === 0 ? (
            <div className="flex h-64 items-center justify-center text-xs text-zinc-500">
              {loading
                ? 'Scanning live OSRS Grand Exchange...'
                : 'No items match these filters — try clearing filters or switching to All.'}
            </div>
          ) : (
            <div ref={parentRef} className="h-[660px] overflow-auto">
              <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}>
                {rowVirtualizer.getVirtualItems().map((vRow) => {
                  const item = items[vRow.index];
                  if (!item) return null;
                  const watched = starredIds.has(item.id);
                  const ml = item.ml;
                  const buyPx = item.suggested_buy || item.low;
                  const sellPx = item.suggested_sell || item.high;
                  const b = item.vol_1h_high || 0;
                  const s = item.vol_1h_low || 0;
                  const tot = b + s;
                  const bPct = tot > 0 ? Math.round((b / tot) * 100) : 50;
                  const limitProfit =
                    preset === 'top_flips' && item.bank_est_profit !== undefined
                      ? item.bank_est_profit
                      : item.max_profit_per_limit;

                  return (
                    <div
                      key={item.id}
                      onClick={() => onOpenChart(item.id)}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                      }}
                      className={`group grid cursor-pointer ${gridCols} items-center gap-3 border-b border-white/[0.04] px-4 text-xs hover:bg-white/[0.035] transition-colors`}
                    >
                      {/* 1. Item (Zero noisy badges) */}
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-[#121218]">
                          {item.icon && (
                            <img
                              src={wikiIconUrl(item.icon)}
                              alt=""
                              className="h-5 w-5 object-contain"
                              loading="lazy"
                            />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate font-semibold text-zinc-100 group-hover:text-amber-300 transition">
                              {item.name}
                            </span>
                            {item.safety_score < 60 && (
                              <span
                                title={`Lower liquidity/stability score (${item.safety_score}/100)`}
                                className="shrink-0 text-amber-400/80"
                              >
                                <AlertTriangle className="h-3 w-3" />
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] font-mono-num text-zinc-500">
                            <span>Lim {item.buy_limit ? item.buy_limit.toLocaleString() : '—'}</span>
                            {item.is_tax_exempt && <span className="text-emerald-400/85">· 0% tax</span>}
                            {item.is_mega_rare_capped && <span className="text-amber-300/85">· 5M cap</span>}
                          </div>
                        </div>
                      </div>

                      {/* 2. Buy -> Sell (inline click-copy + net/unit) */}
                      <div className="font-mono-num">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={(e) => copyPrice(e, `b-${item.id}`, buyPx)}
                            title="Copy Buy price"
                            className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-semibold text-zinc-100 hover:bg-white/[0.08]"
                          >
                            <span>{formatGp(buyPx)}</span>
                            {copiedKey === `b-${item.id}` ? (
                              <Check className="h-2.5 w-2.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-0 group-hover:opacity-100" />
                            )}
                          </button>
                          <ArrowRight className="h-3 w-3 text-zinc-700 shrink-0" />
                          <button
                            type="button"
                            onClick={(e) => copyPrice(e, `s-${item.id}`, sellPx)}
                            title="Copy Sell price"
                            className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-semibold text-amber-300 hover:bg-amber-500/10"
                          >
                            <span>{formatGp(sellPx)}</span>
                            {copiedKey === `s-${item.id}` ? (
                              <Check className="h-2.5 w-2.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-0 group-hover:opacity-100" />
                            )}
                          </button>
                        </div>
                        <div className="px-1 text-[10px] text-zinc-500">
                          <span className={item.net_margin > 0 ? 'text-emerald-400/90' : 'text-rose-400'}>
                            {formatSignedGp(item.net_margin)}
                          </span>{' '}
                          net / unit
                        </div>
                      </div>

                      {/* 3. ROI & Limit Profit */}
                      <div className="text-right font-mono-num">
                        <div
                          className={`text-xs font-bold ${
                            item.net_roi_pct > 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {item.net_roi_pct >= 0 ? '+' : ''}
                          {item.net_roi_pct.toFixed(1)}%
                        </div>
                        <div className="text-[10px] text-zinc-500">
                          {limitProfit > 0 ? `${formatSignedGp(limitProfit, true)} / lim` : '—'}
                        </div>
                      </div>

                      {/* 4. Activity (4-bar meter + vol/h + thin Buy/Sell hairline) */}
                      <div className="font-mono-num pr-2">
                        <div className="flex items-center justify-between gap-2">
                          <VolumeIndicator
                            vol5m={item.vol_5m}
                            vol1h={item.vol_1h}
                            vol24h={item.vol_24h}
                            unitPrice={item.mid_price || item.low || 0}
                            compact
                          />
                          <span className="text-[11px] text-zinc-300">{formatGp(item.vol_1h, true)}/h</span>
                        </div>
                        <div
                          className="mt-1.5 flex h-[3px] w-full overflow-hidden rounded-full bg-rose-500/50"
                          title={`1h Flow: ${bPct}% Buyers / ${100 - bPct}% Sellers`}
                        >
                          <div className="h-full bg-emerald-400" style={{ width: `${bPct}%` }} />
                        </div>
                      </div>

                      {/* 5. AI Forecast */}
                      <div className="text-right font-mono-num">
                        {ml ? (
                          <div>
                            <div
                              className={`inline-flex items-center gap-1 text-xs font-bold ${
                                ml.prob_12h_pct >= 62
                                  ? 'text-cyan-300'
                                  : ml.prob_12h_pct <= 38
                                    ? 'text-rose-400'
                                    : 'text-zinc-300'
                              }`}
                            >
                              <Brain className="h-3 w-3" />
                              {ml.prob_12h_pct.toFixed(0)}%
                            </div>
                            <div
                              className={`text-[10px] ${
                                ml.pred_12h_roi_pct >= 0.5
                                  ? 'text-emerald-400/90'
                                  : ml.pred_12h_roi_pct < 0
                                    ? 'text-rose-400/90'
                                    : 'text-zinc-500'
                              }`}
                            >
                              {ml.pred_12h_roi_pct >= 0 ? '+' : ''}
                              {ml.pred_12h_roi_pct.toFixed(1)}%
                            </div>
                          </div>
                        ) : (
                          <span className="text-[10px] text-zinc-600">—</span>
                        )}
                      </div>

                      {/* 6. Quiet Watch ★ */}
                      <div className="flex items-center justify-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleWatch({ id: item.id, name: item.name, low: item.low });
                          }}
                          title={watched ? 'Unpin from Watch Bar' : 'Pin to top Watch Bar'}
                          className={`flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                            watched
                              ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                              : 'border-transparent text-zinc-600 hover:border-amber-400/35 hover:text-amber-300'
                          }`}
                        >
                          <Star className={`h-3.5 w-3.5 ${watched ? 'fill-current' : ''}`} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
