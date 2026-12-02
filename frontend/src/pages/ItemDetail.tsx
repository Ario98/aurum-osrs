import { useEffect, useId, useRef, useState } from 'react';
import { createChart, ColorType, LineStyle, LineType, type ISeriesApi } from 'lightweight-charts';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Brain,
  Check,
  Copy,
  Moon,
  RefreshCw,
  Ruler,
  ShieldCheck,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { InfoTooltip } from '../components/InfoTooltip';
import { VolumeIndicator } from '../components/VolumeIndicator';
import type { ChartPoint, ItemMetrics } from '../types';
import { formatAge, formatGp, formatSignedGp, wikiIconUrl } from '../utils/format';

interface Props {
  itemId: number;
  backLabel: string;
  isStarred: boolean;
  isOvernightPick?: boolean;
  tickVersion: number;
  onBack: () => void;
  onToggleStar: (item: { id: number; name: string; low?: number | null }) => Promise<void>;
  onToggleOvernightPick?: (itemId: number) => Promise<void>;
}

type ChartWindow = 'live' | '24h' | '7d' | '30d' | '90d' | '1y';
type LowerPaneMode = 'volume_cvd' | 'ofi_wave';

interface MeasurePoint {
  ts: number;
  price: number;
}

const TIMEFRAMES: { key: ChartWindow; label: string; hint: string; windowSec: number; step: '5m' | '1h' | '6h' | '24h' }[] = [
  { key: 'live', label: 'LIVE', hint: 'Live 6h view (5m candles) — scroll left for continuous history', windowSec: 6 * 3600, step: '5m' },
  { key: '24h', label: '24H', hint: '24h view (5m candles) — scroll left for deeper history', windowSec: 24 * 3600, step: '5m' },
  { key: '7d', label: '7D', hint: '7d view (1h candles) — scroll left for deeper history', windowSec: 7 * 86400, step: '1h' },
  { key: '30d', label: '30D', hint: '30d view (1h candles) — scroll left for deeper history', windowSec: 30 * 86400, step: '1h' },
  { key: '90d', label: '90D', hint: '90d view (6h candles) — scroll left for 1Y history', windowSec: 90 * 86400, step: '6h' },
  { key: '1y', label: '1Y', hint: '1 year full view (24h candles)', windowSec: 365 * 86400, step: '24h' },
];

const WINDOW_SECONDS: Record<ChartWindow, number> = {
  live: 6 * 3600,
  '24h': 24 * 3600,
  '7d': 7 * 86400,
  '30d': 30 * 86400,
  '90d': 90 * 86400,
  '1y': 365 * 86400,
};

const WINDOW_STEP: Record<ChartWindow, '5m' | '1h' | '6h' | '24h'> = {
  live: '5m',
  '24h': '5m',
  '7d': '1h',
  '30d': '1h',
  '90d': '6h',
  '1y': '24h',
};

const NEXT_DEEPER_WINDOW: Partial<Record<ChartWindow, { next: ChartWindow; notice: string }>> = {
  live: { next: '30d', notice: 'Continued into 1h history' },
  '24h': { next: '30d', notice: 'Continued into 1h history' },
  '7d': { next: '90d', notice: 'Continued into 6h history' },
  '30d': { next: '90d', notice: 'Continued into 6h history' },
  '90d': { next: '1y', notice: 'Continued into 1Y history' },
};

function calcGeTax(sellPrice: number, isTaxExempt: boolean): number {
  if (isTaxExempt || sellPrice < 50) return 0;
  if (sellPrice >= 250_000_000) return 5_000_000;
  return Math.floor(sellPrice * 0.02);
}

function calcBreakevenAsk(buyPrice: number, isTaxExempt: boolean): number {
  if (isTaxExempt || buyPrice < 50) return buyPrice;
  if (buyPrice >= 245_000_000) return buyPrice + 5_000_000;
  return Math.ceil(buyPrice / 0.98);
}

function formatDurationSpan(sec: number): string {
  const s = Math.abs(Math.round(sec));
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(s / 86400);
  const h = Math.round((s % 86400) / 3600);
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}

function formatAxisGp(val: number): string {
  const abs = Math.abs(val);
  if (abs < 10_000) return `${Math.round(val).toLocaleString()}`;
  if (abs < 1_000_000) {
    const k = val / 1_000;
    return `${Math.abs(k) >= 100 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  if (abs < 1_000_000_000) {
    const m = val / 1_000_000;
    return `${Math.abs(m) >= 100 ? m.toFixed(1) : m.toFixed(2)}M`;
  }
  return `${(val / 1_000_000_000).toFixed(2)}B`;
}

/** Flagship SVG Gradient Radial Gauge for 30m / 4h / 12h AI Flip Odds */
function HorizonRing({
  label,
  sublabel,
  prob,
  roi,
  targetPrice,
  featured = false,
  copied,
  onCopy,
  tooltip,
}: {
  label: string;
  sublabel: string;
  prob: number | null | undefined;
  roi: number | null | undefined;
  targetPrice: number | null | undefined;
  featured?: boolean;
  copied: boolean;
  onCopy: () => void;
  tooltip: string;
}) {
  const uid = useId().replace(/:/g, '');
  const gradId = `aiRing-${uid}`;
  const pct = prob !== null && prob !== undefined ? Math.max(0, Math.min(100, prob)) : null;
  const radius = 25;
  const circ = 2 * Math.PI * radius;
  const dashOffset = pct !== null ? circ * (1 - pct / 100) : circ;

  const [cStart, cEnd, glowDrop, textColor] =
    pct === null
      ? ['#3f3f46', '#52525b', '', 'text-zinc-500']
      : pct >= 70
        ? ['#22d3ee', '#34d399', 'drop-shadow-[0_0_7px_rgba(34,211,238,0.45)]', 'text-cyan-200']
        : pct >= 55
          ? ['#fbbf24', '#fde68a', 'drop-shadow-[0_0_6px_rgba(251,191,36,0.35)]', 'text-amber-200']
          : ['#fb7185', '#f43f5e', 'drop-shadow-[0_0_6px_rgba(251,113,133,0.35)]', 'text-rose-300'];

  return (
    <div
      className={`relative flex flex-col items-center rounded-xl border px-2 py-2.5 text-center transition ${
        featured
          ? 'border-cyan-400/30 bg-gradient-to-b from-cyan-400/[0.09] via-[#070b12] to-[#06070c] shadow-[inset_0_1px_0_rgba(34,211,238,0.25)]'
          : 'border-white/[0.06] bg-[#06070c]/85 hover:border-white/[0.12]'
      }`}
    >
      {featured && (
        <span className="absolute -top-2 rounded-full border border-cyan-400/40 bg-[#08131c] px-1.5 py-[1px] text-[8px] font-bold uppercase tracking-widest text-cyan-300">
          Best
        </span>
      )}

      <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-zinc-200">
        <span>{label}</span>
        <InfoTooltip title={`${label} · ${sublabel}`} text={tooltip} />
      </div>
      <div className="text-[9px] text-zinc-500">{sublabel}</div>

      <div className="relative mt-1.5 flex h-[68px] w-[68px] items-center justify-center">
        <svg className="h-[68px] w-[68px] -rotate-90 overflow-visible" viewBox="0 0 68 68">
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={cStart} />
              <stop offset="100%" stopColor={cEnd} />
            </linearGradient>
          </defs>
          {/* Precision outer micro-tick orbit */}
          <circle
            cx="34"
            cy="34"
            r={30}
            fill="none"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="1"
            strokeDasharray="1.5 4.5"
          />
          {/* Base track */}
          <circle cx="34" cy="34" r={radius} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="4.5" />
          {/* Luminous gradient arc */}
          <circle
            cx="34"
            cy="34"
            r={radius}
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            className={`transition-all duration-700 ${glowDrop}`}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center font-mono-num">
          <span className={`text-[15px] font-extrabold leading-none tracking-tight ${textColor}`}>
            {pct !== null ? `${Math.round(pct)}%` : '—'}
          </span>
          {roi !== null && roi !== undefined && (
            <span
              className={`mt-0.5 text-[9.5px] font-bold ${
                roi >= 0.25 ? 'text-emerald-400' : roi < 0 ? 'text-rose-400' : 'text-zinc-400'
              }`}
            >
              {roi >= 0 ? '+' : ''}
              {roi.toFixed(1)}%
            </span>
          )}
        </div>
      </div>

      {targetPrice && targetPrice > 0 ? (
        <button
          type="button"
          onClick={onCopy}
          title={`Click to copy ${label} AI sell target (${formatGp(targetPrice)} gp)`}
          className={`mt-1.5 inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono-num text-[10.5px] font-semibold transition ${
            featured
              ? 'border-cyan-400/30 bg-cyan-500/10 text-cyan-100 hover:border-cyan-300/60 hover:bg-cyan-500/20'
              : 'border-white/[0.08] bg-white/[0.03] text-zinc-200 hover:border-cyan-400/40 hover:text-cyan-200'
          }`}
        >
          <span>{formatGp(targetPrice, true)}</span>
          {copied ? <Check className="h-2.5 w-2.5 text-emerald-400" /> : <Copy className="h-2.5 w-2.5 opacity-60" />}
        </button>
      ) : (
        <span className="mt-1.5 text-[9.5px] text-zinc-600">Thin tape</span>
      )}
    </div>
  );
}

/** Zero-centered visual bar for 5m / 1h / 24h Buy vs Sell Pressure */
function CenteredPressureBar({ label, value }: { label: string; value: number }) {
  const clamped = Math.max(-1, Math.min(1, value));
  const magPct = Math.abs(clamped) * 50;
  const isBuy = clamped >= 0;
  const strong = Math.abs(clamped) >= 0.25;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10px] font-mono-num">
        <span className="font-sans font-semibold text-zinc-400">{label}</span>
        <span
          className={
            clamped >= 0.15
              ? 'font-bold text-emerald-400'
              : clamped <= -0.15
                ? 'font-bold text-rose-400'
                : 'text-zinc-500'
          }
        >
          {clamped >= 0.15 ? 'Buying' : clamped <= -0.15 ? 'Selling' : 'Neutral'} ({clamped >= 0 ? '+' : ''}
          {Math.round(clamped * 100)}%)
        </span>
      </div>
      <div className="relative h-2 w-full overflow-hidden rounded-full bg-white/[0.06]">
        <div className="absolute inset-y-0 left-1/2 w-px bg-white/20" />
        <div
          className={`absolute inset-y-0 rounded-full transition-all duration-500 ${
            isBuy
              ? strong
                ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.45)]'
                : 'bg-emerald-500/75'
              : strong
                ? 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.45)]'
                : 'bg-rose-500/75'
          }`}
          style={{
            left: isBuy ? '50%' : `${50 - magPct}%`,
            width: `${Math.max(2, magPct)}%`,
          }}
        />
      </div>
    </div>
  );
}

function getSimpleActionVerdict(item: ItemMetrics) {
  const ml = item.ml;
  const p30 = ml?.prob_30m_pct ?? null;
  const p4 = ml?.prob_4h_pct ?? 50;
  const p12 = ml?.prob_12h_pct ?? 50;
  const netPos = item.net_margin > 0;
  const unsafe = item.safety_score < 50 || item.manipulation_flags.includes('MANIP_TRAP');

  if (unsafe) {
    return {
      label: 'Caution · Thin / Risky',
      cls: 'border-rose-500/35 bg-rose-500/12 text-rose-300',
      dot: 'bg-rose-400',
    };
  }
  if (netPos && p30 !== null && p30 >= 68 && item.ofi_1h >= -0.2) {
    return {
      label: 'Strong Quick Flip',
      cls: 'border-emerald-500/35 bg-emerald-500/14 text-emerald-300',
      dot: 'bg-emerald-400 animate-pulse',
    };
  }
  if (netPos && (p4 >= 72 || (p30 !== null && p30 >= 58))) {
    return {
      label: 'Good Active Flip',
      cls: 'border-cyan-400/35 bg-cyan-500/12 text-cyan-200',
      dot: 'bg-cyan-400',
    };
  }
  if (p12 >= 70 && (ml?.pred_12h_roi_pct ?? 0) >= 1.2) {
    return {
      label: 'Better Overnight Hold',
      cls: 'border-indigo-400/35 bg-indigo-500/12 text-indigo-200',
      dot: 'bg-indigo-400',
    };
  }
  if (!netPos) {
    return {
      label: 'Wait · Spread Underwater',
      cls: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
      dot: 'bg-rose-400',
    };
  }
  return {
    label: 'Neutral · Check Flow',
    cls: 'border-amber-400/30 bg-amber-500/10 text-amber-200',
    dot: 'bg-amber-400',
  };
}

export function ItemDetail({
  itemId,
  backLabel,
  isStarred,
  isOvernightPick = false,
  tickVersion,
  onBack,
  onToggleStar,
  onToggleOvernightPick,
}: Props) {
  const [item, setItem] = useState<ItemMetrics | null>(null);
  const [loadingItem, setLoadingItem] = useState(true);
  const [chartWindow, setChartWindow] = useState<ChartWindow>('live');
  const [lowerMode, setLowerMode] = useState<LowerPaneMode>('volume_cvd');
  const [points, setPoints] = useState<ChartPoint[]>([]);
  const [loadingChart, setLoadingChart] = useState(false);
  const [chartReloadNonce, setChartReloadNonce] = useState(0);

  // Clean 3-line default: AI ON, optional VWAP & Tax Line OFF by default!
  const [showAiForecast, setShowAiForecast] = useState(true);
  const [showVwapLines, setShowVwapLines] = useState(false);
  const [showTaxBreakeven, setShowTaxBreakeven] = useState(false);
  const [measureMode, setMeasureMode] = useState(false);
  const [measureA, setMeasureA] = useState<MeasurePoint | null>(null);
  const [measureB, setMeasureB] = useState<MeasurePoint | null>(null);
  const [hoverPoint, setHoverPoint] = useState<ChartPoint | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isScrolledBack, setIsScrolledBack] = useState(false);
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);

  const chartFrameRef = useRef<HTMLDivElement | null>(null);
  const priceContainerRef = useRef<HTMLDivElement | null>(null);
  const volContainerRef = useRef<HTMLDivElement | null>(null);
  const aiNode1Ref = useRef<HTMLDivElement | null>(null);
  const aiPill1Ref = useRef<HTMLDivElement | null>(null);
  const aiNode2Ref = useRef<HTMLDivElement | null>(null);
  const aiPill2Ref = useRef<HTMLDivElement | null>(null);
  const updateAiOverlayRef = useRef<(() => void) | null>(null);
  const preserveAnchorTsRef = useRef<number | null>(null);
  const preserveSpanSecRef = useRef<number | null>(null);
  const preserveLogicalRangeRef = useRef<{ from: number; to: number } | null>(null);
  const lastAutoExtendRef = useRef<number>(0);
  const resetViewFnRef = useRef<(() => void) | null>(null);
  const silentRefreshRef = useRef<boolean>(false);
  const forceFetchRef = useRef<boolean>(false);
  const chartCacheRef = useRef<Map<string, { fetchedAt: number; points: ChartPoint[] }>>(new Map());
  const highSeriesRef = useRef<ISeriesApi<'Area'> | null>(null);
  const lowSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const lastCandleTsRef = useRef<number>(0);
  const measureModeRef = useRef<boolean>(false);
  const measureARef = useRef<MeasurePoint | null>(null);
  const measureBRef = useRef<MeasurePoint | null>(null);

  measureModeRef.current = measureMode;
  measureARef.current = measureA;
  measureBRef.current = measureB;

  const copyGp = (key: string, val: number | null | undefined) => {
    if (!val || val <= 0) return;
    navigator.clipboard.writeText(String(Math.round(val)));
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1100);
  };

  // Live browser tab title while viewing an item
  useEffect(() => {
    if (item) {
      document.title = `${formatGp(item.low, true)} / ${formatGp(item.high, true)} · ${item.name} — Aurum`;
    }
    return () => {
      document.title = 'Aurum — OSRS GE Terminal';
    };
  }, [item?.name, item?.low, item?.high]);

  // Reset state when switching items
  useEffect(() => {
    preserveAnchorTsRef.current = null;
    preserveSpanSecRef.current = null;
    preserveLogicalRangeRef.current = null;
    setIsScrolledBack(false);
    setHistoryNotice(null);
    setMeasureMode(false);
    setMeasureA(null);
    setMeasureB(null);
    setChartWindow('live');
    setItem(null);
    setLoadingItem(true);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [itemId]);

  // Silent 60s background refresh while in LIVE mode
  useEffect(() => {
    if (chartWindow !== 'live') return;
    const id = window.setInterval(() => {
      silentRefreshRef.current = true;
      forceFetchRef.current = true;
      setChartReloadNonce((n) => n + 1);
    }, 60_000);
    return () => window.clearInterval(id);
  }, [chartWindow]);

  // Live 10s item telemetry refresh
  useEffect(() => {
    let cancelled = false;
    api
      .itemDetail(itemId)
      .then((d) => {
        if (!cancelled) setItem(d);
      })
      .finally(() => {
        if (!cancelled) setLoadingItem(false);
      });
    return () => {
      cancelled = true;
    };
  }, [itemId, tickVersion]);

  // Fetch continuous full-resolution candles with instant per-(item, step) cache
  useEffect(() => {
    let cancelled = false;
    const step = WINDOW_STEP[chartWindow];
    const cacheKey = `${itemId}:${step}`;
    const ttlMs = step === '5m' ? 55_000 : 180_000;
    const isSilent = silentRefreshRef.current;
    const isForced = forceFetchRef.current;
    silentRefreshRef.current = false;
    forceFetchRef.current = false;

    const cached = chartCacheRef.current.get(cacheKey);
    if (!isForced && cached && Date.now() - cached.fetchedAt < ttlMs) {
      setPoints(cached.points);
      setHoverPoint(cached.points.length > 0 ? cached.points[cached.points.length - 1] : null);
      setLoadingChart(false);
      return;
    }

    if (!isSilent) setLoadingChart(true);
    api
      .itemChart(itemId, chartWindow)
      .then((res) => {
        chartCacheRef.current.set(cacheKey, { fetchedAt: Date.now(), points: res.points });
        if (!cancelled) {
          setPoints(res.points);
          setHoverPoint(res.points.length > 0 ? res.points[res.points.length - 1] : null);
        }
      })
      .finally(() => {
        if (!cancelled && !isSilent) setLoadingChart(false);
      });
    return () => {
      cancelled = true;
    };
  }, [itemId, chartWindow, chartReloadNonce]);

  // Real-time 10-second live Bid/Ask tick update directly onto LIVE / 24H series without rebuild
  useEffect(() => {
    if (chartWindow !== 'live' && chartWindow !== '24h') return;
    const lastTs = lastCandleTsRef.current;
    if (!lastTs || !item) return;
    if (item.high && item.high > 0 && highSeriesRef.current) {
      try {
        highSeriesRef.current.update({ time: lastTs as never, value: item.high });
      } catch {
        // disposed
      }
    }
    if (item.low && item.low > 0 && lowSeriesRef.current) {
      try {
        lowSeriesRef.current.update({ time: lastTs as never, value: item.low });
      } catch {
        // disposed
      }
    }
    window.requestAnimationFrame(() => updateAiOverlayRef.current?.());
  }, [item?.high, item?.low, chartWindow]);

  // Clean Synchronized Two-Pane Chart (3 crisp lines by default: Ask, Bid, AI Forecast)
  useEffect(() => {
    if (!priceContainerRef.current || !volContainerRef.current || points.length === 0) return;

    const pointByTs = new Map<number, ChartPoint>();
    for (const p of points) {
      pointByTs.set(p.timestamp, p);
    }

    const isWide = window.innerWidth >= 1024;
    const priceHeight = isWide ? Math.max(430, Math.min(530, Math.round(window.innerHeight * 0.51))) : 305;
    const volHeight = isWide ? 168 : 128;

    const commonOpts = {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#71717a',
        fontFamily: "'Inter', ui-sans-serif, system-ui, -apple-system, sans-serif",
        fontSize: 11,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: 'rgba(255, 255, 255, 0.032)' },
      },
      crosshair: {
        vertLine: {
          color: 'rgba(251, 191, 36, 0.28)',
          width: 1 as const,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#161622',
        },
        horzLine: {
          color: 'rgba(251, 191, 36, 0.22)',
          width: 1 as const,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#161622',
        },
      },
      rightPriceScale: {
        borderVisible: false,
        minimumWidth: 76,
        scaleMargins: { top: 0.14, bottom: 0.12 },
      },
    };

    const priceChart = createChart(priceContainerRef.current, {
      ...commonOpts,
      width: priceContainerRef.current.clientWidth,
      height: priceHeight,
      timeScale: {
        visible: false,
        borderVisible: false,
        rightOffset: 6,
      },
    });

    const volChart = createChart(volContainerRef.current, {
      ...commonOpts,
      width: volContainerRef.current.clientWidth,
      height: volHeight,
      grid: {
        vertLines: { visible: false },
        horzLines: { visible: false },
      },
      rightPriceScale: {
        borderVisible: false,
        minimumWidth: 76,
        scaleMargins: { top: 0.16, bottom: 0.12 },
      },
      leftPriceScale: {
        visible: lowerMode === 'volume_cvd',
        borderVisible: false,
        minimumWidth: 62,
        scaleMargins: { top: 0.18, bottom: 0.14 },
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderVisible: false,
        rightOffset: 6,
      },
    });

    const highData = points
      .filter((p) => p.avgHighPrice !== null)
      .map((p) => ({ time: p.timestamp as never, value: p.avgHighPrice as number }));
    const lowData = points
      .filter((p) => p.avgLowPrice !== null)
      .map((p) => ({ time: p.timestamp as never, value: p.avgLowPrice as number }));

    const ml = item?.ml;
    const lastTs = points[points.length - 1].timestamp;
    const lastHigh = highData.length > 0 ? highData[highData.length - 1].value : item?.high || 0;
    const lastLow = lowData.length > 0 ? lowData[lowData.length - 1].value : item?.low || lastHigh;

    // Default visible historical bar count (used to space the AI forecast zone proportionally)
    const initFromTs = lastTs - WINDOW_SECONDS[chartWindow];
    let defaultStartIdx = 0;
    if (chartWindow !== '1y') {
      const found = points.findIndex((p) => p.timestamp >= initFromTs);
      defaultStartIdx = found >= 0 ? found : 0;
    }
    if (points.length - defaultStartIdx < 20 && points.length > 20) {
      defaultStartIdx = Math.max(0, points.length - 20);
    }
    const visHistBars = Math.max(24, points.length - defaultStartIdx);

    // Context-aware AI forward trajectory:
    // LIVE (5m): Now -> +30m -> +4h  |  24H / 7D: Now -> +4h -> +12h
    const isShortView = chartWindow === 'live';
    const hasShort30 = Boolean(ml?.target_30m_price);
    const useForwardCone =
      showAiForecast &&
      Boolean(ml?.target_4h_price || ml?.target_12h_price) &&
      (chartWindow === 'live' || chartWindow === '24h' || chartWindow === '7d');

    const step1Sec = isShortView && hasShort30 ? 30 * 60 : 4 * 3600;
    const step2Sec = isShortView && hasShort30 ? 4 * 3600 : 12 * 3600;
    const tStep1 = lastTs + step1Sec;
    const tStep2 = lastTs + step2Sec;

    const target1 =
      isShortView && hasShort30
        ? (ml?.target_30m_price as number)
        : (ml?.target_4h_price || ml?.target_12h_price || lastHigh);
    const target2 =
      isShortView && hasShort30
        ? (ml?.target_4h_price || ml?.target_12h_price || target1)
        : (ml?.target_12h_price || target1);
    const bHi1 = isShortView && hasShort30 ? (ml?.band_high_30m || target1) : (ml?.band_high_4h || target1);
    const bLo1 = isShortView && hasShort30 ? (ml?.band_low_30m || target1) : (ml?.band_low_4h || target1);
    const bHi2 = isShortView && hasShort30 ? (ml?.band_high_4h || target2) : (ml?.band_high_12h || target2);
    const bLo2 = isShortView && hasShort30 ? (ml?.band_low_4h || target2) : (ml?.band_low_12h || target2);
    const aiTitle = isShortView && hasShort30 ? 'AI +4h' : 'AI +12h';

    const recentPts = chartWindow === '1y' ? points : points.filter((p) => p.timestamp >= initFromTs);
    const refPts = recentPts.length >= 2 ? recentPts : points;
    const refPrices: number[] = [];
    for (const p of refPts) {
      if (p.avgHighPrice !== null) refPrices.push(p.avgHighPrice);
      if (p.avgLowPrice !== null) refPrices.push(p.avgLowPrice);
    }
    refPrices.sort((a, b) => a - b);
    const nPrices = refPrices.length;
    const p02 = nPrices > 0 ? refPrices[Math.floor(nPrices * 0.02)] : 0;
    const p98 = nPrices > 0 ? refPrices[Math.min(nPrices - 1, Math.ceil(nPrices * 0.98))] : 1;
    const isMicroTick = Math.max(0, p98 - p02) <= 20;

    const priceFormat = {
      type: 'custom' as const,
      minMove: 1,
      formatter: formatAxisGp,
    };

    // Smart visible-range autoscaling (automatically trims extreme 2%/98% 1-tick spikes)
    const autoscaleProvider = () => {
      if (points.length === 0) return null;
      const vis = priceChart.timeScale().getVisibleLogicalRange();
      const startI = vis ? Math.max(0, Math.floor(vis.from)) : 0;
      const endI = vis ? Math.min(points.length - 1, Math.ceil(vis.to)) : points.length - 1;
      const visPrices: number[] = [];
      for (let i = startI; i <= endI; i++) {
        const p = points[i];
        if (!p) continue;
        if (p.avgHighPrice !== null) visPrices.push(p.avgHighPrice);
        if (p.avgLowPrice !== null) visPrices.push(p.avgLowPrice);
      }
      if (useForwardCone && target2 > 0 && (!vis || vis.to >= points.length - 2)) {
        visPrices.push(target1, target2, bHi1, bLo1, bHi2, bLo2);
      }
      if (visPrices.length === 0) return null;
      visPrices.sort((a, b) => a - b);
      const vn = visPrices.length;
      const lo = visPrices[Math.floor(vn * 0.02)];
      const hi = visPrices[Math.min(vn - 1, Math.ceil(vn * 0.98))];
      const span = hi - lo;
      const pad = span <= 2 ? 1 : Math.max(1, span * 0.12);
      return {
        priceRange: {
          minValue: Math.max(0, Math.floor(lo - pad)),
          maxValue: Math.ceil(hi + pad),
        },
      };
    };

    const lineType = isMicroTick ? LineType.WithSteps : LineType.Curved;

    // Line 1: Ask (Luminous Gold Curve + Soft Transparent Atmospheric Glow)
    const highSeries = priceChart.addAreaSeries({
      lineColor: '#fbbf24',
      topColor: 'rgba(251, 191, 36, 0.18)',
      bottomColor: 'rgba(251, 191, 36, 0.00)',
      lineWidth: 2,
      lineType,
      priceFormat,
      autoscaleInfoProvider: autoscaleProvider,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 5,
      crosshairMarkerBorderColor: '#07070c',
      crosshairMarkerBorderWidth: 2,
      crosshairMarkerBackgroundColor: '#fbbf24',
      priceLineColor: 'rgba(251, 191, 36, 0.4)',
      title: 'Ask',
    });

    // Line 2: Bid (Crisp Clean Pearl Curve — no muddy opaque background mask!)
    const lowSeries = priceChart.addLineSeries({
      color: '#cbd5e1',
      lineWidth: 2,
      lineType,
      priceFormat,
      autoscaleInfoProvider: () => null,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4,
      crosshairMarkerBorderColor: '#07070c',
      crosshairMarkerBorderWidth: 2,
      crosshairMarkerBackgroundColor: '#e2e8f0',
      priceLineColor: 'rgba(203, 213, 225, 0.3)',
      title: 'Bid',
    });

    highSeries.setData(highData);
    lowSeries.setData(lowData);
    highSeriesRef.current = highSeries;
    lowSeriesRef.current = lowSeries;
    lastCandleTsRef.current = lastTs;

    // Line 3: Smooth Proportionally-Spaced AI Forecast Trajectory + Non-Overlapping Overlay Nodes
    const showForwardCone = useForwardCone && lastHigh > 0 && target2 > 0;
    const futureTimes: number[] = [];
    let actualTStep1 = tStep1;
    let actualTStep2 = tStep2;
    let padRight = 2;
    let aiPathSeries: ISeriesApi<'Line'> | null = null;

    if (aiNode1Ref.current) aiNode1Ref.current.style.opacity = '0';
    if (aiNode2Ref.current) aiNode2Ref.current.style.opacity = '0';

    if (showForwardCone) {
      const n1 = Math.max(7, Math.round(visHistBars * 0.085));
      const n2 = Math.max(9, Math.round(visHistBars * 0.105));
      padRight = Math.max(5, Math.round(visHistBars * 0.055));

      const hi1 = Math.max(bHi1, target1);
      const lo1 = Math.min(bLo1, target1);
      const hi2 = Math.max(bHi2, target2);
      const lo2 = Math.min(bLo2, target2);

      const futureAi: { time: never; value: number }[] = [{ time: lastTs as never, value: lastHigh }];
      const futureUpper: { time: never; value: number }[] = [{ time: lastTs as never, value: lastHigh }];
      const futureLower: { time: never; value: number }[] = [{ time: lastTs as never, value: lastLow }];

      let prevTs = lastTs;
      const appendSmoothSegment = (
        tStart: number,
        tEnd: number,
        steps: number,
        v0: number,
        v1: number,
        u0: number,
        u1: number,
        l0: number,
        l1: number,
      ) => {
        for (let k = 1; k <= steps; k++) {
          const frac = k / steps;
          const ease = frac * frac * (3 - 2 * frac);
          const ts =
            k === steps ? Math.max(prevTs + 1, tEnd) : Math.max(prevTs + 1, Math.round(tStart + (tEnd - tStart) * frac));
          prevTs = ts;
          futureTimes.push(ts);
          futureAi.push({ time: ts as never, value: v0 + (v1 - v0) * ease });
          futureUpper.push({ time: ts as never, value: u0 + (u1 - u0) * ease });
          futureLower.push({ time: ts as never, value: l0 + (l1 - l0) * ease });
        }
      };

      appendSmoothSegment(lastTs, tStep1, n1, lastHigh, target1, lastHigh, hi1, lastLow, lo1);
      actualTStep1 = prevTs;
      appendSmoothSegment(actualTStep1, tStep2, n2, target1, target2, hi1, hi2, lo1, lo2);
      actualTStep2 = prevTs;

      const coneUpper = priceChart.addLineSeries({
        color: 'rgba(34, 211, 238, 0.22)',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        lineType: LineType.Simple,
        priceFormat,
        autoscaleInfoProvider: () => null,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
      });
      const coneLower = priceChart.addLineSeries({
        color: 'rgba(34, 211, 238, 0.22)',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        lineType: LineType.Simple,
        priceFormat,
        autoscaleInfoProvider: () => null,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
      });
      aiPathSeries = priceChart.addLineSeries({
        color: '#22d3ee',
        lineWidth: 2,
        lineStyle: LineStyle.LargeDashed,
        lineType: LineType.Simple,
        priceFormat,
        autoscaleInfoProvider: () => null,
        title: aiTitle,
        priceLineVisible: false,
        lastValueVisible: true,
        crosshairMarkerRadius: 5,
        crosshairMarkerBorderColor: '#07070c',
        crosshairMarkerBorderWidth: 2,
        crosshairMarkerBackgroundColor: '#22d3ee',
      });

      coneUpper.setData(futureUpper);
      coneLower.setData(futureLower);
      aiPathSeries.setData(futureAi);

      const lbl1 = isShortView && hasShort30 ? `+30m · ${formatAxisGp(target1)}` : `+4h · ${formatAxisGp(target1)}`;
      const lbl2 = isShortView && hasShort30 ? `+4h · ${formatAxisGp(target2)}` : `+12h · ${formatAxisGp(target2)}`;
      if (aiPill1Ref.current) aiPill1Ref.current.textContent = lbl1;
      if (aiPill2Ref.current) aiPill2Ref.current.textContent = lbl2;
    } else if (showAiForecast && ml?.target_12h_price) {
      highSeries.createPriceLine({
        price: ml.target_12h_price,
        color: '#22d3ee',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `AI 12h`,
      });
    }

    // Optional overlays (OFF by default for maximum visual clarity!)
    if (showVwapLines && item) {
      if (item.vwap_24h && item.vwap_24h > 0) {
        highSeries.createPriceLine({
          price: Math.round(item.vwap_24h),
          color: '#a78bfa',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: '24h VWAP',
        });
      }
      if (item.vwap_7d && item.vwap_7d > 0) {
        highSeries.createPriceLine({
          price: Math.round(item.vwap_7d),
          color: 'rgba(167, 139, 250, 0.5)',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '7d VWAP',
        });
      }
    }

    if (showTaxBreakeven && item && (item.suggested_buy || item.low)) {
      const entryBid = item.suggested_buy || item.low || 0;
      if (entryBid > 0) {
        const breakeven = calcBreakevenAsk(entryBid, Boolean(item.is_tax_exempt));
        const clears = (item.high || 0) > breakeven;
        highSeries.createPriceLine({
          price: breakeven,
          color: clears ? 'rgba(52, 211, 153, 0.65)' : 'rgba(251, 113, 133, 0.72)',
          lineWidth: 1,
          lineStyle: LineStyle.SparseDotted,
          axisLabelVisible: true,
          title: item.is_tax_exempt ? 'Breakeven (0%)' : 'Tax Breakeven',
        });
      }
    }

    if (measureA) {
      highSeries.createPriceLine({
        price: measureA.price,
        color: '#38bdf8',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'A · Entry',
      });
    }
    if (measureB) {
      highSeries.createPriceLine({
        price: measureB.price,
        color: '#fbbf24',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'B · Exit',
      });
    }

    // Synchronized Lower Pane: Volume + Net Flow (CVD) OR Pressure (OFI)
    const futurePadding = futureTimes.map((t) => ({
      time: t as never,
      value: 0,
      color: 'rgba(0,0,0,0)',
    }));

    if (lowerMode === 'volume_cvd') {
      const avgTotVol =
        points.reduce((acc, p) => acc + (p.highPriceVolume || 0) + (p.lowPriceVolume || 0), 0) /
        Math.max(1, points.length);

      const buyVolSeries = volChart.addHistogramSeries({
        color: 'rgba(16, 185, 129, 0.85)',
        priceFormat: { type: 'custom', formatter: (val: number) => formatAxisGp(Math.abs(val)) },
        title: 'Buy',
      });
      const sellVolSeries = volChart.addHistogramSeries({
        color: 'rgba(244, 63, 94, 0.85)',
        priceFormat: { type: 'custom', formatter: (val: number) => formatAxisGp(Math.abs(val)) },
        title: 'Sell',
      });

      buyVolSeries.setData([
        ...points.map((p) => {
          const bv = p.highPriceVolume || 0;
          const sv = p.lowPriceVolume || 0;
          const isSpike = avgTotVol > 0 && bv + sv >= avgTotVol * 2.2;
          const color = isSpike
            ? 'rgba(52, 211, 153, 0.92)'
            : bv >= sv
              ? 'rgba(16, 185, 129, 0.72)'
              : 'rgba(16, 185, 129, 0.30)';
          return { time: p.timestamp as never, value: bv, color };
        }),
        ...futurePadding,
      ]);

      sellVolSeries.setData([
        ...points.map((p) => {
          const bv = p.highPriceVolume || 0;
          const sv = p.lowPriceVolume || 0;
          const isSpike = avgTotVol > 0 && bv + sv >= avgTotVol * 2.2;
          const color = isSpike
            ? 'rgba(251, 113, 133, 0.92)'
            : sv > bv
              ? 'rgba(244, 63, 94, 0.68)'
              : 'rgba(244, 63, 94, 0.28)';
          return { time: p.timestamp as never, value: -sv, color };
        }),
        ...futurePadding,
      ]);

      buyVolSeries.createPriceLine({
        price: 0,
        color: 'rgba(255,255,255,0.09)',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: false,
      });

      let runningDelta = 0;
      const cvdData = points.map((p) => {
        runningDelta += (p.highPriceVolume || 0) - (p.lowPriceVolume || 0);
        return { time: p.timestamp as never, value: runningDelta };
      });
      const cvdSeries = volChart.addAreaSeries({
        priceScaleId: 'left',
        lineColor: '#38bdf8',
        topColor: 'rgba(56, 189, 248, 0.14)',
        bottomColor: 'rgba(56, 189, 248, 0.00)',
        lineWidth: 2,
        lineType: LineType.Curved,
        priceFormat: {
          type: 'custom',
          formatter: (val: number) => `${val >= 0 ? '+' : ''}${formatAxisGp(val)}`,
        },
        crosshairMarkerRadius: 4,
        crosshairMarkerBorderColor: '#07070c',
        crosshairMarkerBorderWidth: 2,
        crosshairMarkerBackgroundColor: '#38bdf8',
        title: 'CVD',
        priceLineVisible: false,
      });
      cvdSeries.setData(cvdData);
    } else {
      const ofiSeries = volChart.addHistogramSeries({
        priceFormat: { type: 'custom', formatter: (val: number) => `${val >= 0 ? '+' : ''}${Math.round(val * 100)}%` },
        title: 'OFI',
      });
      ofiSeries.setData([
        ...points.map((p) => {
          const bv = p.highPriceVolume || 0;
          const sv = p.lowPriceVolume || 0;
          const tot = bv + sv;
          const ofi = tot > 0 ? (bv - sv) / tot : 0;
          const color =
            ofi >= 0.3
              ? 'rgba(52, 211, 153, 0.92)'
              : ofi > 0
                ? 'rgba(16, 185, 129, 0.6)'
                : ofi <= -0.3
                  ? 'rgba(251, 113, 133, 0.92)'
                  : 'rgba(244, 63, 94, 0.6)';
          return { time: p.timestamp as never, value: Number(ofi.toFixed(3)), color };
        }),
        ...futurePadding,
      ]);
      ofiSeries.createPriceLine({
        price: 0,
        color: 'rgba(255,255,255,0.14)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
      });
    }

    // Continuous viewport zoom
    const coneBars = futureTimes.length;
    const rightEdge = points.length - 1 + coneBars + padRight;
    const scrollBackMargin = Math.max(4, padRight * 0.75);

    // 60fps direct-DOM overlay positioning for AI milestone dots + frosted obsidian pills
    let overlayRaf = 0;
    const updateAiOverlay = () => {
      overlayRaf = 0;
      const n1El = aiNode1Ref.current;
      const p1El = aiPill1Ref.current;
      const n2El = aiNode2Ref.current;
      const p2El = aiPill2Ref.current;
      if (!n1El || !p1El || !n2El || !p2El) return;

      if (!showForwardCone || !aiPathSeries || !priceContainerRef.current) {
        n1El.style.opacity = '0';
        n2El.style.opacity = '0';
        return;
      }

      const containerW = priceContainerRef.current.clientWidth;
      const plotW = Math.max(80, containerW - 78);
      const x1 = priceChart.timeScale().timeToCoordinate(actualTStep1 as never);
      const y1 = aiPathSeries.priceToCoordinate(target1);
      const x2 = priceChart.timeScale().timeToCoordinate(actualTStep2 as never);
      const y2 = aiPathSeries.priceToCoordinate(target2);

      const vis1 =
        x1 !== null && y1 !== null && x1 >= 10 && x1 <= plotW - 10 && y1 >= 6 && y1 <= priceHeight - 6;
      const vis2 =
        x2 !== null && y2 !== null && x2 >= 10 && x2 <= plotW - 10 && y2 >= 6 && y2 <= priceHeight - 6;

      // Smart slope-aware vertical placement so pills sit OUTSIDE the AI trajectory & cone
      let place1: 'above' | 'below' = 'above';
      let place2: 'above' | 'below' = 'below';
      if (y1 !== null && y2 !== null) {
        if (y2 < y1 - 4) {
          // Rising AI path: Step 1 pill below curve, Step 2 pill above peak
          place1 = 'below';
          place2 = 'above';
        } else if (y2 > y1 + 4) {
          // Falling AI path: Step 1 pill above curve, Step 2 pill below trough
          place1 = 'above';
          place2 = 'below';
        } else {
          // Flat AI path: stagger cleanly opposite each other
          place1 = 'above';
          place2 = 'below';
        }
      }
      if (y1 !== null) {
        if (y1 < 42) place1 = 'below';
        else if (y1 > priceHeight - 42) place1 = 'above';
      }
      if (y2 !== null) {
        if (y2 < 42) place2 = 'below';
        else if (y2 > priceHeight - 42) place2 = 'above';
      }

      const positionNode = (
        nodeEl: HTMLDivElement,
        pillEl: HTMLDivElement,
        x: number,
        y: number,
        place: 'above' | 'below',
      ) => {
        nodeEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
        nodeEl.style.opacity = '1';
        pillEl.style.opacity = '1';
        if (place === 'above') {
          pillEl.style.bottom = '18px';
          pillEl.style.top = 'auto';
        } else {
          pillEl.style.top = '18px';
          pillEl.style.bottom = 'auto';
        }
        const pw = pillEl.offsetWidth || 86;
        const half = pw / 2;
        let dx = 0;
        if (x + half > plotW - 8) dx = plotW - 8 - (x + half);
        else if (x - half < 8) dx = 8 - (x - half);
        pillEl.style.transform = `translateX(calc(-50% + ${Math.round(dx)}px))`;
        return {
          left: x - half + dx,
          right: x + half + dx,
          top: place === 'above' ? y - 34 : y + 14,
          bottom: place === 'above' ? y - 14 : y + 34,
        };
      };

      const rect1 = vis1 && x1 !== null && y1 !== null ? positionNode(n1El, p1El, x1, y1, place1) : null;
      const rect2 = vis2 && x2 !== null && y2 !== null ? positionNode(n2El, p2El, x2, y2, place2) : null;

      if (!rect1) n1El.style.opacity = '0';
      if (!rect2) n2El.style.opacity = '0';

      // Final hard collision guard when zoomed extremely far out on narrow viewports
      if (rect1 && rect2) {
        const overlapX = rect1.left < rect2.right + 6 && rect1.right + 6 > rect2.left;
        const overlapY = rect1.top < rect2.bottom + 4 && rect1.bottom + 4 > rect2.top;
        if (overlapX && overlapY) {
          p1El.style.opacity = '0';
        }
      }
    };

    const scheduleAiOverlay = () => {
      if (overlayRaf) return;
      overlayRaf = window.requestAnimationFrame(updateAiOverlay);
    };
    updateAiOverlayRef.current = scheduleAiOverlay;

    const applyDefaultViewport = () => {
      const range = { from: defaultStartIdx, to: rightEdge };
      priceChart.timeScale().setVisibleLogicalRange(range);
      volChart.timeScale().setVisibleLogicalRange(range);
      setIsScrolledBack(false);
      scheduleAiOverlay();
    };
    resetViewFnRef.current = applyDefaultViewport;

    let userReadyForExtend = false;
    const readyTimer = window.setTimeout(() => {
      userReadyForExtend = true;
    }, 450);

    if (preserveLogicalRangeRef.current !== null) {
      const saved = preserveLogicalRangeRef.current;
      preserveLogicalRangeRef.current = null;
      priceChart.timeScale().setVisibleLogicalRange(saved);
      volChart.timeScale().setVisibleLogicalRange(saved);
      setIsScrolledBack(saved.to < rightEdge - scrollBackMargin);
    } else if (preserveAnchorTsRef.current !== null && points.length > 2) {
      const anchorTs = preserveAnchorTsRef.current;
      const prevSpan = preserveSpanSecRef.current || WINDOW_SECONDS[chartWindow];
      preserveAnchorTsRef.current = null;
      preserveSpanSecRef.current = null;

      let anchorIdx = points.findIndex((p) => p.timestamp >= anchorTs);
      if (anchorIdx < 0) anchorIdx = points.length - 1;
      const fromTs = anchorTs - Math.max(prevSpan * 1.4, 3 * 86400);
      const toTs = anchorTs + Math.max(prevSpan * 0.6, 12 * 3600);
      let fromIdx = points.findIndex((p) => p.timestamp >= fromTs);
      if (fromIdx < 0) fromIdx = 0;
      let toIdx = points.findIndex((p) => p.timestamp >= toTs);
      if (toIdx < 0) toIdx = Math.min(points.length - 1, anchorIdx + 24);
      if (toIdx - fromIdx < 24) {
        fromIdx = Math.max(0, anchorIdx - 28);
        toIdx = Math.min(rightEdge, anchorIdx + 12);
      }
      const range = { from: fromIdx, to: toIdx };
      priceChart.timeScale().setVisibleLogicalRange(range);
      volChart.timeScale().setVisibleLogicalRange(range);
      setIsScrolledBack(toIdx < rightEdge - scrollBackMargin);
    } else {
      applyDefaultViewport();
    }

    // Two animation frames ensure lightweight-charts completes initial Y-axis autoscale
    const initRaf1 = window.requestAnimationFrame(() => {
      scheduleAiOverlay();
      window.requestAnimationFrame(scheduleAiOverlay);
    });

    let syncingRange = false;
    const handleRangeUpdate = (source: 'price' | 'vol', range: { from: number; to: number } | null) => {
      if (syncingRange || !range) return;
      syncingRange = true;
      if (source === 'price') {
        volChart.timeScale().setVisibleLogicalRange(range);
      } else {
        priceChart.timeScale().setVisibleLogicalRange(range);
      }
      syncingRange = false;

      setIsScrolledBack(range.to < rightEdge - scrollBackMargin);
      scheduleAiOverlay();

      if (userReadyForExtend && range.from < -1.5 && points.length > 10) {
        const nextSpec = NEXT_DEEPER_WINDOW[chartWindow];
        const nowMs = Date.now();
        if (nextSpec && nowMs - lastAutoExtendRef.current > 1500) {
          lastAutoExtendRef.current = nowMs;
          preserveAnchorTsRef.current = points[0].timestamp;
          const rightIdx = Math.min(points.length - 1, Math.max(1, Math.round(range.to)));
          preserveSpanSecRef.current = Math.max(3600, points[rightIdx].timestamp - points[0].timestamp);
          setHistoryNotice(nextSpec.notice);
          window.setTimeout(() => setHistoryNotice(null), 3200);
          setChartWindow(nextSpec.next);
        }
      }
    };

    priceChart.timeScale().subscribeVisibleLogicalRangeChange((range) => handleRangeUpdate('price', range));
    volChart.timeScale().subscribeVisibleLogicalRangeChange((range) => handleRangeUpdate('vol', range));

    const handleCrosshair = (param: { time?: unknown }) => {
      if (typeof param.time === 'number') {
        const pt = pointByTs.get(param.time);
        if (pt) setHoverPoint(pt);
      } else if (points.length > 0) {
        setHoverPoint(points[points.length - 1]);
      }
    };
    priceChart.subscribeCrosshairMove(handleCrosshair);
    volChart.subscribeCrosshairMove(handleCrosshair);

    priceChart.subscribeClick((param) => {
      if (!measureModeRef.current || typeof param.time !== 'number') return;
      const pt = pointByTs.get(param.time);
      let price = pt
        ? measureARef.current
          ? pt.avgHighPrice ?? pt.avgLowPrice ?? 0
          : pt.avgLowPrice ?? pt.avgHighPrice ?? 0
        : 0;
      if (param.point) {
        const coordPrice = highSeries.coordinateToPrice(param.point.y);
        if (typeof coordPrice === 'number' && Number.isFinite(coordPrice) && coordPrice > 0) {
          price = Math.round(coordPrice);
        }
      }
      if (price <= 0) return;
      const curRange = priceChart.timeScale().getVisibleLogicalRange();
      if (curRange) {
        preserveLogicalRangeRef.current = { from: curRange.from, to: curRange.to };
      }
      if (!measureARef.current || measureBRef.current) {
        setMeasureA({ ts: param.time, price });
        setMeasureB(null);
      } else {
        setMeasureB({ ts: param.time, price });
      }
    });

    const priceEl = priceContainerRef.current;
    const handleAxisInteract = () => scheduleAiOverlay();
    priceEl.addEventListener('pointermove', handleAxisInteract, { passive: true });
    priceEl.addEventListener('pointerup', handleAxisInteract, { passive: true });
    priceEl.addEventListener('wheel', handleAxisInteract, { passive: true });

    const resizeCharts = () => {
      const w = priceContainerRef.current?.clientWidth || 0;
      if (w > 0) {
        priceChart.applyOptions({ width: w });
        volChart.applyOptions({ width: w });
        scheduleAiOverlay();
      }
    };
    const ro = new ResizeObserver(resizeCharts);
    if (chartFrameRef.current) ro.observe(chartFrameRef.current);
    window.addEventListener('resize', resizeCharts);

    return () => {
      window.clearTimeout(readyTimer);
      window.cancelAnimationFrame(initRaf1);
      if (overlayRaf) window.cancelAnimationFrame(overlayRaf);
      updateAiOverlayRef.current = null;
      if (aiNode1Ref.current) aiNode1Ref.current.style.opacity = '0';
      if (aiNode2Ref.current) aiNode2Ref.current.style.opacity = '0';
      priceEl.removeEventListener('pointermove', handleAxisInteract);
      priceEl.removeEventListener('pointerup', handleAxisInteract);
      priceEl.removeEventListener('wheel', handleAxisInteract);
      highSeriesRef.current = null;
      lowSeriesRef.current = null;
      ro.disconnect();
      window.removeEventListener('resize', resizeCharts);
      priceChart.remove();
      volChart.remove();
    };
  }, [
    points,
    lowerMode,
    showAiForecast,
    showVwapLines,
    showTaxBreakeven,
    measureA,
    measureB,
    chartWindow,
    item?.vwap_24h,
    item?.vwap_7d,
    item?.suggested_buy,
    item?.is_tax_exempt,
    item?.ml?.target_30m_price,
    item?.ml?.band_high_30m,
    item?.ml?.band_low_30m,
    item?.ml?.target_4h_price,
    item?.ml?.band_high_4h,
    item?.ml?.band_low_4h,
    item?.ml?.target_12h_price,
    item?.ml?.band_high_12h,
    item?.ml?.band_low_12h,
  ]);

  const displayPoint = hoverPoint || (points.length > 0 ? points[points.length - 1] : null);
  const displayTimeStr = displayPoint
    ? new Date(displayPoint.timestamp * 1000).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
  const hoverSpread =
    displayPoint?.avgHighPrice && displayPoint?.avgLowPrice
      ? displayPoint.avgHighPrice - displayPoint.avgLowPrice
      : null;

  const vol1hTotal = (item?.vol_1h_high || 0) + (item?.vol_1h_low || 0);
  const buyFlowPct = vol1hTotal > 0 ? Math.round(((item?.vol_1h_high || 0) / vol1hTotal) * 100) : 50;
  const sellFlowPct = 100 - buyFlowPct;
  const buyGpPerHr = (item?.vol_1h_high || 0) * (item?.high || item?.mid_price || 0);
  const sellGpPerHr = (item?.vol_1h_low || 0) * (item?.low || item?.mid_price || 0);
  const taxLabel = item?.is_tax_exempt ? '0% exempt' : item?.is_mega_rare_capped ? '5M cap' : '2% tax';

  // 48h visual range slider math
  const rangeLo = item?.min_48h || item?.p25_48h || item?.min_7d || item?.low || 0;
  const rangeHi = item?.max_48h || item?.p75_48h || item?.max_7d || item?.high || 1;
  const rangeSpan = Math.max(1, rangeHi - rangeLo);
  const liveMid = item?.mid_price || item?.low || rangeLo;
  const livePosPct = Math.max(2, Math.min(98, ((liveMid - rangeLo) / rangeSpan) * 100));
  const vwapPosPct =
    item?.vwap_24h && item.vwap_24h > 0
      ? Math.max(4, Math.min(96, ((item.vwap_24h - rangeLo) / rangeSpan) * 100))
      : null;
  const zoneLabel =
    livePosPct <= 32
      ? { text: 'Near 48h Low · Buy Zone', cls: 'text-emerald-400' }
      : livePosPct >= 70
        ? { text: 'Near 48h High · Take Profit', cls: 'text-amber-300' }
        : { text: 'Mid 48h Range', cls: 'text-zinc-300' };

  const verdict = item ? getSimpleActionVerdict(item) : null;
  const pressureTitle =
    buyFlowPct >= 60 ? 'Buyers Winning' : buyFlowPct <= 40 ? 'Sellers Dumping' : 'Balanced Flow';
  const pressureTitleCls =
    buyFlowPct >= 60 ? 'text-emerald-400' : buyFlowPct <= 40 ? 'text-rose-400' : 'text-zinc-200';

  return (
    <div className="space-y-4 pb-8">
      {/* ===================================================================== */}
      {/* 1. CRISP TOP ACTION BAR                                               */}
      {/* ===================================================================== */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#0a0a0e] px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Left: Back + Icon + Name */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.09] bg-[#121218] text-zinc-300 transition hover:border-white/[0.2] hover:text-white"
              title={`Back to ${backLabel}`}
            >
              <ArrowLeft className="h-4 w-4" />
            </button>

            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-[#13131a]">
              {item?.icon ? (
                <img src={wikiIconUrl(item.icon)} alt={item.name} className="h-7 w-7 object-contain" />
              ) : (
                <Sparkles className="h-4 w-4 text-amber-400" />
              )}
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-lg font-bold tracking-tight text-zinc-100">
                  {item?.name || (loadingItem ? 'Loading...' : `Item #${itemId}`)}
                </h1>
                {item?.is_tax_exempt && (
                  <span className="rounded-md border border-emerald-500/30 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                    0% TAX
                  </span>
                )}
                {item?.is_mega_rare_capped && (
                  <span className="rounded-md border border-amber-500/30 bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                    5M CAP
                  </span>
                )}
              </div>
              {item && (
                <div className="text-[11px] font-mono-num text-zinc-500">
                  Limit {item.buy_limit ? item.buy_limit.toLocaleString() : '—'} · {item.members ? 'P2P' : 'F2P'}
                </div>
              )}
            </div>
          </div>

          {/* Right: 1-Click Copy Buy -> Sell + Net Profit + Watch */}
          {item && (
            <div className="flex flex-wrap items-center gap-2 font-mono-num">
              <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#060609] px-2.5 py-1.5">
                <button
                  type="button"
                  onClick={() => copyGp('bid', item.suggested_buy || item.low)}
                  title={`Click to copy Buy price (quote ${formatAge(item.low_age_sec)})`}
                  className="rounded-lg px-2 py-0.5 text-left transition hover:bg-white/[0.07]"
                >
                  <div className="flex items-center gap-1 font-sans text-[9px] uppercase tracking-wider text-zinc-500">
                    <span>Buy ({formatAge(item.low_age_sec)})</span>
                    {copiedKey === 'bid' ? (
                      <Check className="h-2.5 w-2.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-2.5 w-2.5 text-zinc-600" />
                    )}
                  </div>
                  <div className="text-sm font-bold text-zinc-100">{formatGp(item.suggested_buy || item.low)}</div>
                </button>

                <ArrowRight className="h-3.5 w-3.5 text-zinc-700 shrink-0" />

                <button
                  type="button"
                  onClick={() => copyGp('ask', item.suggested_sell || item.high)}
                  title={`Click to copy Sell price (quote ${formatAge(item.high_age_sec)})`}
                  className="rounded-lg px-2 py-0.5 text-left transition hover:bg-amber-500/10"
                >
                  <div className="flex items-center gap-1 font-sans text-[9px] uppercase tracking-wider text-zinc-500">
                    <span>Sell ({formatAge(item.high_age_sec)})</span>
                    {copiedKey === 'ask' ? (
                      <Check className="h-2.5 w-2.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-2.5 w-2.5 text-zinc-600" />
                    )}
                  </div>
                  <div className="text-sm font-bold text-amber-300">{formatGp(item.suggested_sell || item.high)}</div>
                </button>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#060609] px-3 py-1.5">
                <div className="flex items-center gap-1 font-sans text-[9px] uppercase tracking-wider text-zinc-500">
                  <span>Net Profit</span>
                  <InfoTooltip
                    title="Post-Tax Profit Breakdown"
                    text={`Raw spread: ${formatGp(item.raw_margin)} gp − GE Tax (${taxLabel}): ${formatGp(item.tax)} gp = ${formatSignedGp(item.net_margin)} gp/unit. Max profit per 4h buy limit: ${formatSignedGp(item.max_profit_per_limit)} gp.`}
                    align="right"
                  />
                </div>
                <div className={`text-sm font-bold ${item.net_margin > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {formatSignedGp(item.net_margin, true)}{' '}
                  <span className="text-xs font-semibold opacity-85">
                    ({item.net_roi_pct >= 0 ? '+' : ''}
                    {item.net_roi_pct.toFixed(1)}%)
                  </span>
                </div>
              </div>

              {onToggleOvernightPick && (
                <button
                  type="button"
                  onClick={() => onToggleOvernightPick(item.id)}
                  title={
                    isOvernightPick
                      ? "Remove from Tonight's Overnight Picks"
                      : "Pin into Tonight's Overnight Picks"
                  }
                  className={`flex items-center gap-1.5 rounded-xl border px-3 py-2.5 font-sans text-xs font-semibold transition ${
                    isOvernightPick
                      ? 'border-indigo-400/45 bg-indigo-500/18 text-indigo-200 hover:bg-indigo-500/25'
                      : 'border-white/[0.1] bg-[#13131a] text-zinc-300 hover:border-indigo-400/40 hover:text-indigo-200'
                  }`}
                >
                  <Moon className={`h-3.5 w-3.5 ${isOvernightPick ? 'fill-current' : ''}`} />
                  <span>{isOvernightPick ? 'In Tonight' : 'Overnight'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => onToggleStar({ id: item.id, name: item.name, low: item.low })}
                className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-2.5 font-sans text-xs font-semibold transition ${
                  isStarred
                    ? 'border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/20'
                    : 'border-white/[0.1] bg-[#13131a] text-zinc-300 hover:border-amber-400/40 hover:text-amber-200'
                }`}
              >
                <Star className={`h-3.5 w-3.5 ${isStarred ? 'fill-current' : ''}`} />
                <span>{isStarred ? 'Watching' : 'Watch'}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ===================================================================== */}
      {/* 2. STREAMLINED FULL-WIDTH CINEMA CHART (3 CLEAN LINES BY DEFAULT)     */}
      {/* ===================================================================== */}
      <div
        ref={chartFrameRef}
        className="overflow-hidden rounded-2xl border border-white/[0.09] bg-gradient-to-b from-[#0a0a12] via-[#07070c] to-[#050508] shadow-[0_12px_40px_rgba(0,0,0,0.45)]"
      >
        {/* Clean Single Chart Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.07] bg-[#0a0a0e] px-4 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#060609] p-0.5">
              {TIMEFRAMES.map((tf) => {
                const active = chartWindow === tf.key;
                const isLive = tf.key === 'live';
                return (
                  <button
                    key={tf.key}
                    type="button"
                    onClick={() => {
                      preserveAnchorTsRef.current = null;
                      preserveSpanSecRef.current = null;
                      setHistoryNotice(null);
                      if (chartWindow === tf.key) {
                        resetViewFnRef.current?.();
                      } else {
                        setChartWindow(tf.key);
                      }
                    }}
                    title={tf.hint}
                    className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                      active
                        ? isLive
                          ? 'bg-emerald-400 text-zinc-950'
                          : 'bg-zinc-100 text-zinc-950'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {isLive && (
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          active ? 'bg-zinc-950 animate-pulse' : 'bg-emerald-400 animate-pulse'
                        }`}
                      />
                    )}
                    {tf.label}
                  </button>
                );
              })}
            </div>

            {isScrolledBack && (
              <button
                type="button"
                onClick={() => resetViewFnRef.current?.()}
                className="rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
              >
                Latest ▸
              </button>
            )}

            {historyNotice && (
              <span className="rounded-lg border border-sky-400/30 bg-sky-500/12 px-2 py-1 text-[11px] text-sky-200">
                {historyNotice}
              </span>
            )}

            {/* Minimal Optional Overlays with Tooltips */}
            {item?.ml && (
              <button
                type="button"
                onClick={() => setShowAiForecast((v) => !v)}
                className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                  showAiForecast
                    ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                    : 'border-white/[0.08] bg-[#060609] text-zinc-500 hover:text-zinc-200'
                }`}
              >
                <Brain className="h-3 w-3" />
                <span>AI Path</span>
              </button>
            )}

            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowVwapLines((v) => !v)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                  showVwapLines
                    ? 'border-violet-400/40 bg-violet-500/15 text-violet-200'
                    : 'border-white/[0.08] bg-[#060609] text-zinc-500 hover:text-zinc-200'
                }`}
              >
                VWAP
              </button>
              <InfoTooltip
                title="VWAP (Volume-Weighted Average Price)"
                text="The fair average price where most real GP volume traded over the last 24h and 7d. Buying below VWAP gives you a natural rebound cushion."
              />
            </div>

            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowTaxBreakeven((v) => !v)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                  showTaxBreakeven
                    ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-200'
                    : 'border-white/[0.08] bg-[#060609] text-zinc-500 hover:text-zinc-200'
                }`}
              >
                Tax Line
              </button>
              <InfoTooltip
                title="GE Tax Breakeven Line"
                text="Shows the exact minimum Sell price above your current Buy bid required to break even after OSRS's 2% GE tax (capped at 5M gp, 0% on exempt items)."
              />
            </div>

            <button
              type="button"
              onClick={() => {
                setMeasureMode((m) => {
                  const next = !m;
                  if (!next) {
                    setMeasureA(null);
                    setMeasureB(null);
                  }
                  return next;
                });
              }}
              className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                measureMode
                  ? 'border-sky-400/45 bg-sky-500/18 text-sky-200'
                  : 'border-white/[0.08] bg-[#060609] text-zinc-500 hover:text-zinc-200'
              }`}
              title="Click Entry (A) then Exit (B) on the chart to calculate exact post-tax profit"
            >
              <Ruler className="h-3 w-3" />
              <span>Measure</span>
            </button>

            <button
              type="button"
              onClick={() => {
                forceFetchRef.current = true;
                setChartReloadNonce((n) => n + 1);
              }}
              className="rounded-lg border border-white/[0.08] bg-[#060609] p-1.5 text-zinc-500 hover:text-white transition"
              title="Reload candles"
            >
              <RefreshCw className={`h-3 w-3 ${loadingChart ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Right: Clean Hovered Candle Readout */}
          {displayPoint && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono-num">
              <span className="text-zinc-500">{displayTimeStr}</span>
              <span>
                <span className="text-amber-400">Ask</span>{' '}
                <strong className="text-zinc-100">{formatGp(displayPoint.avgHighPrice)}</strong>
              </span>
              <span>
                <span className="text-zinc-400">Bid</span>{' '}
                <strong className="text-zinc-100">{formatGp(displayPoint.avgLowPrice)}</strong>
              </span>
              {hoverSpread !== null && (
                <span className="text-zinc-400">
                  Spread <strong className="text-amber-200">{formatGp(hoverSpread)}</strong>
                </span>
              )}
              <span className="text-emerald-400">↑ {(displayPoint.highPriceVolume || 0).toLocaleString()}</span>
              <span className="text-rose-400">↓ {(displayPoint.lowPriceVolume || 0).toLocaleString()}</span>
            </div>
          )}
        </div>

        {/* Canvas */}
        {loadingChart && points.length === 0 ? (
          <div className="flex h-[580px] items-center justify-center text-xs text-zinc-500">
            Loading {chartWindow.toUpperCase()} price &amp; order-flow chart...
          </div>
        ) : points.length === 0 ? (
          <div className="flex h-[580px] items-center justify-center text-xs text-zinc-500">
            No historical candle points returned for this timeframe.
          </div>
        ) : (
          <div>
            <div className="relative">
              {measureMode && (
                <div className="absolute right-24 top-3 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-sky-400/40 bg-[#071018]/92 px-3 py-1.5 text-[11px] backdrop-blur-md font-mono-num shadow-lg">
                  <Ruler className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                  {!measureA ? (
                    <span className="font-sans text-sky-200">Click Entry (A) on chart</span>
                  ) : !measureB ? (
                    <span className="font-sans text-sky-200">
                      A: <strong className="font-mono-num text-white">{formatGp(measureA.price)} gp</strong> — click Exit (B)
                    </span>
                  ) : (
                    (() => {
                      const rawDelta = measureB.price - measureA.price;
                      const taxPaid = calcGeTax(measureB.price, Boolean(item?.is_tax_exempt));
                      const netProfit = rawDelta - taxPaid;
                      const netRoi = measureA.price > 0 ? (netProfit / measureA.price) * 100 : 0;
                      return (
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                          <span className="text-zinc-300">
                            {formatGp(measureA.price)} → <span className="text-amber-300">{formatGp(measureB.price)}</span>
                          </span>
                          <span className="text-zinc-500">({formatDurationSpan(measureB.ts - measureA.ts)})</span>
                          <span className="text-zinc-500">Tax −{formatGp(taxPaid, true)}</span>
                          <span className={`font-bold ${netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            Net {formatSignedGp(netProfit)} ({netRoi >= 0 ? '+' : ''}
                            {netRoi.toFixed(2)}%)
                          </span>
                        </div>
                      );
                    })()
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMeasureA(null);
                      setMeasureB(null);
                    }}
                    className="ml-1 rounded p-0.5 text-zinc-400 hover:bg-white/[0.1] hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}
              {/* Non-overlapping AI forecast milestone nodes + frosted obsidian pills */}
              <div
                className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
                aria-hidden="true"
              >
                <div
                  ref={aiNode1Ref}
                  style={{ opacity: 0, left: 0, top: 0 }}
                  className="absolute will-change-transform transition-opacity duration-150"
                >
                  <span className="block h-2.5 w-2.5 rounded-full bg-sky-300 ring-2 ring-[#07070c] shadow-[0_0_10px_rgba(56,189,248,0.95)]" />
                  <div
                    ref={aiPill1Ref}
                    className="absolute left-1/2 whitespace-nowrap rounded-full border border-sky-400/40 bg-[#080c14]/95 px-2 py-0.5 font-mono-num text-[10px] font-bold text-sky-200 shadow-[0_4px_14px_rgba(0,0,0,0.65)] backdrop-blur-sm transition-opacity duration-150"
                  />
                </div>
                <div
                  ref={aiNode2Ref}
                  style={{ opacity: 0, left: 0, top: 0 }}
                  className="absolute will-change-transform transition-opacity duration-150"
                >
                  <span className="block h-2.5 w-2.5 rounded-full bg-cyan-300 ring-2 ring-[#07070c] shadow-[0_0_12px_rgba(34,211,238,0.95)]" />
                  <div
                    ref={aiPill2Ref}
                    className="absolute left-1/2 whitespace-nowrap rounded-full border border-cyan-400/45 bg-[#080c14]/95 px-2 py-0.5 font-mono-num text-[10px] font-bold text-cyan-200 shadow-[0_4px_14px_rgba(0,0,0,0.65)] backdrop-blur-sm transition-opacity duration-150"
                  />
                </div>
              </div>
              <div ref={priceContainerRef} className={`w-full ${measureMode ? 'cursor-crosshair' : ''}`} />
            </div>

            {/* Clean Lower Pane Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-y border-white/[0.07] bg-[#0a0a0e] px-4 py-1.5 text-[10px]">
              <div className="flex items-center gap-2">
                <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#060609] p-0.5 font-semibold">
                  <button
                    type="button"
                    onClick={() => setLowerMode('volume_cvd')}
                    className={`rounded-md px-2.5 py-0.5 transition ${
                      lowerMode === 'volume_cvd' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-500 hover:text-zinc-200'
                    }`}
                  >
                    Volume &amp; Flow
                  </button>
                  <button
                    type="button"
                    onClick={() => setLowerMode('ofi_wave')}
                    className={`rounded-md px-2.5 py-0.5 transition ${
                      lowerMode === 'ofi_wave' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-500 hover:text-zinc-200'
                    }`}
                  >
                    Pressure Wave
                  </button>
                </div>
                <InfoTooltip
                  title="Volume, CVD & Pressure Wave"
                  text="Green bars pointing UP = instant buys hitting asks. Red bars pointing DOWN = instant sells hitting bids. The blue CVD line tracks cumulative net buying over time; Pressure Wave shows pure buy vs. sell balance (-100% to +100%)."
                  align="left"
                />
              </div>

              <div className="flex items-center gap-3 text-zinc-500">
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-xs bg-emerald-400" /> Buys
                </span>
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-xs bg-rose-400" /> Sells
                </span>
                {lowerMode === 'volume_cvd' && (
                  <span className="flex items-center gap-1">
                    <span className="h-0.5 w-3 bg-sky-400" /> Net Flow (CVD)
                  </span>
                )}
              </div>
            </div>

            <div ref={volContainerRef} className="w-full" />
          </div>
        )}
      </div>

      {/* ===================================================================== */}
      {/* 3. VISUAL DECISION DECK (3 CLEAN VISUAL CARDS — ZERO WALLS OF TEXT)   */}
      {/* ===================================================================== */}
      {item && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* CARD 1: Flagship AI Flip Odds (Premium Obsidian-Cyan Glass Module) */}
          {(() => {
            const p30 = item.ml?.prob_30m_pct ?? -1;
            const p4 = item.ml?.prob_4h_pct ?? -1;
            const p12 = item.ml?.prob_12h_pct ?? -1;
            const maxP = Math.max(p30, p4, p12);
            const bestKey: '30m' | '4h' | '12h' | null =
              maxP < 50 ? null : p30 === maxP ? '30m' : p4 === maxP ? '4h' : '12h';
            const bestTarget =
              bestKey === '30m'
                ? item.ml?.target_30m_price
                : bestKey === '4h'
                  ? item.ml?.target_4h_price
                  : bestKey === '12h'
                    ? item.ml?.target_12h_price
                    : null;
            const bestRoi =
              bestKey === '30m'
                ? item.ml?.pred_30m_roi_pct
                : bestKey === '4h'
                  ? item.ml?.pred_4h_roi_pct
                  : bestKey === '12h'
                    ? item.ml?.pred_12h_roi_pct
                    : null;

            return (
              <div className="relative overflow-hidden rounded-2xl border border-cyan-400/25 bg-gradient-to-br from-[#0b111c] via-[#090b11] to-[#0a0a0e] p-4 shadow-[0_0_36px_rgba(34,211,238,0.09)] flex flex-col justify-between gap-3">
                {/* Luminous top highlight & ambient corner glow */}
                <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-400/75 to-transparent" />
                <div className="pointer-events-none absolute -left-14 -top-14 h-36 w-36 rounded-full bg-cyan-400/[0.09] blur-2xl" />

                <div className="relative flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-cyan-400/35 bg-gradient-to-br from-cyan-400/20 to-emerald-400/10 shadow-[0_0_16px_rgba(34,211,238,0.2)]">
                      <Brain className="h-3.5 w-3.5 text-cyan-300" />
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-bold tracking-tight text-white">
                        <span className="bg-gradient-to-r from-white via-cyan-100 to-cyan-300 bg-clip-text text-transparent">
                          AI Flip Odds
                        </span>
                        <InfoTooltip
                          title="3-Horizon Post-Tax AI Intelligence"
                          text="Gradient-boosted models trained on live 5m & 1h GE microstructure. 30m grades fast two-sided execution (≥ +0.25% net), 4h grades intraday flips (≥ +0.5% net), and 12h grades overnight swings (≥ +1.2% net) — all after exact 2% GE tax."
                          align="left"
                        />
                      </div>
                      <div className="text-[9.5px] font-medium text-cyan-300/60">Post-tax neural forecast</div>
                    </div>
                  </div>
                  {verdict && (
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-bold backdrop-blur-sm ${verdict.cls}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${verdict.dot}`} />
                      {verdict.label}
                    </span>
                  )}
                </div>

                <div className="relative grid grid-cols-3 gap-2 pt-1">
                  <HorizonRing
                    label="30m"
                    sublabel="Quick"
                    prob={item.ml?.prob_30m_pct}
                    roi={item.ml?.pred_30m_roi_pct}
                    targetPrice={item.ml?.target_30m_price}
                    featured={bestKey === '30m'}
                    copied={copiedKey === 't30'}
                    onCopy={() => copyGp('t30', item.ml?.target_30m_price)}
                    tooltip="Active 30-minute flip odds trained on 5m microstructure candles — requires both buys and sells to fill profitably after 2% GE tax."
                  />
                  <HorizonRing
                    label="4h"
                    sublabel="Intraday"
                    prob={item.ml?.prob_4h_pct}
                    roi={item.ml?.pred_4h_roi_pct}
                    targetPrice={item.ml?.target_4h_price}
                    featured={bestKey === '4h'}
                    copied={copiedKey === 't4'}
                    onCopy={() => copyGp('t4', item.ml?.target_4h_price)}
                    tooltip="Intraday 4-hour odds of clearing ≥ +0.5% net profit after 2% GE tax."
                  />
                  <HorizonRing
                    label="12h"
                    sublabel="Overnight"
                    prob={item.ml?.prob_12h_pct}
                    roi={item.ml?.pred_12h_roi_pct}
                    targetPrice={item.ml?.target_12h_price}
                    featured={bestKey === '12h'}
                    copied={copiedKey === 't12'}
                    onCopy={() => copyGp('t12', item.ml?.target_12h_price)}
                    tooltip="Overnight 12-hour odds of clearing ≥ +1.2% net profit after 2% GE tax."
                  />
                </div>

                {/* Sleek Best-Edge Summary Strip */}
                {bestKey && bestTarget && bestRoi !== null && bestRoi !== undefined && (
                  <button
                    type="button"
                    onClick={() => copyGp('best-ai', bestTarget)}
                    title={`Click to copy top AI sell target (${formatGp(bestTarget)} gp)`}
                    className="relative flex w-full items-center justify-between rounded-xl border border-cyan-400/20 bg-cyan-500/[0.06] px-3 py-1.5 text-[11px] font-mono-num transition hover:border-cyan-400/45 hover:bg-cyan-500/[0.11]"
                  >
                    <span className="flex items-center gap-1.5 font-sans text-[10px] font-semibold uppercase tracking-wider text-cyan-200/80">
                      <Sparkles className="h-3 w-3 text-cyan-300" />
                      Top Horizon · {bestKey}
                    </span>
                    <span className="flex items-center gap-2 font-bold text-white">
                      <span>{formatGp(bestTarget)} gp</span>
                      <span className={bestRoi >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        ({bestRoi >= 0 ? '+' : ''}
                        {bestRoi.toFixed(1)}%)
                      </span>
                      {copiedKey === 'best-ai' ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3 text-cyan-300/60" />
                      )}
                    </span>
                  </button>
                )}
              </div>
            );
          })()}

          {/* CARD 2: Live Buying vs. Selling Tug-of-War */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#0a0a0e] p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-100">
                <span>Buying vs. Selling</span>
                <InfoTooltip
                  title="Live Order Flow (OFI)"
                  text="Compares players instant-buying at Ask (emerald) against players instant-selling into Bid (rose). Strong green = upward demand lifting asks; heavy red = sellers dumping into bids."
                />
              </div>
              <span className={`text-xs font-bold ${pressureTitleCls}`}>{pressureTitle}</span>
            </div>

            {/* Bold Visual Tug-of-War Bar */}
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between font-mono-num text-xs">
                <span className="font-bold text-emerald-400">
                  {buyFlowPct}% Buy{' '}
                  <span className="text-[10px] font-normal text-zinc-500">({formatGp(buyGpPerHr, true)}/h)</span>
                </span>
                <span className="font-bold text-rose-400">
                  <span className="text-[10px] font-normal text-zinc-500">({formatGp(sellGpPerHr, true)}/h)</span>{' '}
                  {sellFlowPct}% Sell
                </span>
              </div>
              <div className="flex h-3 w-full overflow-hidden rounded-full bg-rose-500/75">
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 to-emerald-400 transition-all duration-500"
                  style={{ width: `${buyFlowPct}%` }}
                />
              </div>
            </div>

            {/* Centered Visual 5m / 1h / 24h Momentum Bars */}
            <div className="space-y-2.5 pt-1">
              <CenteredPressureBar label="5m Tape" value={item.ofi_5m || 0} />
              <CenteredPressureBar label="1h Flow" value={item.ofi_1h || 0} />
              <CenteredPressureBar label="24h Flow" value={item.ofi_24h || 0} />
            </div>
          </div>

          {/* CARD 3: 48h Price Zone Slider & Quick Health Tiles */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#0a0a0e] p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-100">
                <span>48h Price Zone</span>
                <InfoTooltip
                  title="48h Buy / Sell Position & VWAP"
                  text="Shows where current price sits inside the last 48 hours' range. The violet tick marks 24h VWAP (volume-weighted fair value). Entering left of VWAP lowers risk."
                />
              </div>
              <span className={`text-[11px] font-bold ${zoneLabel.cls}`}>{zoneLabel.text}</span>
            </div>

            {/* Visual Range Track */}
            <div className="rounded-xl border border-white/[0.06] bg-[#060609] p-3 space-y-2">
              <div className="relative h-2.5 w-full rounded-full bg-gradient-to-r from-emerald-500/30 via-zinc-700/40 to-amber-500/35">
                {vwapPosPct !== null && (
                  <div
                    className="absolute -top-1 h-4.5 w-0.5 rounded-full bg-violet-400"
                    style={{ left: `${vwapPosPct}%` }}
                    title={`24h VWAP: ${formatGp(item.vwap_24h)} gp`}
                  />
                )}
                <div
                  className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#060609] bg-amber-300 shadow-[0_0_10px_rgba(251,191,36,0.75)] transition-all duration-500"
                  style={{ left: `${livePosPct}%` }}
                  title={`Current Mid: ${formatGp(liveMid)} gp`}
                />
              </div>
              <div className="flex items-center justify-between font-mono-num text-[10.5px]">
                <span className="text-emerald-400/90">Low {formatGp(rangeLo, true)}</span>
                {item.vwap_24h && (
                  <span className="text-violet-300">VWAP {formatGp(item.vwap_24h, true)}</span>
                )}
                <span className="text-amber-300/90">High {formatGp(rangeHi, true)}</span>
              </div>
            </div>

            {/* 4 Ultra-Clean Visual Stat Pills */}
            <div className="grid grid-cols-2 gap-2 font-mono-num text-xs">
              <div className="rounded-xl border border-white/[0.06] bg-[#060609] px-3 py-2">
                <div className="flex items-center justify-between font-sans text-[10px] text-zinc-500">
                  <span>Activity</span>
                  <InfoTooltip
                    title="Trading Activity"
                    text="4-bar meter grades how frequently this item trades across 5m/1h/24h volume and GP turnover."
                  />
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <VolumeIndicator
                    vol5m={item.vol_5m}
                    vol1h={item.vol_1h}
                    vol24h={item.vol_24h}
                    unitPrice={item.mid_price || item.low || 0}
                    compact
                  />
                  <span className="font-bold text-zinc-200">{formatGp(item.vol_1h, true)}/h</span>
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#060609] px-3 py-2">
                <div className="flex items-center justify-between font-sans text-[10px] text-zinc-500">
                  <span>Safety</span>
                  <InfoTooltip
                    title="Safety Score (0–100)"
                    text="Grades quote freshness, liquidity depth, and manipulation resistance. 70+ is ideal for stress-free flipping."
                    align="right"
                  />
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
                    <div
                      className={`h-full rounded-full ${
                        item.safety_score >= 75
                          ? 'bg-emerald-400'
                          : item.safety_score >= 55
                            ? 'bg-amber-400'
                            : 'bg-rose-400'
                      }`}
                      style={{ width: `${Math.min(100, item.safety_score)}%` }}
                    />
                  </div>
                  <span className="font-bold text-zinc-100">{item.safety_score}</span>
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#060609] px-3 py-2">
                <div className="flex items-center justify-between font-sans text-[10px] text-zinc-500">
                  <span>{item.alch_floor_pct !== null && item.alch_floor_pct <= 10 ? 'Alch Floor' : '4h Limit Max'}</span>
                  <InfoTooltip
                    title={item.alch_floor_pct !== null && item.alch_floor_pct <= 10 ? 'High-Alch Price Floor' : 'Max Profit per 4h GE Buy Limit'}
                    text={
                      item.alch_floor_pct !== null && item.alch_floor_pct <= 10
                        ? `High Alch value (${formatGp(item.highalch)} gp minus Nature Rune) creates a hard downside price floor.`
                        : `Maximum post-tax profit if you fill the full ${item.buy_limit.toLocaleString()}x 4-hour Grand Exchange buy limit.`
                    }
                  />
                </div>
                <div className="mt-1 font-bold text-zinc-100">
                  {item.alch_floor_pct !== null && item.alch_floor_pct <= 10
                    ? `${item.alch_floor_pct >= 0 ? '+' : ''}${item.alch_floor_pct.toFixed(1)}% above`
                    : item.max_profit_per_limit > 0
                      ? formatSignedGp(item.max_profit_per_limit, true)
                      : '—'}
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#060609] px-3 py-2">
                <div className="flex items-center justify-between font-sans text-[10px] text-zinc-500">
                  <span>Tape Health</span>
                  <InfoTooltip
                    title="Market Integrity Check"
                    text="Flags stale quotes, 1–3 gp FIFO queue traps, extreme price spikes, or sudden drops."
                    align="right"
                  />
                </div>
                <div className="mt-1 flex items-center gap-1.5 font-sans text-xs font-bold">
                  {item.manipulation_flags.length > 0 ? (
                    <span
                      className="flex items-center gap-1 truncate text-amber-300"
                      title={item.manipulation_flags.join(', ')}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      {item.manipulation_flags[0].replace(/_/g, ' ')}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-emerald-400">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                      Clean Tape
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
