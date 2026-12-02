import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  Clock,
  Copy,
  ExternalLink,
  Globe,
  Moon,
  Plus,
  Sparkles,
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { InfoTooltip } from '../components/InfoTooltip';
import { SleepFlightChart, SleepMiniSpark } from '../components/SleepFlightChart';
import type {
  OvernightFlip,
  OvernightPick,
  OvernightPicksResponse,
  OvernightResponse,
  OvernightStyle,
  OvernightTierKey,
} from '../types';
import { formatGp, formatSignedGp, wikiIconUrl } from '../utils/format';
import {
  COMMON_TIMEZONES,
  detectBrowserTimezone,
  formatHour24,
  getTimezoneOffsetMinutes,
  getTimezoneShortLabel,
  resolveEffectiveTimezone,
} from '../utils/timezone';

const STYLES: { key: OvernightStyle; label: string; desc: string }[] = [
  { key: 'safe', label: 'Safe Sleep', desc: 'Fastest overnight fill, tight ranges & alch-floor safety' },
  { key: 'balanced', label: 'Balanced', desc: 'ML 12h + diurnal curve optimal blend of fill odds & profit' },
  { key: 'high_margin', label: 'High Margin', desc: 'Bigger GP swings per slot targeting peak daytime exits' },
];

const TIER_ORDER: OvernightTierKey[] = ['safe', 'balanced', 'bold'];

const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);

type SortField =
  | 'default'
  | 'name'
  | 'buy_price'
  | 'est_net_profit'
  | 'net_roi_pct'
  | 'diurnal_swing_pct'
  | 'ml_prob_12h';

interface Props {
  cashStack: number;
  members: boolean;
  mlBoost: boolean;
  onToggleMlBoost: () => void;
  starredIds: Set<number>;
  tickVersion: number;
  timezoneSetting: string;
  bedHour: number;
  wakeHour: number;
  onUpdateSchedule: (next: { timezone?: string; bed_hour?: number; wake_hour?: number }) => void;
  picksData: OvernightPicksResponse | null;
  onRefreshPicks: () => Promise<void>;
  onToggleWatch: (item: { id: number; name: string; low?: number | null }) => Promise<void>;
  onOpenChart: (itemId: number) => void;
  onOpenMlLab: () => void;
}

function tierBadgeStyle(tier: OvernightTierKey): string {
  if (tier === 'safe') return 'border-emerald-400/35 bg-emerald-500/12 text-emerald-300';
  if (tier === 'bold') return 'border-amber-400/35 bg-amber-500/12 text-amber-300';
  return 'border-cyan-400/35 bg-cyan-500/12 text-cyan-200';
}

function fillBadgeStyle(fc: 'HIGH' | 'MEDIUM' | 'PATIENT'): string {
  if (fc === 'HIGH') return 'text-emerald-400';
  if (fc === 'MEDIUM') return 'text-amber-300';
  return 'text-zinc-400';
}

export function Overnight({
  cashStack,
  members,
  mlBoost,
  onToggleMlBoost,
  starredIds,
  tickVersion,
  timezoneSetting,
  bedHour,
  wakeHour,
  onUpdateSchedule,
  picksData,
  onRefreshPicks,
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

  // Master-detail selected item + active tier inside Flight Plan card
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [customFlip, setCustomFlip] = useState<OvernightFlip | null>(null);
  const [loadingCustom, setLoadingCustom] = useState(false);
  const [activeTier, setActiveTier] = useState<OvernightTierKey>('balanced');
  const [savingPickId, setSavingPickId] = useState<number | null>(null);

  // Sleep schedule popover
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const scheduleRef = useRef<HTMLDivElement | null>(null);

  const slots = members ? 8 : 3;
  const effectiveTz = useMemo(() => resolveEffectiveTimezone(timezoneSetting), [timezoneSetting]);
  const browserTz = useMemo(() => detectBrowserTimezone(), []);
  const tzOffsetMin = useMemo(() => getTimezoneOffsetMinutes(effectiveTz), [effectiveTz]);
  const tzShort = useMemo(() => getTimezoneShortLabel(effectiveTz), [effectiveTz]);

  // Close schedule popover on outside click
  useEffect(() => {
    if (!scheduleOpen) return;
    const onClick = (e: MouseEvent) => {
      if (scheduleRef.current && !scheduleRef.current.contains(e.target as Node)) {
        setScheduleOpen(false);
      }
    };
    window.addEventListener('mousedown', onClick);
    return () => window.removeEventListener('mousedown', onClick);
  }, [scheduleOpen]);

  // Keep Flight Plan default tier aligned when top style changes
  useEffect(() => {
    setActiveTier(style === 'safe' ? 'safe' : style === 'high_margin' ? 'bold' : 'balanced');
  }, [style]);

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
        bed_hour: bedHour,
        wake_hour: wakeHour,
        tz_offset_min: tzOffsetMin,
      });
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [cashStack, slots, style, members, mlBoost, bedHour, wakeHour, tzOffsetMin]);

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
      return ((a[sortBy] as number) - (b[sortBy] as number)) * mul;
    });
    return list;
  }, [data?.flips, sortBy, sortDir]);

  // Default highlight to #1 ranked item if nothing selected yet
  useEffect(() => {
    if (selectedItemId === null && sortedFlips.length > 0) {
      setSelectedItemId(sortedFlips[0].item_id);
    }
  }, [selectedItemId, sortedFlips]);

  // Resolve active Flight Plan flip (either from top-24 list or on-demand item plan for custom Tonight's Picks)
  const listMatch = useMemo(
    () => sortedFlips.find((f) => f.item_id === selectedItemId) ?? null,
    [sortedFlips, selectedItemId],
  );

  useEffect(() => {
    if (!selectedItemId || listMatch) {
      setCustomFlip(null);
      return;
    }
    let cancelled = false;
    setLoadingCustom(true);
    api
      .overnightItemPlan(selectedItemId, {
        cash_stack: cashStack,
        slots,
        style,
        bed_hour: bedHour,
        wake_hour: wakeHour,
        tz_offset_min: tzOffsetMin,
      })
      .then((res) => {
        if (!cancelled) setCustomFlip(res.flip);
      })
      .catch(() => {
        if (!cancelled) {
          setCustomFlip(null);
          if (sortedFlips.length > 0) setSelectedItemId(sortedFlips[0].item_id);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingCustom(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedItemId, listMatch, cashStack, slots, style, bedHour, wakeHour, tzOffsetMin, sortedFlips]);

  const activeFlip: OvernightFlip | null = listMatch || customFlip || sortedFlips[0] || null;

  const picksMap = useMemo(() => {
    const m = new Map<number, OvernightPick>();
    for (const p of picksData?.picks || []) {
      m.set(p.item_id, p);
    }
    return m;
  }, [picksData]);

  const copyPrice = (e: React.MouseEvent, key: string, val: number) => {
    e.stopPropagation();
    if (!val || val <= 0) return;
    navigator.clipboard.writeText(String(Math.round(val)));
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1000);
  };

  const handleSavePick = async (flip: OvernightFlip, tierKey: OvernightTierKey) => {
    const tierObj = flip.tiers?.[tierKey];
    setSavingPickId(flip.item_id);
    try {
      await api.upsertOvernightPick({
        item_id: flip.item_id,
        tier: tierKey,
        buy_price: tierObj ? tierObj.buy_price : flip.buy_price,
        sell_price: tierObj ? tierObj.sell_price : flip.sell_price,
        quantity: tierObj ? tierObj.quantity : flip.quantity,
        best_sell_hour_local: flip.best_sell_hour_local,
        bed_hour: bedHour,
        wake_hour: wakeHour,
        tz_offset_min: tzOffsetMin,
      });
      await onRefreshPicks();
    } finally {
      setSavingPickId(null);
    }
  };

  const handleRemovePick = async (e: React.MouseEvent, itemId: number) => {
    e.stopPropagation();
    setSavingPickId(itemId);
    try {
      await api.removeOvernightPick(itemId);
      await onRefreshPicks();
    } finally {
      setSavingPickId(null);
    }
  };

  const handleQuickToggleRowPick = async (e: React.MouseEvent, flip: OvernightFlip) => {
    e.stopPropagation();
    if (picksMap.has(flip.item_id)) {
      await handleRemovePick(e, flip.item_id);
    } else {
      const defTier: OvernightTierKey = style === 'safe' ? 'safe' : style === 'high_margin' ? 'bold' : 'balanced';
      await handleSavePick(flip, defTier);
    }
  };

  const handleClearPicks = async () => {
    await api.clearOvernightPicks();
    await onRefreshPicks();
  };

  const schedule = data?.schedule ?? null;
  const phaseBadgeCls =
    schedule?.phase === 'buy_window'
      ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-300'
      : schedule?.phase === 'morning_sell'
        ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
        : schedule?.phase === 'sleeping'
          ? 'border-indigo-400/35 bg-indigo-500/15 text-indigo-200'
          : 'border-white/[0.09] bg-[#0a0a0e] text-zinc-300';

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

  const gridCols = 'grid-cols-[1.85fr_1.45fr_0.95fr_1.3fr_0.75fr_60px]';
  const picks = picksData?.picks || [];
  const picksSummary = picksData?.summary;

  return (
    <div className="space-y-3.5">
      {/* ===================================================================== */}
      {/* 1. CLEAN TOP BAR: Style + ML Boost | Live Phase + Sleep Schedule      */}
      {/* ===================================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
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

          {data?.ml_meta?.loaded ? (
            <button
              type="button"
              onClick={onToggleMlBoost}
              title={
                data.ml_meta.validated
                  ? 'Toggle 12h ML fusion (boosts high-conviction 12h odds & penalizes weak ML)'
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
        </div>

        {/* Right: Live Sleep Phase + Compact Sleep Schedule Control */}
        <div className="flex flex-wrap items-center gap-2">
          {schedule && (
            <div
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-semibold ${phaseBadgeCls}`}
              title={schedule.phase_sublabel}
            >
              {schedule.phase === 'buy_window' ? (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
              ) : schedule.phase === 'morning_sell' ? (
                <Sun className="h-3.5 w-3.5 text-amber-300" />
              ) : (
                <Clock className="h-3.5 w-3.5 opacity-75" />
              )}
              <span>{schedule.phase_label}</span>
            </div>
          )}

          {/* Compact Bed/Wake & Timezone Popover */}
          <div ref={scheduleRef} className="relative">
            <button
              type="button"
              onClick={() => setScheduleOpen((v) => !v)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[11px] font-mono-num font-semibold transition ${
                scheduleOpen
                  ? 'border-indigo-400/45 bg-indigo-500/15 text-indigo-100'
                  : 'border-white/[0.09] bg-[#0a0a0e] text-zinc-200 hover:border-indigo-400/35 hover:text-white'
              }`}
              title="Set your Bedtime, Wake Time & Timezone"
            >
              <Moon className="h-3.5 w-3.5 text-indigo-300" />
              <span>
                {formatHour24(bedHour)} → {formatHour24(wakeHour)}
              </span>
              <span className="font-sans text-[10px] text-zinc-400">
                {tzShort}
                {timezoneSetting === 'auto' ? '' : ' · Manual'}
              </span>
              <ChevronDown className="h-3 w-3 text-zinc-500" />
            </button>

            {scheduleOpen && (
              <div className="absolute right-0 top-full z-40 mt-2 w-72 rounded-2xl border border-white/[0.12] bg-[#0d0e15] p-4 shadow-2xl shadow-black/80 space-y-3.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-100">
                    <Globe className="h-3.5 w-3.5 text-indigo-300" />
                    <span>Sleep Schedule &amp; Timezone</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setScheduleOpen(false)}
                    className="rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
                      <Moon className="h-3 w-3" /> Bedtime
                    </span>
                    <select
                      value={bedHour}
                      onChange={(e) => onUpdateSchedule({ bed_hour: Number(e.target.value) })}
                      className="w-full rounded-lg border border-white/[0.1] bg-[#06070c] px-2.5 py-1.5 font-mono-num text-xs text-zinc-100 focus:border-indigo-400/50 focus:outline-none"
                    >
                      {HOURS_24.map((h) => (
                        <option key={h} value={h}>
                          {formatHour24(h)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                      <Sun className="h-3 w-3" /> Wake Up
                    </span>
                    <select
                      value={wakeHour}
                      onChange={(e) => onUpdateSchedule({ wake_hour: Number(e.target.value) })}
                      className="w-full rounded-lg border border-white/[0.1] bg-[#06070c] px-2.5 py-1.5 font-mono-num text-xs text-zinc-100 focus:border-amber-400/50 focus:outline-none"
                    >
                      {HOURS_24.map((h) => (
                        <option key={h} value={h}>
                          {formatHour24(h)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Timezone
                  </span>
                  <select
                    value={timezoneSetting || 'auto'}
                    onChange={(e) => onUpdateSchedule({ timezone: e.target.value })}
                    className="w-full rounded-lg border border-white/[0.1] bg-[#06070c] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-indigo-400/50 focus:outline-none"
                  >
                    {COMMON_TIMEZONES.map((tz) => (
                      <option key={tz.value} value={tz.value}>
                        {tz.value === 'auto' ? `Auto (${browserTz})` : tz.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="rounded-lg border border-white/[0.06] bg-[#06070c] px-2.5 py-2 text-[10.5px] leading-relaxed text-zinc-400">
                  30-day hourly curves shift into <strong className="text-zinc-200">{effectiveTz}</strong> ({tzShort})
                  to target your <strong className="text-amber-300">morning &amp; daytime</strong> peaks.
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* 2. LIGHTWEIGHT "TONIGHT'S PICKS" STRIP (Persisted in SQLite)          */}
      {/* ===================================================================== */}
      {picks.length > 0 && picksSummary && (
        <div className="relative overflow-hidden rounded-2xl border border-indigo-400/25 bg-gradient-to-r from-[#0c1020] via-[#0a0c14] to-[#0a0a0e] px-4 py-3">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-indigo-400/60 to-transparent" />
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="flex items-center gap-1.5 font-bold text-indigo-200">
                <Moon className="h-3.5 w-3.5 text-indigo-300" />
                Tonight&apos;s Picks
                <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-1.5 py-0.5 font-mono-num text-[10px] text-indigo-200">
                  {picks.length} / {slots} slots
                </span>
              </span>
              <span className="font-mono-num text-[11px] text-zinc-400">
                Committed <strong className="text-zinc-100">{formatGp(picksSummary.total_capital, true)}</strong>
              </span>
              <span className="font-mono-num text-[11px] text-zinc-400">
                Est. Morning Net{' '}
                <strong className={picksSummary.total_est_profit >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {formatSignedGp(picksSummary.total_est_profit, true)} ({picksSummary.avg_roi_pct >= 0 ? '+' : ''}
                  {picksSummary.avg_roi_pct.toFixed(1)}%)
                </strong>
              </span>
            </div>

            <button
              type="button"
              onClick={handleClearPicks}
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[10.5px] font-semibold text-zinc-400 transition hover:border-rose-500/35 hover:bg-rose-500/10 hover:text-rose-300"
              title="Clear all saved picks for a fresh morning reset"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear Morning</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {picks.map((pick) => {
              const isSelected = activeFlip?.item_id === pick.item_id;
              const inMorningSell = schedule?.phase === 'morning_sell';
              return (
                <div
                  key={pick.item_id}
                  onClick={() => {
                    setSelectedItemId(pick.item_id);
                    setActiveTier(pick.tier);
                  }}
                  className={`group flex cursor-pointer items-center gap-2.5 rounded-xl border px-2.5 py-1.5 transition ${
                    isSelected
                      ? 'border-cyan-400/45 bg-cyan-500/10'
                      : 'border-white/[0.08] bg-[#06070c]/90 hover:border-white/[0.18]'
                  }`}
                >
                  {pick.icon && (
                    <img src={wikiIconUrl(pick.icon)} alt="" className="h-5 w-5 shrink-0 object-contain" />
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="max-w-[130px] truncate text-[11.5px] font-semibold text-zinc-100">
                        {pick.item_name}
                      </span>
                      <span
                        className={`rounded border px-1 py-[0.5px] text-[9px] font-bold uppercase ${tierBadgeStyle(pick.tier)}`}
                      >
                        {pick.tier === 'balanced' ? 'Med' : pick.tier}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 font-mono-num text-[10px]">
                      <button
                        type="button"
                        onClick={(e) => copyPrice(e, `pb-${pick.item_id}`, pick.buy_price)}
                        title="Copy saved Buy price"
                        className="text-zinc-200 hover:text-white"
                      >
                        {copiedKey === `pb-${pick.item_id}` ? '✓' : formatGp(pick.buy_price, true)}
                      </button>
                      <span className="text-zinc-600">→</span>
                      <button
                        type="button"
                        onClick={(e) => copyPrice(e, `ps-${pick.item_id}`, pick.sell_price)}
                        title="Copy saved Sell price"
                        className="text-amber-300 hover:text-amber-200"
                      >
                        {copiedKey === `ps-${pick.item_id}` ? '✓' : formatGp(pick.sell_price, true)}
                      </button>
                      <span className="text-emerald-400 font-semibold">
                        {formatSignedGp(pick.est_net_profit, true)}
                      </span>
                      {pick.best_sell_hour_local !== null && (
                        <span
                          className={`rounded px-1 text-[9.5px] ${
                            inMorningSell
                              ? 'bg-amber-500/20 text-amber-200 font-bold'
                              : 'text-zinc-500'
                          }`}
                        >
                          Sell ~{formatHour24(pick.best_sell_hour_local)}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => handleRemovePick(e, pick.item_id)}
                    className="rounded p-0.5 text-zinc-600 transition hover:bg-white/[0.08] hover:text-rose-300"
                    title="Remove from Tonight's Picks"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* 3. MASTER-DETAIL SPLIT VIEW: Ranked List (Left) + Flight Plan (Right) */}
      {/* ===================================================================== */}
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[1.35fr_1fr]">
        {/* LEFT PANE: Clean Scannable Ranked Overnight Table */}
        <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#0a0a0e]">
          <div className="min-w-[740px]">
            <div
              className={`grid ${gridCols} items-center gap-2.5 rounded-t-2xl border-b border-white/[0.07] bg-[#08080b] px-3.5 py-2.5`}
            >
              <SortHeader field="name" label="Item" align="left" />
              <SortHeader field="buy_price" label="Night Bid → Sell" align="left" />
              <div className="flex items-center justify-end gap-1.5">
                <SortHeader field="est_net_profit" label="Profit" />
                <button
                  type="button"
                  onClick={() => toggleSort('net_roi_pct')}
                  className={`text-[9px] font-semibold uppercase tracking-wider ${
                    sortBy === 'net_roi_pct' ? 'text-amber-400' : 'text-zinc-600 hover:text-zinc-300'
                  }`}
                >
                  /ROI
                </button>
              </div>
              <div className="flex items-center gap-1">
                <SortHeader field="diurnal_swing_pct" label="Sleep→Day · Sell" align="left" />
                <InfoTooltip
                  title="30-Day Local Sleep-to-Day Curve"
                  text="Shaded indigo band = your Sleep window. Amber dot = best historical sell hour during your awake morning/day."
                />
              </div>
              <SortHeader field="ml_prob_12h" label="AI 12h" />
              <span className="text-center text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
                Pick
              </span>
            </div>

            {sortedFlips.length === 0 ? (
              <div className="flex h-72 items-center justify-center px-6 text-center text-xs text-zinc-500">
                {loading
                  ? 'Computing timezone-shifted Sleep→Day curves & ML 12h odds...'
                  : 'No overnight flips matched right now — try Balanced style or adjust your Cash Stack.'}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.04]">
                {sortedFlips.map((flip) => {
                  const isSelected = activeFlip?.item_id === flip.item_id;
                  const savedPick = picksMap.get(flip.item_id);
                  const ml = flip.ml;

                  return (
                    <div
                      key={flip.item_id}
                      onClick={() => {
                        setSelectedItemId(flip.item_id);
                        if (savedPick) {
                          setActiveTier(savedPick.tier);
                        } else {
                          setActiveTier(style === 'safe' ? 'safe' : style === 'high_margin' ? 'bold' : 'balanced');
                        }
                      }}
                      className={`group relative grid cursor-pointer ${gridCols} items-center gap-2.5 px-3.5 py-2.5 text-xs transition-colors ${
                        isSelected
                          ? 'bg-gradient-to-r from-indigo-500/[0.12] via-cyan-500/[0.05] to-transparent'
                          : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      {isSelected && (
                        <span className="pointer-events-none absolute inset-y-0 left-0 w-[2.5px] bg-gradient-to-b from-indigo-400 via-cyan-400 to-amber-300" />
                      )}

                      {/* 1. Item */}
                      <div className="flex items-center gap-2.5 min-w-0">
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
                          <div
                            className={`truncate font-semibold transition ${
                              isSelected ? 'text-white' : 'text-zinc-100 group-hover:text-amber-300'
                            }`}
                          >
                            {flip.item_name}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] font-mono-num text-zinc-500">
                            <span>{flip.quantity.toLocaleString()}x</span>
                            {flip.alch_protected && <span className="text-emerald-400/90">· Alch</span>}
                            {flip.is_tax_exempt && <span className="text-emerald-400/90">· 0% tax</span>}
                            {flip.is_mega_rare_capped && <span className="text-amber-300/90">· 5M cap</span>}
                          </div>
                        </div>
                      </div>

                      {/* 2. Buy -> Sell */}
                      <div className="font-mono-num">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={(e) => copyPrice(e, `ob-${flip.item_id}`, flip.buy_price)}
                            title="Copy Buy offer"
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-semibold text-zinc-100 hover:bg-white/[0.08]"
                          >
                            <span>{formatGp(flip.buy_price, true)}</span>
                            {copiedKey === `ob-${flip.item_id}` ? (
                              <Check className="h-2.5 w-2.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-0 group-hover:opacity-100" />
                            )}
                          </button>
                          <ArrowRight className="h-3 w-3 shrink-0 text-zinc-600" />
                          <button
                            type="button"
                            onClick={(e) => copyPrice(e, `os-${flip.item_id}`, flip.sell_price)}
                            title="Copy Sell offer"
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-semibold text-amber-300 hover:bg-amber-500/10"
                          >
                            <span>{formatGp(flip.sell_price, true)}</span>
                            {copiedKey === `os-${flip.item_id}` ? (
                              <Check className="h-2.5 w-2.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-2.5 w-2.5 text-zinc-600 opacity-0 group-hover:opacity-100" />
                            )}
                          </button>
                        </div>
                        <div className="mt-0.5 pl-1 text-[10px] text-zinc-500">
                          Net <span className="text-emerald-400">{formatSignedGp(flip.net_margin_unit, true)}</span>/ea
                        </div>
                      </div>

                      {/* 3. Est Profit / ROI */}
                      <div className="text-right font-mono-num">
                        <div className="font-bold text-emerald-400">
                          {formatSignedGp(flip.est_net_profit, true)}
                        </div>
                        <div className="mt-0.5 text-[10px] text-zinc-400">
                          +{flip.net_roi_pct.toFixed(1)}%
                        </div>
                      </div>

                      {/* 4. Inline 24h Sleep->Day Sparkline + Best Sell Time */}
                      <div className="flex flex-col gap-0.5">
                        <SleepMiniSpark
                          curve={flip.hourly_curve}
                          bestBuyHour={flip.best_buy_hour_local}
                          bestSellHour={flip.best_sell_hour_local}
                        />
                        <div className="flex items-center gap-1.5 font-mono-num text-[10px]">
                          <span
                            className={
                              flip.sell_timing_bucket === 'morning'
                                ? 'font-semibold text-amber-300'
                                : 'text-sky-300'
                            }
                          >
                            {flip.sell_timing_bucket === 'morning' ? '☀' : '◐'}{' '}
                            {formatHour24(flip.best_sell_hour_local)}
                          </span>
                          {flip.has_diurnal_data && (
                            <span
                              className={
                                flip.diurnal_swing_pct >= 0.3
                                  ? 'text-emerald-400/90'
                                  : flip.diurnal_swing_pct < 0
                                    ? 'text-rose-400/80'
                                    : 'text-zinc-500'
                              }
                            >
                              {flip.diurnal_swing_pct >= 0 ? '+' : ''}
                              {flip.diurnal_swing_pct.toFixed(1)}%
                            </span>
                          )}
                        </div>
                      </div>

                      {/* 5. AI 12h */}
                      <div className="text-right font-mono-num">
                        {ml ? (
                          <>
                            <div
                              className={`font-bold ${
                                ml.prob_12h_pct >= 70
                                  ? 'text-cyan-300'
                                  : ml.prob_12h_pct >= 55
                                    ? 'text-amber-200'
                                    : 'text-rose-400'
                              }`}
                            >
                              {Math.round(ml.prob_12h_pct)}%
                            </div>
                            <div className="mt-0.5 text-[10px] text-zinc-500">
                              {ml.pred_12h_roi_pct >= 0 ? '+' : ''}
                              {ml.pred_12h_roi_pct.toFixed(1)}%
                            </div>
                          </>
                        ) : (
                          <span className="text-zinc-600">—</span>
                        )}
                      </div>

                      {/* 6. Pick Toggle */}
                      <div className="flex justify-center">
                        <button
                          type="button"
                          disabled={savingPickId === flip.item_id}
                          onClick={(e) => handleQuickToggleRowPick(e, flip)}
                          title={savedPick ? "Remove from Tonight's Picks" : "Add to Tonight's Picks"}
                          className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[10.5px] font-bold transition ${
                            savedPick
                              ? 'border-indigo-400/45 bg-indigo-500/20 text-indigo-200 hover:border-rose-400/40 hover:bg-rose-500/15 hover:text-rose-200'
                              : 'border-white/[0.1] bg-[#12121a] text-zinc-300 hover:border-cyan-400/45 hover:bg-cyan-500/15 hover:text-cyan-200'
                          }`}
                        >
                          {savedPick ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                          <span>{savedPick ? 'In' : 'Pick'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT PANE: Sticky Flagship "Sleep Flight Plan" Inspector */}
        <div className="xl:sticky xl:top-20">
          {loadingCustom && !activeFlip ? (
            <div className="flex h-80 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#0a0a0e] text-xs text-zinc-500">
              Loading Sleep Flight Plan...
            </div>
          ) : activeFlip ? (
            (() => {
              const selectedTierObj =
                activeFlip.tiers?.[activeTier] ||
                activeFlip.tiers?.balanced || {
                  tier: activeTier,
                  label: 'Balanced',
                  hint: 'Optimal overnight setup',
                  buy_price: activeFlip.buy_price,
                  sell_price: activeFlip.sell_price,
                  quantity: activeFlip.quantity,
                  tax_per_unit: activeFlip.tax_per_unit,
                  total_tax: activeFlip.total_tax,
                  net_margin_unit: activeFlip.net_margin_unit,
                  net_roi_pct: activeFlip.net_roi_pct,
                  est_net_profit: activeFlip.est_net_profit,
                  capital_required: activeFlip.capital_required,
                  fill_confidence: activeFlip.fill_confidence,
                };
              const existingPick = picksMap.get(activeFlip.item_id);
              const isExactPickSaved = existingPick && existingPick.tier === activeTier;
              const isWatched = starredIds.has(activeFlip.item_id);
              const ml = activeFlip.ml;

              return (
                <div className="relative overflow-hidden rounded-2xl border border-indigo-400/25 bg-gradient-to-br from-[#0c1020] via-[#090a12] to-[#0a0a0e] p-4 shadow-[0_0_44px_rgba(99,102,241,0.11)] space-y-3.5">
                  {/* Luminous top gradient hairline & ambient corner glow */}
                  <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-400/75 to-transparent" />
                  <div className="pointer-events-none absolute -right-16 -top-16 h-40 w-40 rounded-full bg-indigo-500/[0.11] blur-2xl" />

                  {/* Header: Item + Quick Actions */}
                  <div className="relative flex items-start justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/[0.1] bg-[#131420]">
                        {activeFlip.icon && (
                          <img
                            src={wikiIconUrl(activeFlip.icon)}
                            alt={activeFlip.item_name}
                            className="h-7 w-7 object-contain"
                          />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <h2 className="truncate text-sm font-bold tracking-tight text-white">
                            {activeFlip.item_name}
                          </h2>
                          <span
                            className={`shrink-0 rounded-md border px-1.5 py-[1px] text-[9.5px] font-bold uppercase ${
                              activeFlip.overnight_risk === 'LOW'
                                ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-300'
                                : activeFlip.overnight_risk === 'MODERATE'
                                  ? 'border-amber-400/35 bg-amber-500/12 text-amber-200'
                                  : 'border-rose-400/35 bg-rose-500/12 text-rose-300'
                            }`}
                          >
                            {activeFlip.overnight_risk === 'LOW'
                              ? 'Safe'
                              : activeFlip.overnight_risk === 'MODERATE'
                                ? 'Medium'
                                : 'Swing'}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] font-mono-num text-zinc-400">
                          <span className="text-amber-300 font-semibold">{activeFlip.sell_window_label}</span>
                          <span>· Safety {activeFlip.safety_score}</span>
                          <span>· 8h vol {formatGp(activeFlip.est_8h_volume, true)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onToggleWatch({
                            id: activeFlip.item_id,
                            name: activeFlip.item_name,
                            low: activeFlip.live_low,
                          })
                        }
                        title={isWatched ? 'Remove from Watch Bar' : 'Pin to Watch Bar'}
                        className={`rounded-lg border p-1.5 transition ${
                          isWatched
                            ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                            : 'border-white/[0.08] bg-[#06070c] text-zinc-400 hover:text-amber-300'
                        }`}
                      >
                        <Star className={`h-3.5 w-3.5 ${isWatched ? 'fill-current' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenChart(activeFlip.item_id)}
                        title="Open full interactive chart page"
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#06070c] px-2.5 py-1.5 text-[11px] font-semibold text-zinc-200 transition hover:border-cyan-400/45 hover:text-cyan-200"
                      >
                        <span>Chart</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* 24-Hour Sleep-to-Day Visual Flight Chart */}
                  <div className="relative space-y-1.5">
                    <div className="flex items-center justify-between px-0.5">
                      <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-indigo-200/90">
                        <Sparkles className="h-3 w-3 text-cyan-300" />
                        <span>Sleep-to-Day Flight Plan ({tzShort})</span>
                        <InfoTooltip
                          title="How Your Sleep Flight Plan Works"
                          text="Shows this item's 30-day average hourly price wave shifted into your local clock. Indigo = your sleep window, warm amber = morning sell priority window, cyan dashed line = ML 12h predicted target. Hover any hour to inspect."
                          align="right"
                        />
                      </div>
                      <span className="font-mono-num text-[10px] text-zinc-400">
                        Buy ~{formatHour24(activeFlip.best_buy_hour_local)} → Sell ~
                        {formatHour24(activeFlip.best_sell_hour_local)}
                      </span>
                    </div>

                    <SleepFlightChart
                      flip={activeFlip}
                      schedule={schedule}
                      selectedTier={selectedTierObj}
                    />
                  </div>

                  {/* Interactive 3-Tier Pricing Ladder (Safe / Balanced / Bold) */}
                  <div className="relative space-y-2">
                    <div className="flex items-center justify-between px-0.5">
                      <span className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-zinc-300">
                        <span>Choose Price Strategy</span>
                        <InfoTooltip
                          title="Safe vs. Balanced vs. Bold Pricing"
                          text="Safe jumps the front of the live bid for fastest overnight fill & easy morning exit. Balanced fuses your 30d diurnal peak with the ML 12h target. Bold bids deeper for the sleep trough and targets the full daytime peak."
                          align="right"
                        />
                      </span>
                      <span className="text-[10px] text-zinc-500">{selectedTierObj.hint}</span>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      {TIER_ORDER.map((tKey) => {
                        const t = activeFlip.tiers?.[tKey];
                        if (!t) return null;
                        const selected = activeTier === tKey;
                        const activeCls =
                          tKey === 'safe'
                            ? 'border-emerald-400/50 bg-emerald-500/12 shadow-[inset_0_1px_0_rgba(52,211,153,0.3)]'
                            : tKey === 'bold'
                              ? 'border-amber-400/50 bg-amber-500/12 shadow-[inset_0_1px_0_rgba(251,191,36,0.3)]'
                              : 'border-cyan-400/50 bg-cyan-500/12 shadow-[inset_0_1px_0_rgba(34,211,238,0.3)]';
                        return (
                          <button
                            key={tKey}
                            type="button"
                            onClick={() => setActiveTier(tKey)}
                            className={`rounded-xl border p-2.5 text-left transition ${
                              selected
                                ? activeCls
                                : 'border-white/[0.07] bg-[#06070c]/85 hover:border-white/[0.16]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[11px] font-bold text-white">{t.label}</span>
                              <span className={`text-[9px] font-bold uppercase ${fillBadgeStyle(t.fill_confidence)}`}>
                                {t.fill_confidence === 'HIGH'
                                  ? 'Fast'
                                  : t.fill_confidence === 'MEDIUM'
                                    ? 'Med'
                                    : 'Slow'}
                              </span>
                            </div>
                            <div className="mt-1 font-mono-num text-xs font-extrabold text-emerald-400">
                              {formatSignedGp(t.est_net_profit, true)}
                            </div>
                            <div className="font-mono-num text-[10px] text-zinc-400">
                              +{t.net_roi_pct.toFixed(1)}% · {t.quantity.toLocaleString()}x
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {/* Selected Tier Exact GE Execution Box (1-Click Copy) */}
                    <div className="rounded-xl border border-white/[0.08] bg-[#06070c] p-3 space-y-2.5">
                      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 font-mono-num">
                        <button
                          type="button"
                          onClick={(e) => copyPrice(e, `fp-b-${activeFlip.item_id}`, selectedTierObj.buy_price)}
                          className="rounded-lg border border-white/[0.07] bg-[#0b0d14] px-2.5 py-2 text-left transition hover:border-emerald-400/40"
                          title="Click to copy GE Buy offer"
                        >
                          <div className="flex items-center justify-between font-sans text-[9.5px] uppercase tracking-wider text-zinc-500">
                            <span>Buy Before Sleep</span>
                            {copiedKey === `fp-b-${activeFlip.item_id}` ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3 text-zinc-600" />
                            )}
                          </div>
                          <div className="mt-0.5 text-sm font-bold text-emerald-300">
                            {formatGp(selectedTierObj.buy_price)}
                          </div>
                        </button>

                        <ArrowRight className="h-4 w-4 text-zinc-600" />

                        <button
                          type="button"
                          onClick={(e) => copyPrice(e, `fp-s-${activeFlip.item_id}`, selectedTierObj.sell_price)}
                          className="rounded-lg border border-white/[0.07] bg-[#0b0d14] px-2.5 py-2 text-left transition hover:border-amber-400/40"
                          title="Click to copy GE Sell target"
                        >
                          <div className="flex items-center justify-between font-sans text-[9.5px] uppercase tracking-wider text-zinc-500">
                            <span>Sell ~{formatHour24(activeFlip.best_sell_hour_local)}</span>
                            {copiedKey === `fp-s-${activeFlip.item_id}` ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3 text-zinc-600" />
                            )}
                          </div>
                          <div className="mt-0.5 text-sm font-bold text-amber-300">
                            {formatGp(selectedTierObj.sell_price)}
                          </div>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2 font-mono-num text-[10.5px] text-zinc-400">
                        <span>
                          Qty <strong className="text-zinc-100">{selectedTierObj.quantity.toLocaleString()}x</strong> ·
                          Cost <strong className="text-zinc-100">{formatGp(selectedTierObj.capital_required, true)}</strong>
                        </span>
                        <span>
                          Tax −{formatGp(selectedTierObj.total_tax, true)} · Net{' '}
                          <strong className="text-emerald-400">
                            {formatSignedGp(selectedTierObj.est_net_profit, true)}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Compact ML 12h Intelligence Strip */}
                  {ml && (
                    <div className="relative flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/20 bg-cyan-500/[0.06] px-3 py-2 text-[11px]">
                      <div className="flex items-center gap-2">
                        <Brain className="h-3.5 w-3.5 text-cyan-300 shrink-0" />
                        <span className="font-semibold text-cyan-100">AI 12h</span>
                        <span
                          className={`font-mono-num font-extrabold ${
                            ml.prob_12h_pct >= 70
                              ? 'text-cyan-300'
                              : ml.prob_12h_pct >= 55
                                ? 'text-amber-200'
                                : 'text-rose-400'
                          }`}
                        >
                          {Math.round(ml.prob_12h_pct)}% odds
                        </span>
                      </div>
                      <div className="flex items-center gap-2 font-mono-num text-[10.5px] text-zinc-300">
                        {ml.target_12h_price && (
                          <span>
                            Target <strong className="text-white">{formatGp(ml.target_12h_price, true)}</strong>
                          </span>
                        )}
                        <span className={ml.pred_12h_roi_pct >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                          ({ml.pred_12h_roi_pct >= 0 ? '+' : ''}
                          {ml.pred_12h_roi_pct.toFixed(1)}%)
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Primary Action CTA: Pin chosen Tier into Tonight's Picks */}
                  <div className="relative flex items-center gap-2">
                    <button
                      type="button"
                      disabled={savingPickId === activeFlip.item_id}
                      onClick={() => handleSavePick(activeFlip, activeTier)}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition ${
                        isExactPickSaved
                          ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/20'
                          : 'border-cyan-400/45 bg-gradient-to-r from-indigo-500/25 via-cyan-500/25 to-emerald-500/20 text-white shadow-[0_0_20px_rgba(34,211,238,0.14)] hover:border-cyan-300/70'
                      }`}
                    >
                      {isExactPickSaved ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          <span>Saved in Tonight&apos;s Picks ({selectedTierObj.label})</span>
                        </>
                      ) : existingPick ? (
                        <>
                          <Sparkles className="h-3.5 w-3.5 text-cyan-300" />
                          <span>Update Tonight&apos;s Pick to {selectedTierObj.label}</span>
                        </>
                      ) : (
                        <>
                          <Plus className="h-3.5 w-3.5 text-cyan-300" />
                          <span>Add {selectedTierObj.label} to Tonight&apos;s Picks</span>
                        </>
                      )}
                    </button>

                    {existingPick && (
                      <button
                        type="button"
                        onClick={(e) => handleRemovePick(e, activeFlip.item_id)}
                        title="Remove from Tonight's Picks"
                        className="rounded-xl border border-white/[0.08] bg-[#06070c] p-2.5 text-zinc-400 transition hover:border-rose-400/40 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })()
          ) : (
            <div className="flex h-72 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#0a0a0e] p-6 text-center text-xs text-zinc-500">
              Select any overnight item on the left to inspect its 24-hour Sleep-to-Day Flight Plan.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
