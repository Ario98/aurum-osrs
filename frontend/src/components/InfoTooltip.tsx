import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';

interface Props {
  title?: string;
  text: string;
  align?: 'left' | 'center' | 'right';
  className?: string;
}

/**
 * Plain-English hover + tap "?" tooltip rendered via a viewport-clamped portal
 * so it is never clipped by overflow-hidden containers or hidden under sticky headers.
 */
export function InfoTooltip({ title, text, align = 'center', className = '' }: Props) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: 'above' | 'below' } | null>(null);
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const computePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = 264;
    const pad = 12;

    // Flip below if close to top of viewport (e.g. near sticky header / Watch Bar)
    const placement: 'above' | 'below' = rect.top < 175 ? 'below' : 'above';
    const top = placement === 'below' ? rect.bottom + 8 : rect.top - 8;

    let left = rect.left + rect.width / 2 - width / 2;
    if (align === 'left') left = rect.left;
    else if (align === 'right') left = rect.right - width;
    left = Math.max(pad, Math.min(window.innerWidth - width - pad, left));

    setCoords({ top, left, placement });
  }, [align]);

  const handleOpen = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    computePosition();
    setOpen(true);
  };

  const handleScheduleClose = () => {
    closeTimerRef.current = window.setTimeout(() => setOpen(false), 90);
  };

  useEffect(() => {
    if (!open) return;
    computePosition();
    const onOutside = (e: MouseEvent) => {
      if (triggerRef.current && !triggerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onScrollOrResize = () => computePosition();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, computePosition]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  return (
    <span
      ref={triggerRef}
      className={`relative inline-flex items-center align-middle ${className}`}
      onMouseEnter={handleOpen}
      onMouseLeave={handleScheduleClose}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (open) setOpen(false);
          else handleOpen();
        }}
        aria-label={title ? `Info: ${title}` : 'More info'}
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-zinc-500 transition hover:text-zinc-200 focus:outline-none"
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="tooltip"
            onMouseEnter={handleOpen}
            onMouseLeave={handleScheduleClose}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: 264,
              transform: coords.placement === 'above' ? 'translateY(-100%)' : 'none',
            }}
            className="z-[9999] rounded-xl border border-white/[0.15] bg-[#101018]/96 p-3 text-left text-[11px] font-normal normal-case tracking-normal leading-relaxed text-zinc-300 shadow-[0_14px_38px_rgba(0,0,0,0.72)] backdrop-blur-xl"
          >
            {title && <div className="mb-1 font-semibold text-zinc-100">{title}</div>}
            <div>{text}</div>
          </div>,
          document.body,
        )}
    </span>
  );
}
