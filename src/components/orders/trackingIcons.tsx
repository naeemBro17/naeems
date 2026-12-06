import type { ReactElement } from 'react';

export type TrackIconProps = { size?: number };

export function PendingIcon({ size = 24 }: TrackIconProps): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" fill="currentColor" fillOpacity={0.15} />
      <polyline points="12,7 12,12 15,14" />
    </svg>
  );
}

export function ConfirmedIcon({ size = 24 }: TrackIconProps): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12 2.5 2.5 4.5-4.5" />
    </svg>
  );
}

export function HandedToCourierIcon({ size = 32, tint = '#F3E8FF' }: TrackIconProps & { tint?: string }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 80 1073 820" fill="none" stroke="currentColor" strokeWidth={44} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="165" y="110" width="590" height="525" rx="14" />
      <path d="M395 110v150a12 12 0 0 0 12 12h106a12 12 0 0 0 12-12V110" />
      <line x1="580" y1="503" x2="705" y2="503" />
      <line x1="500" y1="570" x2="705" y2="570" />
      <path d="M30 190 L305 362 L515 378 C548 382 552 425 512 433 L432 445 L505 600 C520 630 500 655 470 645 L440 650 C420 668 395 668 380 660 C360 680 330 690 305 680 C270 650 240 600 232 540 L230 505 L30 420 Z" fill={tint} stroke="none" />
      <path d="M30 190 L305 362 L515 378 C548 382 552 425 512 433 L432 445 L505 600 C520 630 500 655 470 645" />
      <path d="M30 420 L230 505 L232 540 C240 600 270 650 305 680 C330 690 360 680 380 660 C395 668 420 668 440 650 C455 660 480 655 470 645" />
      <path d="M305 362 L230 495" />
      <path d="M290 610 L335 660" />
      <path d="M345 578 L398 645" />
      <path d="M405 550 L468 632" />
      <path d="M1050 718 L840 714" />
      <path d="M1050 860 L840 852" />
      <path d="M840 714 L840 852" />
      <path d="M840 714 C790 700 720 698 660 708 C628 714 628 762 660 766 L705 768" />
      <path d="M640 766 L480 735 C440 728 425 780 460 795 L680 872 C720 882 780 862 840 852" />
    </svg>
  );
}

export function InTransitIcon({ size = 24 }: TrackIconProps): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" />
      <path d="M15 18H9" />
      <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14" />
      <circle cx="17" cy="18" r="2" />
      <circle cx="7" cy="18" r="2" />
    </svg>
  );
}

export function OutForDeliveryIcon({ size = 27 }: TrackIconProps): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" fill="none" stroke="currentColor" strokeWidth={16} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="200" cy="176" r="32" fill="currentColor" fillOpacity={0.2} stroke="none" />
      <circle cx="56" cy="176" r="32" fill="currentColor" fillOpacity={0.2} stroke="none" />
      <circle cx="164" cy="52" r="20" />
      <circle cx="200" cy="176" r="32" />
      <circle cx="56" cy="176" r="32" />
      <polyline points="192,112 152,112 120,80 88,112 128,152 128,200" />
    </svg>
  );
}

export function DeliveredIcon({ size = 27 }: TrackIconProps): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 505 511.62" fill="currentColor" fillRule="evenodd" clipRule="evenodd" aria-hidden="true" focusable="false">
      <path d="m336.11 39.84-115.38 68.94 135.38 18.4 111.32-69.44-131.32-17.9zm26.72 204.57c73.79 0 133.6 59.82 133.6 133.61 0 73.78-59.81 133.6-133.6 133.6-73.79 0-133.6-59.82-133.6-133.6 0-73.79 59.81-133.61 133.6-133.61zm-34.4 114.76 19.91 18.66 45.73-46.46c4.46-4.53 7.28-8.18 12.79-2.51l17.88 18.33c5.88 5.81 5.58 9.22.04 14.62l-66.23 65.01c-11.66 11.46-9.64 12.15-21.48.41l-38.75-38.52c-2.47-2.68-2.19-5.37.51-8.06l20.75-21.52c3.15-3.3 5.64-3.02 8.85.04zm-123.6-233.04-.09 141.71-51.45-35.04-51.46 29.07 6.1-148.91-88.54-12.03v312.98l178.95 23.14c2.52 7.09 5.47 13.98 8.85 20.62L9.3 432.08c-5.17-.21-9.3-4.48-9.3-9.69V89.86c.27-4.05 1.89-6.89 5.72-8.81L182.48.85c1.58-.72 3.52-1.01 5.25-.77l308.18 42.04c5.09.59 8.58 4.77 8.58 9.99v.02L505 280.9c-5.72-8.46-15.57-20.29-19.93-27.77V69.56l-115.81 74.93v59.81a174.846 174.846 0 0 0-19.39.36v-58.82l-145.04-19.71zm-81.52-30.58 112.17-69.44-47.58-6.49L44.24 84.8l79.07 10.75z" />
    </svg>
  );
}
