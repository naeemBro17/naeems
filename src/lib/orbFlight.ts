// Fix 176: "Book Appointment" on /contact rolls itself up into a ball, the
// page fades, and on /book the ball flies up and becomes the Orb. The ball
// lives on <body>, so it survives the page change between the two halves.
import '../styles/fix176-flight.css';

const SIZE = 54;
/** The Orb drawn on /book is 58.5 px wide. */
const LAND_SCALE = 1.083;
/** If /book never comes (offline), the ball leaves by itself. */
const GIVE_UP_MS = 6000;

interface Flight {
  ball: HTMLElement;
  x: number;
  y: number;
  timer: number;
}

let flight: Flight | null = null;

function drop(): void {
  if (!flight) return;
  window.clearTimeout(flight.timer);
  flight.ball.remove();
  flight = null;
}

export function flightWaiting(): boolean {
  return flight !== null;
}

/** First half: the button becomes a ball while `page` fades away. */
export async function startFlight(button: HTMLElement, page: HTMLElement | null): Promise<void> {
  drop();
  const box = button.getBoundingClientRect();
  const middle = Math.max(0, box.width - SIZE);
  const half = middle / 2;
  const y = box.top + (box.height - SIZE) / 2;

  const ball = document.createElement('div');
  ball.className = 'orb-flight';
  ball.setAttribute('aria-hidden', 'true');
  ball.style.transform = `translate(${box.left}px, ${y}px)`;
  const part = (name: string): HTMLSpanElement => {
    const el = document.createElement('span');
    el.className = `orb-flight__${name}`;
    ball.append(el);
    return el;
  };
  const glow = part('glow');
  const left = part('cap');
  const bar = part('bar');
  const right = part('cap');
  part('shine');
  bar.style.width = `${middle}px`;
  document.body.append(ball);
  button.style.visibility = 'hidden';
  flight = { ball, x: box.left + half, y, timer: window.setTimeout(drop, GIVE_UP_MS) };

  page?.animate(
    [
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: 'translateY(22px)' },
    ],
    { duration: 480, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }
  );
  const roll: KeyframeAnimationOptions = { duration: 430, easing: 'cubic-bezier(.6,0,.2,1)', fill: 'forwards' };
  left.animate([{ transform: 'none' }, { transform: `translateX(${half}px)` }], roll);
  right.animate([{ transform: `translateX(${middle}px)` }, { transform: `translateX(${half}px)` }], roll);
  glow.animate(
    [
      { transform: `translateX(${half}px) scale(.6)`, opacity: 0 },
      { transform: `translateX(${half}px) scale(1)`, opacity: 1 },
    ],
    { ...roll, delay: 200 }
  );
  await bar.animate([{ transform: 'none' }, { transform: `translateX(${half}px) scaleX(0)` }], roll).finished;
}

/** Second half, on /book: the ball flies to the Orb's place. */
export async function landFlight(target: DOMRect): Promise<void> {
  if (!flight) return;
  const { ball, x, y } = flight;
  for (const el of Array.from(ball.children)) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.classList.contains('orb-flight__bar')) {
      el.remove();
      continue;
    }
    el.getAnimations().forEach((a) => a.cancel());
    el.style.transform = 'none';
    if (el.classList.contains('orb-flight__glow')) el.style.opacity = '1';
    if (el.classList.contains('orb-flight__shine')) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 420, fill: 'forwards' });
    }
  }
  const tx = target.left + target.width / 2 - SIZE / 2;
  const ty = target.top + target.width / 2 - SIZE / 2;
  try {
    await ball.animate(
      [
        { transform: `translate(${x}px, ${y}px)`, easing: 'cubic-bezier(.3,0,.5,1)' },
        { transform: `translate(${x - 6}px, ${y + 16}px) scale(1.08,.9)`, offset: 0.16, easing: 'cubic-bezier(.3,0,.2,1)' },
        { transform: `translate(${tx + 10}px, ${ty - 26}px) scale(1.02,1.14)`, offset: 0.78, easing: 'cubic-bezier(.3,0,.4,1)' },
        { transform: `translate(${tx}px, ${ty}px) scale(${LAND_SCALE})` },
      ],
      { duration: 860, fill: 'forwards' }
    ).finished;
  } catch {
    // Cancelled (the page closed): only the clean-up is left.
  }
}

/** The real Orb is on screen: the ball goes. */
export function endFlight(): void {
  drop();
}
