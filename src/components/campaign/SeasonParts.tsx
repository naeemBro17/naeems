import { useId, useState, type ReactNode } from 'react';
import { moonLitPath, moonPhase } from '../../lib/moonPhase';
import { two, type Left } from './useCountdown';
import '../../styles/fix172-season.css';

export function ArrowIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

/** Tonight's real moon: its lit part follows the date. */
export function RealMoon({ className }: { className?: string }) {
  const id = useId().replace(/:/g, '');
  const [phase] = useState(() => moonPhase(Date.now()));
  return (
    <svg className={className} viewBox="-50 -50 100 100" aria-hidden="true" focusable="false">
      <defs>
        <filter id={`${id}b`} x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation="1.1" />
        </filter>
        <mask id={`${id}m`} maskUnits="userSpaceOnUse" x="-50" y="-50" width="100" height="100">
          <path d={moonLitPath(phase, 49)} fill="#fff" filter={`url(#${id}b)`} />
        </mask>
      </defs>
      <g transform="rotate(32)">
        <circle r="48.5" fill="#FFF3D0" opacity="0.06" />
        <image href="/campaign/moon.webp" x="-49" y="-49" width="98" height="98" mask={`url(#${id}m)`} />
      </g>
    </svg>
  );
}

/** The countdown: one glass strip, four numbers. */
export function SeasonTimer({ left }: { left: Left }) {
  const parts: [string, string][] = [
    [two(left.d), 'DAYS'],
    [two(left.h), 'HRS'],
    [two(left.m), 'MINS'],
    [two(left.s), 'SECS'],
  ];
  return (
    <span className="ssn-timer" role="timer" aria-label={`Ends in ${left.d} days ${left.h} hours ${left.m} minutes`}>
      {parts.map(([v, l]) => (
        <span key={l} className="ssn-tb" data-testid={`cmp-${l.toLowerCase()}`}>
          <b>{v}</b>
          <small>{l}</small>
        </span>
      ))}
    </span>
  );
}

/** The campaign page's header: the scene from edge to edge, melting into the page. */
export function SeasonHero({ season, name, line, left, back, scene }: { season: 'ramadan' | 'summer'; name: string; line: string; left: Left; back?: ReactNode; scene?: ReactNode }) {
  return (
    <section className={`ssn ssn--${season} ssn-hero`} data-testid="campaign-hero" aria-label={name}>
      <span className="ssn-art" aria-hidden="true" />
      {scene}
      {back}
      <h1 className="ssn-hero__title">{name}</h1>
      <p className="ssn-hero__line">{line}</p>
      <span className="ssn-hero__ends" role="timer" aria-label={`Ends in ${left.d} days ${left.h} hours ${left.m} minutes`}>
        Ends in <b>{two(left.d)}d {two(left.h)}h {two(left.m)}m</b>
      </span>
    </section>
  );
}
