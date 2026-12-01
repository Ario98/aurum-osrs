import { useEffect, useState } from 'react';
import { Activity, Brain, ChevronDown, ChevronUp, Flame, Star, TrendingUp, Zap } from 'lucide-react';
import { api } from '../api/client';
import type { MarketPulseItem, MarketPulseResponse } from '../types';
import { formatGp, formatSignedGp, wikiIconUrl } from '../utils/format';

type PulseTab = 'volume_spikes' | 'fresh_dumps' | 'buying_pressure';

interface Props {
  members: boolean;
  tickVersion: number;
  starredIds: Set<number>;
  onToggleWatch: (item: { id: number; name: string; low?: number | null }) => Promise<void>;
  onOpenChart: (itemId: number) => void;
}

const PULSE_TABS: { key: PulseTab; label: string; desc: string }[] = [
  { key: 'volume_spikes', label: 'Volume Spikes', desc: '≥ 2.2× normal 24h trading pace' },
  { key: 'fresh_dumps', label: 'Fresh Dumps', desc: 'Steep drop with live quote < 15m old' },
  { key: 'buying_pressure', label: 'Buying Surge', desc: 'Strongest instant-buy pressure (OFI)' },
];

export function MarketPulseStrip({ members, tickVersion, starredIds, onToggleWatch, onOpenChart }: Props) {
  const [tab, setTab] = useState<PulseTab>('volume_spikes');
  const [pulse, setPulse] = useState<MarketPulseResponse | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .marketPulse(members, 6)
      .then((d) => {
        if (!cancelled) setPulse(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [members, tickVersion]);

  const activeItems: MarketPulseItem[] = pulse ? pulse[tab] : [];

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-[#0a0a0f] px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-200">
            <Activity className="h-3.5 w-3.5 text-amber-400" />
            <span>Market Pulse</span>
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-white/[0.07] bg-[#060609] p-0.5">
            {PULSE_TABS.map((t) => {
              const count = pulse ? pulse[t.key].length : 0;
              const active = tab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setTab(t.key);
                    if (collapsed) setCollapsed(false);
                  }}
                  title={t.desc}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    active ? 'bg-white/[0.11] text-white' : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  {t.key === 'volume_spikes' && <Zap className="h-3 w-3 text-amber-400" />}
                  {t.key === 'fresh_dumps' && <Flame className="h-3 w-3 text-rose-400" />}
                  {t.key === 'buying_pressure' && <TrendingUp className="h-3 w-3 text-emerald-400" />}
                  <span>{t.label}</span>
                  <span className="rounded bg-white/[0.07] px-1 text-[9px] font-mono-num text-zinc-400">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0d0d13] px-2 py-1 text-[10px] font-semibold text-zinc-400 hover:text-zinc-100 transition"
        >
          {collapsed ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
          <span>{collapsed ? 'Show' : 'Hide'}</span>
        </button>
      </div>

      {!collapsed && (
        <div className="mt-2.5">
          {activeItems.length === 0 ? (
            <div className="py-2 text-[11px] text-zinc-500">
              No high-confidence anomalies detected in this feed right now — scanning 4,600+ GE items live.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
              {activeItems.map((it) => {
                const watched = starredIds.has(it.id);
                const headline =
                  tab === 'volume_spikes'
                    ? `${it.volume_spike_ratio.toFixed(1)}× vol`
                    : tab === 'fresh_dumps'
                      ? `-${Math.abs(it.dump_drop_pct || it.zscore_24h).toFixed(1)}%`
                      : `+${Math.round(it.ofi_1h * 100)}% OFI`;
                const headlineCls =
                  tab === 'volume_spikes'
                    ? 'border-amber-500/30 bg-amber-500/12 text-amber-300'
                    : tab === 'fresh_dumps'
                      ? 'border-rose-500/30 bg-rose-500/12 text-rose-300'
                      : 'border-emerald-500/30 bg-emerald-500/12 text-emerald-300';

                return (
                  <div
                    key={it.id}
                    onClick={() => onOpenChart(it.id)}
                    className="group flex cursor-pointer flex-col justify-between gap-1.5 rounded-xl border border-white/[0.07] bg-[#06060a] p-2.5 transition hover:border-white/[0.2] hover:bg-[#0d0d14]"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {it.icon && (
                          <img src={wikiIconUrl(it.icon)} alt="" className="h-4 w-4 shrink-0 object-contain" />
                        )}
                        <span className="truncate text-[11px] font-bold text-zinc-100">{it.name}</span>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleWatch({ id: it.id, name: it.name, low: it.low });
                        }}
                        title={watched ? 'Unpin from Watch Bar' : 'Pin to Watch Bar'}
                        className={`shrink-0 rounded p-0.5 transition ${
                          watched ? 'text-amber-300' : 'text-zinc-600 opacity-60 hover:text-amber-300 group-hover:opacity-100'
                        }`}
                      >
                        <Star className={`h-3 w-3 ${watched ? 'fill-current' : ''}`} />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-1 font-mono-num text-[10px]">
                      <span className={`rounded border px-1.5 py-0.5 font-bold ${headlineCls}`}>{headline}</span>
                      <span className={`font-semibold ${it.net_margin > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {formatSignedGp(it.net_margin, true)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-1 font-mono-num text-[10px] text-zinc-500">
                      <span className="truncate">
                        {formatGp(it.low, true)} → <span className="text-amber-300/90">{formatGp(it.high, true)}</span>
                      </span>
                      {it.ml && (
                        <span
                          className={`inline-flex shrink-0 items-center gap-0.5 font-semibold ${
                            it.ml.prob_12h_pct >= 60 ? 'text-cyan-300' : 'text-zinc-400'
                          }`}
                        >
                          <Brain className="h-2.5 w-2.5" />
                          {it.ml.prob_12h_pct.toFixed(0)}%
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
