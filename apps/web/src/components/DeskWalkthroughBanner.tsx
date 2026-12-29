import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { UI_STRINGS } from '../strings';
import type { DeskTab } from './DeskHeader';

export type TourSpotlightTarget = 'dispatchers' | 'main';

export interface WalkthroughStep {
  readonly tab: DeskTab;
  readonly target: TourSpotlightTarget;
  readonly text: string;
}

export const WALKTHROUGH_STEPS: readonly WalkthroughStep[] = [
  { tab: 'drivers', target: 'main', text: UI_STRINGS.deskTourDriversText },
  { tab: 'drivers', target: 'dispatchers', text: UI_STRINGS.deskTourDispatchersText },
  { tab: 'round', target: 'main', text: UI_STRINGS.deskTourRoundText },
  { tab: 'lines', target: 'main', text: UI_STRINGS.deskTourLinesText },
  { tab: 'queue', target: 'main', text: UI_STRINGS.deskTourQueueText },
];

export interface DeskWalkthroughBannerProps {
  readonly stepIndex: number;
  readonly onStepChange: (nextIndex: number) => void;
  readonly onExit: () => void;
}

interface TargetRect {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export function DeskWalkthroughBanner({
  stepIndex,
  onStepChange,
  onExit,
}: DeskWalkthroughBannerProps) {
  const step = WALKTHROUGH_STEPS[stepIndex] ?? WALKTHROUGH_STEPS[0];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === WALKTHROUGH_STEPS.length - 1;
  const [rect, setRect] = useState<TargetRect | null>(null);

  useEffect(() => {
    const targetName = step?.target ?? 'main';
    const measure = () => {
      const el = document.querySelector(`[data-tour-target="${targetName}"]`);
      if (el === null) {
        setRect(null);
        return;
      }
      const box = el.getBoundingClientRect();
      const pad = targetName === 'dispatchers' ? 6 : 0;
      setRect({
        top: Math.max(0, box.top - pad),
        left: Math.max(0, box.left - pad),
        width: box.width + pad * 2,
        height: box.height + pad * 2,
      });
    };

    const rafId = window.requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [stepIndex, step?.target]);

  return (
    <>
      {rect !== null ? (
        <div
          aria-hidden="true"
          className={
            step?.target === 'dispatchers'
              ? 'pointer-events-none fixed z-40 rounded-sm border-2 border-warning transition-all duration-200 ease-out'
              : 'pointer-events-none fixed z-40 transition-all duration-200 ease-out'
          }
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
            boxShadow: '0 0 0 9999px rgb(0 0 0 / 0.58)',
          }}
        />
      ) : null}

      <div
        role="region"
        aria-label={UI_STRINGS.deskTourStepLabel(stepIndex + 1, WALKTHROUGH_STEPS.length)}
        className="relative z-50 flex flex-wrap items-center justify-between gap-3 border-b border-warning/30 bg-warning-soft px-5 py-2.5 text-xs sm:px-6"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="shrink-0 rounded-full bg-warning px-2 py-0.5 text-[11px] font-semibold tabular-nums text-on-accent">
            {UI_STRINGS.deskTourStepLabel(stepIndex + 1, WALKTHROUGH_STEPS.length)}
          </span>
          <p className="text-ink">{step?.text}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={isFirst}
            onClick={() => onStepChange(stepIndex - 1)}
            className="desk-btn inline-flex h-7 items-center gap-1 rounded-sm border border-line bg-panel px-2 text-xs font-medium text-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronLeft aria-hidden="true" size={13} strokeWidth={1.75} />
            <span>{UI_STRINGS.deskTourBack}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (isLast) {
                onExit();
              } else {
                onStepChange(stepIndex + 1);
              }
            }}
            className="desk-btn inline-flex h-7 items-center gap-1 rounded-sm bg-warning px-2.5 text-xs font-medium text-on-accent hover:opacity-90"
          >
            <span>{isLast ? UI_STRINGS.deskTourFinish : UI_STRINGS.deskTourNext}</span>
            {!isLast ? <ChevronRight aria-hidden="true" size={13} strokeWidth={1.75} /> : null}
          </button>
          <button
            type="button"
            onClick={onExit}
            aria-label={UI_STRINGS.deskTourExit}
            className="desk-btn inline-flex h-7 w-7 items-center justify-center rounded-sm text-ink-2 hover:bg-panel hover:text-ink"
          >
            <X aria-hidden="true" size={14} strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </>
  );
}
