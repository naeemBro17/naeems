import { useEffect, useRef } from 'react';

interface Flake {
  x: number;
  y: number;
  r: number;
  v: number;
  w: number;
}

/**
 * Fix 85: behind a Winter campaign page, the frost picture (fixed to the
 * screen, so it does not scroll) and soft snow falling from the top in a
 * loop. The snow is one canvas: a few dozen dots, drawn only while the tab
 * is visible. With "reduce motion" the dots stay still.
 */
export function WinterBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return undefined;
    const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    let width = 0;
    let height = 0;
    const size = () => {
      width = canvas.width = Math.round(window.innerWidth * ratio);
      height = canvas.height = Math.round(window.innerHeight * ratio);
    };
    size();
    window.addEventListener('resize', size);

    const count = window.innerWidth < 600 ? 55 : 90;
    const flakes: Flake[] = Array.from({ length: count }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.6 + Math.random() * 2.2,
      v: 0.0006 + Math.random() * 0.0016,
      w: Math.random() * Math.PI * 2,
    }));

    let frame = 0;
    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      for (const f of flakes) {
        if (!still) {
          f.y += f.v;
          f.w += 0.01;
          if (f.y > 1.02) {
            f.y = -0.02;
            f.x = Math.random();
          }
        }
        ctx.beginPath();
        ctx.arc((f.x + Math.sin(f.w) * 0.01) * width, f.y * height, f.r * ratio, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${0.45 + f.r / 5})`;
        ctx.fill();
      }
      if (!still) frame = window.requestAnimationFrame(draw);
    };
    draw();

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', size);
    };
  }, []);

  return (
    <div className="f85-backdrop" aria-hidden="true">
      <canvas ref={canvasRef} className="f85-snow" />
    </div>
  );
}
