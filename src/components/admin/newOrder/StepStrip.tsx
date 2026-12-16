export type StepState = 'ok' | 'missing' | 'idle';

export interface StepItem {
  id: string;
  label: string;
  state: StepState;
}

interface StepStripProps {
  steps: StepItem[];
  onJump: (id: string) => void;
}

/** Fix 96: Customer · Items · Address · Payment — shortcuts, not tabs. */
export function StepStrip({ steps, onJump }: StepStripProps) {
  return (
    <nav className="f96-strip" aria-label="Order sections" data-testid="f96-strip">
      {steps.map((s) => (
        <button
          key={s.id}
          type="button"
          className={`f96-step f96-step--${s.state}`}
          onClick={() => onJump(s.id)}
          data-testid={`f96-step-${s.id}`}
          data-state={s.state}
        >
          <span className="f96-dot" aria-hidden="true" />
          {s.label}
          <span className="f96-sr">
            {s.state === 'ok' ? ' done' : s.state === 'missing' ? ' needs attention' : ''}
          </span>
        </button>
      ))}
    </nav>
  );
}

export function jumpToSection(id: string): void {
  const el = document.getElementById(`f96-sec-${id}`);
  if (!el) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
}
