import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Brain,
  Check,
  Clock,
  Copy,
  Flame,
  Search,
  Star,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { VolumeIndicator } from '../components/VolumeIndicator';
import type { DropItem, DropsResponse, DumpFreshness } from '../types';
import { formatAge, formatGp, formatSignedGp, wikiIconUrl } from '../utils/format';

type FreshnessFilter = 'active' | 'fresh' | 'all';

interface Props {
  members: boolean;
  tickVersion: number;
  starredIds: Set<number>;
  onToggleWatch: (item: { id: number; name: string; low?: number | null }) => Promise<void>;
  onOpenChart: (itemId: number) => void;
}

function formatDumpAge(sec: number | null): string {
  if (sec === null || sec < 0) return 'Unknown';
  if (sec < 60) return '<1m ago';
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  if (sec < 86400) return `${(sec / 3600).toFixed(1)}h ago`;
  return `${(sec / 86400).toFixed(1)}d ago`;
}

function freshnessBadge(freshness: DumpFreshness, ageSec: number | null) {
  const ageText = formatDumpAge(ageSec);
  if (freshness === 'FRESH') {
    return {
      text: `${ageText} · Fresh`,
      cls: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
      dot: 'bg-emerald-400 animate-pulse',
    };
  }
  if (freshness === 'ACTIVE') {
    return {
      text: `${ageText} · Active`,
      cls: 'border-amber-500/35 bg-amber-500/12 text-amber-200',
      dot: 'bg-amber-400',
    };
  }
  if (freshness === 'AGING') {
    return {
      text: `${ageText} · Aging`,
      cls: 'border-orange-500/30 bg-orange-500/10 text-orange-300',
      dot: 'bg-orange-400',
    };
  }
  return {
    text: `${ageText} · Stale`,
    cls: 'border-white/[0.08] bg-white/[0.04] text-zinc-400',
    dot: 'bg-zinc-500',
  };
}

export function Drops({ members, tickVersion, starredIds, onToggleWatch, onOpenChart }: Props) {
  const [query, setQuery] = useState('');
  const [freshness, setFreshness] = useState<FreshnessFilter>('active');
  const [minDrop, setMinDrop] = useState(3.0);
  const [sortBy, setSortBy] = useState('freshness_score');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [data, setData] = useState<DropsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fetchDrops = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.drops({
        q: query,
        members,
        freshness,
        min_drop_pct: minDrop,
        min_vol_24h: query ? 0 : 60,
        sort_by: sortBy,
        sort_dir: sortDir,
        limit: 150,
      });
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [query, members, freshness, minDrop, sortBy, sortDir]);

  useEffect(() => {
    const id = window.setTimeout(fetchDrops, query ? 160 : 0);
    return () => window.clearTimeout(id);
  }, [fetchDrops, tickVersion, query]);

  const toggleSort = (col: string) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'dump_age_sec' ? 'asc' : 'desc');
    }
  };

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

  const counts = data?.counts || { fresh: 0, active: 0, aging: 0, stale: 0 };
  const drops: DropItem[] = data?.drops || [];
  const gridCols = 'grid-cols-[1.85fr_1.1fr_0.9fr_1.7fr_1.25fr_0.8fr_44px]';

  return (
    <div className="space-y-3">
      {/* Clean Single Drops Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-0.5 rounded-xl border border-white/[0.08] bg-[#0a0a0e] p-1">
            <button
              type="button"
              onClick={() => setFreshness('active')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                freshness === 'active'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
              title="Only Fresh (<30m) and Active (<3h) drops — hides stale crashes"
            >
              <Flame className="h-3.5 w-3.5 text-amber-500" />
              <span>Fresh &amp; Active</span>
              <span className="font-mono-num text-[10px] opacity-70">{counts.fresh + counts.active}</span>
            </button>

            <button
              type="button"
              onClick={() => setFreshness('fresh')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                freshness === 'fresh'
                  ? 'bg-emerald-400 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
              title="Only drops that started less than 30 minutes ago"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span>Fresh &lt;30m</span>
              <span className="font-mono-num text-[10px] opacity-70">{counts.fresh}</span>
            </button>

            <button
              type="button"
              onClick={() => setFreshness('all')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                freshness === 'all'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
              title="Show all drops including aging (3h–12h) and stale (12h+) dumps"
            >
              <Clock className="h-3.5 w-3.5 text-zinc-400" />
              <span>All Drops</span>
              <span className="font-mono-num text-[10px] opacity-70">
                {counts.fresh + counts.active + counts.aging + counts.stale}
              </span>
            </button>
          </div>

          <div className="relative w-48 sm:w-56">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter drops..."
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
        </div>

        <div className="flex items-center gap-2.5 text-xs">
          <label className="flex items-center gap-1.5 text-zinc-400">
            <span className="text-[11px] text-zinc-500">Min Drop</span>
            <select
              value={minDrop}
              onChange={(e) => setMinDrop(Number(e.target.value))}
              className="rounded-xl border border-white/[0.08] bg-[#0a0a0e] px-2.5 py-1.5 text-xs font-mono-num text-zinc-200 outline-none"
            >
              <option value={2.5}>2.5%+</option>
              <option value={3}>3%+</option>
              <option value={5}>5%+</option>
              <option value={8}>8%+</option>
              <option value={12}>12%+</option>
            </select>
          </label>

          <span className="text-[11px] font-mono-num text-zinc-500">
            {loading ? 'Scanning...' : `${drops.length} drops`}
          </span>
        </div>
      </div>

      {/* Drops Table */}
      <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0a0a0e]">
        <div className="min-w-[880px]">
          <div
            className={`grid ${gridCols} items-center gap-3 rounded-t-2xl border-b border-white/[0.07] bg-[#08080b] px-4 py-2.5`}
          >
            <SortHeader field="freshness_score" label="Item" align="left" />
            <SortHeader field="dump_age_sec" label="Dump Freshness" align="left" />
            <SortHeader field="dump_drop_pct" label="Drop" />
            <SortHeader field="rebound_roi_pct" label="Buy → Safe Target" align="left" />
            <SortHeader field="ofi_1h" label="Flow Status" align="left" />
            <SortHeader field="ml_prob_12h" label="AI" />
            <span className="text-center text-[11px] text-zinc-600">★</span>
          </div>

          {drops.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-center text-xs text-zinc-500">
              <p>
                {loading
                  ? 'Scanning live 5m & 1h candles for fresh price drops...'
                  : 'No active drops match this threshold right now.'}
              </p>
              {!loading && freshness !== 'all' && (
                <button
                  type="button"
                  onClick={() => setFreshness('all')}
                  className="rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-white/[0.08]"
                >
                  Show Aging &amp; Stale Drops Too
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-white/[0.05]">
              {drops.map((d) => {
                const watched = starredIds.has(d.id);
                const badge = freshnessBadge(d.dump_freshness, d.dump_age_sec);
                const b = d.vol_1h_high || 0;
                const s = d.vol_1h_low || 0;
                const tot = b + s;
                const bPct = tot > 0 ? Math.round((b / tot) * 100) : 50;
                const isStaleRow = d.dump_freshness === 'STALE';

                return (
                  <div
                    key={d.id}
                    onClick={() => onOpenChart(d.id)}
                    className={`group grid cursor-pointer ${gridCols} items-center gap-3 px-4 py-3 text-xs transition-colors hover:bg-white/[0.035] ${
                      isStaleRow ? 'opacity-70 hover:opacity-100' : ''
                    }`}
                  >
                    {/* 1. Item */}
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-[#121218]">
                        {d.icon && (
                          <img src={wikiIconUrl(d.icon)} alt="" className="h-5 w-5 object-contain" loading="lazy" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-zinc-100 group-hover:text-amber-300 transition">
                          {d.name}
                        </div>
                        <div className="text-[10px] font-mono-num text-zinc-500">
                          Lim {d.buy_limit ? d.buy_limit.toLocaleString() : '—'} · Quote{' '}
                          {formatAge(Math.min(d.low_age_sec ?? 9999, d.high_age_sec ?? 9999))}
                        </div>
                      </div>
                    </div>

                    {/* 2. Dump Freshness / Staleness Indicator */}
                    <div>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-semibold font-mono-num ${badge.cls}`}
                        title={d.dump_bounce_reason}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${badge.dot}`} />
                        <span>{badge.text}</span>
                      </span>
                    </div>

                    {/* 3. Drop Magnitude */}
                    <div className="text-right font-mono-num">
                      <div className="text-sm font-bold text-rose-400">
                        {d.dump_drop_pct.toFixed(1)}%
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        vs {formatGp(d.dump_baseline_vwap, true)} ({d.dump_timeframe})
                      </div>
                    </div>

                    {/* 4. Buy -> Safe Bounce Target + Post-Tax Rebound ROI */}
                    <div className="font-mono-num">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => copyPrice(e, `db-${d.id}`, d.low)}
                          title="Copy Live Buy price"
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-semibold text-zinc-100 hover:bg-white/[0.08]"
                        >
                          <span>{formatGp(d.low)}</span>
                          {copiedKey === `db-${d.id}` ? (
                            <Check className="h-2.5 w-2.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-0 group-hover:opacity-100" />
                          )}
                        </button>
                        <ArrowRight className="h-3 w-3 text-zinc-700 shrink-0" />
                        <button
                          type="button"
                          onClick={(e) => copyPrice(e, `dt-${d.id}`, d.target_price)}
                          title="Copy Safe Bounce Target"
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-semibold text-amber-300 hover:bg-amber-500/10"
                        >
                          <span>{formatGp(d.target_price)}</span>
                          {copiedKey === `dt-${d.id}` ? (
                            <Check className="h-2.5 w-2.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-0 group-hover:opacity-100" />
                          )}
                        </button>
                      </div>
                      <div className="px-1 text-[10px]">
                        <span className={d.rebound_roi_pct > 0 ? 'font-semibold text-emerald-400' : 'text-rose-400'}>
                          {d.rebound_roi_pct >= 0 ? '+' : ''}
                          {d.rebound_roi_pct.toFixed(1)}% rebound
                        </span>
                        <span className="text-zinc-500"> ({formatSignedGp(d.rebound_net_unit, true)}/u)</span>
                      </div>
                    </div>

                    {/* 5. Flow Status (Bouncing vs. Stabilizing vs. Falling Knife) */}
                    <div className="pr-2 font-mono-num">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1 font-sans text-[11px] font-semibold ${
                            d.flow_status === 'BOUNCING'
                              ? 'text-emerald-400'
                              : d.flow_status === 'BLEEDING'
                                ? 'text-rose-400'
                                : 'text-zinc-300'
                          }`}
                        >
                          {d.flow_status === 'BOUNCING' && <TrendingUp className="h-3 w-3" />}
                          {d.flow_status === 'BLEEDING' && <TrendingDown className="h-3 w-3" />}
                          {d.flow_status === 'BOUNCING'
                            ? 'Bouncing'
                            : d.flow_status === 'BLEEDING'
                              ? 'Falling Knife'
                              : 'Stabilizing'}
                        </span>
                        <VolumeIndicator
                          vol5m={d.vol_5m}
                          vol1h={d.vol_1h}
                          vol24h={d.vol_24h}
                          unitPrice={d.low}
                          compact
                        />
                      </div>
                      <div
                        className="mt-1.5 flex h-[3px] w-full overflow-hidden rounded-full bg-rose-500/50"
                        title={`1h Flow: ${bPct}% Buyers / ${100 - bPct}% Sellers (5m OFI ${d.ofi_5m >= 0 ? '+' : ''}${d.ofi_5m.toFixed(2)})`}
                      >
                        <div className="h-full bg-emerald-400" style={{ width: `${bPct}%` }} />
                      </div>
                    </div>

                    {/* 6. AI Signal */}
                    <div className="text-right font-mono-num">
                      {d.ml ? (
                        <div>
                          <div
                            className={`inline-flex items-center gap-1 text-xs font-bold ${
                              d.ml.prob_4h_pct >= 60
                                ? 'text-cyan-300'
                                : d.ml.prob_4h_pct <= 38
                                  ? 'text-rose-400'
                                  : 'text-zinc-300'
                            }`}
                          >
                            <Brain className="h-3 w-3" />
                            {d.ml.prob_4h_pct.toFixed(0)}%
                          </div>
                          <div className="text-[10px] text-zinc-500">12h {d.ml.prob_12h_pct.toFixed(0)}%</div>
                        </div>
                      ) : (
                        <span className="text-[10px] text-zinc-600">—</span>
                      )}
                    </div>

                    {/* 7. Quiet Watch ★ */}
                    <div className="flex items-center justify-center">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleWatch({ id: d.id, name: d.name, low: d.low });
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
