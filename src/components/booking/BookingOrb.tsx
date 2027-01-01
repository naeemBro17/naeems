import { forwardRef, useId } from 'react';

export interface OrbLook {
  /** The Orb turns into the flower while it works. */
  thinking: boolean;
  /** Smiling eyes and a small hop. */
  happy: boolean;
  /** Just landed: the eyes open, two rings. */
  waking: boolean;
  /** Came without the flying button (a direct link): drops in. */
  dropping: boolean;
  /** The message is ready: two rings. */
  won: boolean;
  /** Not on screen yet: the flying button is still on its way. */
  hidden: boolean;
  /** Where the eyes look, in the drawing's own units. */
  x: number;
  y: number;
}

export const CALM_ORB: OrbLook = {
  thinking: false,
  happy: false,
  waking: false,
  dropping: false,
  won: false,
  hidden: false,
  x: 0,
  y: 0,
};

const PETAL = 'M32 32C21 25 22 9 32 6C42 9 43 25 32 32z';
const PETALS = ['#ff7a45', '#ff8f60', '#ffa47c', '#ff8f60', '#ff7a45'];

/** Fix 176: the Orb of /book. The same mark as components/shared/
 *  AssistantMark, with eyes that look, smile and blink on demand. */
export const BookingOrb = forwardRef<HTMLDivElement, { look: OrbLook }>(function BookingOrb({ look }, ref) {
  const gradient = `bk-g-${useId().replace(/:/g, '')}`;
  const classes = ['bk-orb'];
  if (look.thinking) classes.push('bk-orb--think');
  if (look.happy) classes.push('bk-orb--happy');
  if (look.waking) classes.push('bk-orb--wake');
  if (look.dropping) classes.push('bk-orb--drop');
  if (look.won) classes.push('bk-orb--won');
  if (look.hidden) classes.push('bk-orb--hidden');
  return (
    <div ref={ref} className={classes.join(' ')} aria-hidden="true" data-testid="booking-orb">
      <span className="bk-ring" />
      <span className="bk-ring" />
      <span className="bk-aura">
        <i />
      </span>
      <svg viewBox="0 0 64 64">
        <defs>
          <radialGradient id={gradient} cx="35%" cy="30%">
            <stop offset="0" stopColor="#ffc2a8" />
            <stop offset=".55" stopColor="#ff7a45" />
            <stop offset="1" stopColor="#e5602c" />
          </radialGradient>
        </defs>
        <g className="bk-ball">
          <g className="bk-body">
            <circle cx="32" cy="32" r="26" fill={`url(#${gradient})`} />
            <ellipse cx="23" cy="21" rx="7" ry="4" fill="#fff" opacity=".5" transform="rotate(-25 23 21)" />
            <g className="bk-look" style={{ transform: `translate(${look.x}px, ${look.y}px)` }}>
              <g className="bk-open">
                <ellipse cx="25" cy="33" rx="3.3" ry="4.4" fill="#2a1408" />
                <ellipse cx="39" cy="33" rx="3.3" ry="4.4" fill="#2a1408" />
              </g>
              <g className="bk-smile" fill="none" stroke="#2a1408" strokeWidth="2.6" strokeLinecap="round">
                <path d="M21 34.5q4-6 8 0M35 34.5q4-6 8 0" />
              </g>
            </g>
          </g>
        </g>
        <g className="bk-petals">
          <g className="bk-spin">
            {PETALS.map((fill, i) => (
              <path key={i} transform={`rotate(${i * 72} 32 32)`} d={PETAL} fill={fill} />
            ))}
            <circle cx="32" cy="32" r="5" fill="#fff" />
          </g>
        </g>
      </svg>
    </div>
  );
});
