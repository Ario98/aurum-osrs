import { Activity, Brain } from 'lucide-react';
import { MLBacktest } from '../components/MLBacktest';
import { SystemHealth } from '../components/SystemHealth';

export type SettingsSubTab = 'ml' | 'health';

interface Props {
  activeSubTab: SettingsSubTab;
  onChangeSubTab: (tab: SettingsSubTab) => void;
  onModelUpdated?: () => void;
}

export function Settings({ activeSubTab, onChangeSubTab, onModelUpdated }: Props) {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap gap-0.5 rounded-xl border border-white/[0.08] bg-[#0a0a0e] p-1">
          <button
            type="button"
            onClick={() => onChangeSubTab('ml')}
            className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              activeSubTab === 'ml'
                ? 'bg-zinc-100 text-zinc-950'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Brain className="h-3.5 w-3.5" />
            ML &amp; Backtest
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab('health')}
            className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              activeSubTab === 'health'
                ? 'bg-zinc-100 text-zinc-950'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            System &amp; Data Health
          </button>
        </div>
      </div>

      {activeSubTab === 'health' ? (
        <SystemHealth />
      ) : (
        <MLBacktest onModelUpdated={onModelUpdated} />
      )}
    </div>
  );
}
