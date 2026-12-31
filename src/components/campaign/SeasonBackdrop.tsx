import { useEffect, useRef } from 'react';

type Season = 'ramadan' | 'summer';

interface Drifter {
  x: number;
  y: number;
  size: number;
  speed: number;
  phase: number;
  turn: number;
}

interface Speck {
  x: number;
  y: number;
  r: number;
  speed: number;
  phase: number;
}

const SPRITE = 96;
/** Where the lanterns and flowers drift, 0 to 1 across: never behind the words on the left. */
const LANES = { page: [0.02, 0.98, 0.72, 0.9, 0.01, 0.8, 0.99, 0.66, 0.94], card: [0.97, 0.7, 0.87, 0.01] };

function newSprite(): [HTMLCanvasElement, CanvasRenderingContext2D | null] {
  const c = document.createElement('canvas');
  c.width = SPRITE;
  c.height = SPRITE;
  return [c, c.getContext('2d')];
}

/** A paper lantern, lit from inside. */
function lanternSprite(): HTMLCanvasElement {
  const [c, g] = newSprite();
  if (!g) return c;
  const halo = g.createRadialGradient(48, 52, 6, 48, 52, 46);
  halo.addColorStop(0, 'rgba(255, 190, 90, 0.65)');
  halo.addColorStop(1, 'rgba(255, 190, 90, 0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, SPRITE, SPRITE);
  const paper = g.createLinearGradient(0, 26, 0, 76);
  paper.addColorStop(0, '#F08A3C');
  paper.addColorStop(0.55, '#FFC05E');
  paper.addColorStop(1, '#FFF0B8');
  g.fillStyle = paper;
  g.beginPath();
  g.moveTo(33, 40);
  g.bezierCurveTo(33, 24, 63, 24, 63, 40);
  g.lineTo(58, 74);
  g.lineTo(38, 74);
  g.closePath();
  g.fill();
  g.strokeStyle = 'rgba(150, 70, 20, 0.35)';
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(43, 29);
  g.lineTo(44.5, 74);
  g.moveTo(53, 29);
  g.lineTo(51.5, 74);
  g.stroke();
  g.fillStyle = '#9A4A1C';
  g.fillRect(37, 73, 22, 3);
  return c;
}

/** A white and yellow frangipani flower, seen from above on the water. */
function flowerSprite(): HTMLCanvasElement {
  const [c, g] = newSprite();
  if (!g) return c;
  g.translate(48, 48);
  const petal = () => {
    g.beginPath();
    g.moveTo(0, 0);
    g.bezierCurveTo(-19, -10, -16, -38, 3, -40);
    g.bezierCurveTo(20, -36, 15, -12, 0, 0);
    g.closePath();
  };
  g.save();
  g.translate(-3, 5);
  g.fillStyle = 'rgba(2, 58, 76, 0.2)';
  for (let i = 0; i < 5; i += 1) {
    g.rotate((Math.PI * 2) / 5);
    petal();
    g.fill();
  }
  g.restore();
  const fill = g.createRadialGradient(0, 0, 2, 0, 0, 40);
  fill.addColorStop(0, '#FFB81F');
  fill.addColorStop(0.35, '#FFE58A');
  fill.addColorStop(0.62, '#FFFFFF');
  fill.addColorStop(1, '#FFF6F2');
  for (let i = 0; i < 5; i += 1) {
    g.rotate((Math.PI * 2) / 5);
    petal();
    g.fillStyle = fill;
    g.fill();
    g.strokeStyle = 'rgba(190, 150, 120, 0.28)';
    g.lineWidth = 1;
    g.stroke();
  }
  return c;
}

/**
 * Fix 172: what the snow is to Winter: lit paper lanterns rising and gold
 * dust falling in Ramadan, flowers floating and glints of sun on the water
 * in Summer. One canvas that fills its place, always behind names, prices
 * and buttons; nothing on it can be tapped. It is drawn only while the tab is
 * visible. With "reduce motion" it stays still.
 */
export function SeasonDrift({ season, kind }: { season: Season; kind: 'page' | 'card' }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return undefined;
    const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    let width = 0;
    let height = 0;
    const resize = () => {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const ramadan = season === 'ramadan';
    const sprite = ramadan ? lanternSprite() : flowerSprite();
    const lanes = LANES[kind];
    const drifters: Drifter[] = lanes.map((x, i) => ({
      x,
      y: (i + Math.random() * 0.7) / lanes.length,
      size: (ramadan ? 44 : 32) * (kind === 'page' ? 1 : 0.72) + Math.random() * 16,
      speed: (0.014 + Math.random() * 0.014) * (kind === 'page' ? 1 : 1.8),
      phase: Math.random() * Math.PI * 2,
      turn: (Math.random() - 0.5) * 0.4,
    }));
    const specks: Speck[] = Array.from({ length: kind === 'card' ? 22 : width < 600 ? 55 : 90 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.7 + Math.random() * 1.7,
      speed: 0.012 + Math.random() * 0.03,
      phase: Math.random() * Math.PI * 2,
    }));

    let frame = 0;
    let last = performance.now();
    const draw = (now: number) => {
      const dt = still ? 0 : Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = still ? 0 : now / 1000;
      ctx.clearRect(0, 0, width, height);
      for (const s of specks) {
        s.y += s.speed * dt;
        if (s.y > 1.02) {
          s.y = -0.02;
          s.x = Math.random();
        }
        const glow = 0.3 + 0.7 * Math.abs(Math.sin(t * 0.9 + s.phase));
        ctx.globalAlpha = glow;
        ctx.fillStyle = ramadan ? '#FFD37A' : '#FFFFFF';
        ctx.beginPath();
        ctx.arc((s.x + Math.sin(t * 0.4 + s.phase) * 0.012) * width, s.y * height, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      for (const d of drifters) {
        d.y += (ramadan ? -1 : 1) * d.speed * dt;
        if (d.y < -0.1) d.y = 1.1;
        if (d.y > 1.1) d.y = -0.1;
        ctx.save();
        ctx.translate(d.x * width + Math.sin(t * 0.5 + d.phase) * 6, d.y * height);
        ctx.rotate(ramadan ? Math.sin(t * 0.7 + d.phase) * 0.08 : d.phase + t * d.turn);
        ctx.drawImage(sprite, -d.size / 2, -d.size / 2, d.size, d.size);
        ctx.restore();
      }
      if (!still) frame = window.requestAnimationFrame(draw);
    };
    draw(last);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
    };
  }, [season, kind]);

  return <canvas ref={canvasRef} className={`ssn-drift ssn-drift--${kind}`} aria-hidden="true" data-testid="season-drift" />;
}

/** The scene that fills the screen behind a season campaign page (fixed, so
 *  it does not scroll), with things drifting over it. */
export function SeasonBackdrop({ season }: { season: Season }) {
  return (
    <>
      <div className="ssn-backdrop" aria-hidden="true" />
      <SeasonDrift season={season} kind="page" />
    </>
  );
}
