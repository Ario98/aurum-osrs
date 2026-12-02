import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Brain,
  Check,
  Copy,
  Star,
} from 'lucide-react';
import { api } from '../api/client';
import { VolumeIndicator } from '../components/VolumeIndicator';
import type { OvernightFlip, OvernightResponse, OvernightStyle } from '../types';
import { formatGp, formatSignedGp, wikiIconUrl } from '../utils/format';

const STYLES: { key: OvernightStyle; label: string; desc: string }[] = [
  { key: 'balanced', label: 'Balanced', desc: 'Best blend of stability, 8h fill odds & profit' },
  { key: 'safe', label: 'Safe Sleep', desc: 'Tight ranges, high safety & alch-floor protection' },
  { key: 'high_margin', label: 'High Margin', desc: 'Bigger GP per slot on PvM gear & >250M rares' },
];

type SortField = 'default' | 'name' | 'buy_price' | 'net_margin_unit' | 'net_roi_pct' | 'est_net_profit' | 'vol_24h' | 'ml_prob_12h' | 'ml_pred_12h_roi';

interface Props {
  cashStack: number;
  members: boolean;
  mlBoost: boolean;
  onToggleMlBoost: () => void;
  starredIds: Set<number>;
  tickVersion: number;
  onToggleWatch: (item: { id: number; name: string; low?: number | null }) => Promise<void>;
  onOpenChart: (itemId: number) => void;
  onOpenMlLab: () => void;
}

export function Overnight({
  cashStack,
  members,
  mlBoost,
  onToggleMlBoost,
  starredIds,
  tickVersion,
  onToggleWatch,
  onOpenChart,
  onOpenMlLab,
}: Props) {
  const [style, setStyle] = useState<OvernightStyle>('balanced');
  const [sortBy, setSortBy] = useState<SortField>('default');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [data, setData] = useState<OvernightResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const slots = members ? 8 : 3;

  const fetchOvernight = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.overnightFlips({
        cash_stack: cashStack,
        slots,
        style,
        members,
        count: 24,
        ml_boost: mlBoost,
      });
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [cashStack, slots, style, members, mlBoost]);

  useEffect(() => {
    fetchOvernight();
  }, [fetchOvernight, tickVersion]);

  const toggleSort = (col: SortField) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(col);
      setSortDir('desc');
    }
  };

  const sortedFlips = useMemo<OvernightFlip[]>(() => {
    const list = data?.flips ? [...data.flips] : [];
    if (sortBy === 'default') return list;
    const mul = sortDir === 'desc' ? -1 : 1;
    list.sort((a, b) => {
      if (sortBy === 'name') return a.item_name.localeCompare(b.item_name) * (sortDir === 'desc' ? -1 : 1);
      if (sortBy === 'ml_prob_12h') return ((a.ml?.prob_12h_pct ?? -1) - (b.ml?.prob_12h_pct ?? -1)) * mul;
      if (sortBy === 'ml_pred_12h_roi') return ((a.ml?.pred_12h_roi_pct ?? -999) - (b.ml?.pred_12h_roi_pct ?? -999)) * mul;
      return ((a[sortBy] as number) - (b[sortBy] as number)) * mul;
    });
    return list;
  }, [data?.flips, sortBy, sortDir]);

  const copyPrice = (e: React.MouseEvent, key: string, val: number) => {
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
    field: SortField;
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

  const gridCols = 'grid-cols-[2.1fr_1.7fr_1.05fr_1.35fr_0.95fr_44px]';

  return (
    <div className="space-y-3">
      {/* Clean Single Control Bar (matching Market & Drops) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="inline-flex items-center gap-0.5 rounded-xl border border-white/[0.08] bg-[#0a0a0e] p-1">
          {STYLES.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => {
                setStyle(s.key);
                setSortBy('default');
              }}
              title={s.desc}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                style === s.key
                  ? 'bg-zinc-100 text-zinc-950 shadow-xs'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2.5">
          {data?.ml_meta?.loaded ? (
            <button
              type="button"
              onClick={onToggleMlBoost}
              title={
                data.ml_meta.validated
                  ? 'Toggle 12h ML ranking boost (validated out-of-sample)'
                  : 'ML model is in advisory-only mode'
              }
              className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                data.ml_meta.boost_active
                  ? 'border-cyan-500/35 bg-cyan-500/12 text-cyan-200'
                  : 'border-white/[0.08] bg-[#0a0a0e] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Brain className="h-3.5 w-3.5" />
              <span>{!data.ml_meta.validated ? 'ML: Advisory' : mlBoost ? 'ML Boost' : 'ML Off'}</span>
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
            {loading ? 'Updating...' : `${sortedFlips.length} picks`}
          </span>
        </div>
      </div>

      {/* Standardized 6-Column Overnight Table */}
      <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0a0a0e]">
        <div className="min-w-[820px]">
          <div
            className={`grid ${gridCols} items-center gap-3 rounded-t-2xl border-b border-white/[0.07] bg-[#08080b] px-4 py-2.5`}
          >
            <SortHeader field="name" label="Item" align="left" />
            <div className="flex items-center gap-2">
              <SortHeader field="buy_price" label="Night Bid → Sell" align="left" />
              <button
                type="button"
                onClick={() => toggleSort('net_margin_unit')}
                className={`text-[9px] font-semibold uppercase tracking-wider ${
                  sortBy === 'net_margin_unit' ? 'text-amber-400' : 'text-zinc-600 hover:text-zinc-300'
                }`}
              >
                (Net)
              </button>
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <SortHeader field="net_roi_pct" label="ROI" />
              <button
                type="button"
                onClick={() => toggleSort('est_net_profit')}
                className={`text-[9px] font-semibold uppercase tracking-wider ${
                  sortBy === 'est_net_profit' ? 'text-amber-400' : 'text-zinc-600 hover:text-zinc-300'
                }`}
              >
                /Est
              </button>
            </div>
            <SortHeader field="vol_24h" label="48h Band & Activity" align="left" />
            <div className="flex items-center justify-end gap-1">
              <SortHeader field="ml_prob_12h" label="AI 12h" />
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

          {sortedFlips.length === 0 ? (
            <div className="flex h-64 items-center justify-center text-xs text-zinc-500">
              {loading
                ? 'Scanning 48h hourly bands for overnight setups...'
                : 'No overnight flips matched right now — try Balanced style or adjust your Cash Stack.'}
            </div>
          ) : (
            <div className="divide-y divide-white/[0.04]">
              {sortedFlips.map((flip) => {
                const watched = starredIds.has(flip.item_id);
                const ml = flip.ml;
                const span = Math.max(1, flip.max_7d - flip.min_7d);
                const buyPct = Math.max(0, Math.min(96, ((flip.buy_price - flip.min_7d) / span) * 100));
                const sellPct = Math.max(buyPct + 4, Math.min(100, ((flip.sell_price - flip.min_7d) / span) * 100));

                return (
                  <div
                    key={flip.item_id}
                    onClick={() => onOpenChart(flip.item_id)}
                    className={`group grid cursor-pointer ${gridCols} items-center gap-3 px-4 py-3 text-xs hover:bg-white/[0.035] transition-colors`}
                  >
                    {/* 1. Item */}
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-[#121218]">
                        {flip.icon && (
                          <img
                            src={wikiIconUrl(flip.icon)}
                            alt=""
                            className="h-5 w-5 object-contain"
                            loading="lazy"
                          />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-zinc-100 group-hover:text-amber-300 transition">
                          {flip.item_name}
                        </div>
                        <div className="flex items-center gap-1.5 text-[10px] font-mono-num text-zinc-500">
                          <span>Qty {flip.quantity.toLocaleString()}x</span>
                          {flip.is_tax_exempt && <span className="text-emerald-400/85">· 0% tax</span>}
                          {flip.is_mega_rare_capped && <span className="text-amber-300/85">· 5M cap</span>}
                        </div>
                      </div>
                    </div>

                    {/* 2. Night Bid -> Morning Sell */}
                    <div className="font-mono-num">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => copyPrice(e, `ob-${flip.item_id}`, flip.buy_price)}
                          title="Copy Night Bid price"
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-semibold text-zinc-100 hover:bg-white/[0.08]"
                        >
                          <span>{formatGp(flip.buy_price)}</span>
                          {copiedKey === `ob-${flip.item_id}` ? (
                            <Check className="h-2.5 w-2.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-0 group-hover:opacity-100" />
                          )}
                        </button>
                        <ArrowRight className="h-3 w-3 text-zinc-700 shrink-0" />
                        <button
                          type="button"
                          onClick={(e) => copyPrice(e, `os-${flip.item_id}`, flip.sell_price)}
                          title="Copy Morning Sell target"
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-semibold text-amber-300 hover:bg-amber-500/10"
                        >
                          <span>{formatGp(flip.sell_price)}</span>
                          {copiedKey === `os-${flip.item_id}` ? (
                            <Check className="h-2.5 w-2.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-0 group-hover:opacity-100" />
                          )}
                        </button>
                      </div>
                      <div className="px-1 text-[10px] text-zinc-500">
                        <span className={flip.net_margin_unit > 0 ? 'text-emerald-400/90' : 'text-rose-400'}>
                          {formatSignedGp(flip.net_margin_unit)}
                        </span>{' '}
                        net / unit
                      </div>
                    </div>

                    {/* 3. ROI & Est Profit */}
                    <div className="text-right font-mono-num">
                      <div
                        className={`text-xs font-bold ${
                          flip.net_roi_pct > 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {flip.net_roi_pct >= 0 ? '+' : ''}
                        {flip.net_roi_pct.toFixed(1)}%
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {formatSignedGp(flip.est_net_profit, true)} est.
                      </div>
                    </div>

                    {/* 4. 48h Band & Activity */}
                    <div className="pr-2 font-mono-num">
                      <div className="flex items-center justify-between gap-2">
                        <VolumeIndicator
                          vol24h={flip.vol_24h}
                          unitPrice={flip.buy_price}
                          compact
                        />
                        <span className="text-[10px] text-zinc-400">
                          {formatGp(flip.vol_24h, true)}/d
                          {Math.abs(flip.trend_7d_pct) >= 0.5 && (
                            <span className={flip.trend_7d_pct >= 0 ? ' text-emerald-400/80' : ' text-rose-400/80'}>
                              {' '}· {flip.trend_7d_pct >= 0 ? '+' : ''}{flip.trend_7d_pct.toFixed(1)}%
                            </span>
                          )}
                        </span>
                      </div>
                      <div
                        className="relative mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.08]"
                        title={`48h corridor: ${formatGp(flip.p25_7d)} → ${formatGp(flip.p75_7d)} gp (7d drift ${flip.trend_7d_pct >= 0 ? '+' : ''}${flip.trend_7d_pct.toFixed(1)}%)`}
                      >
                        <div
                          className="absolute inset-y-0 rounded-full bg-gradient-to-r from-indigo-400 to-amber-300"
                          style={{ left: `${buyPct}%`, width: `${Math.max(6, sellPct - buyPct)}%` }}
                        />
                      </div>
                    </div>

                    {/* 5. AI 12h Forecast */}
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
                          onToggleWatch({ id: flip.item_id, name: flip.item_name, low: flip.buy_price });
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
          )}
        </div>
      </div>
    </div>
  );
}
