// Fix 176: the Orb's sounds on /book, made in code (no audio files). Five
// sounds, five jobs, never two at once:
//   tap   one small wooden knock, on every tap
//   send  a soft swoosh, the answer flies into the Orb
//   wait  three slow low pops, a little different after every question
//   say   two soft notes, something new arrived
//   blink a tiny glass ting, ONLY while the Orb has no work (hello and the
//         end), never during the questions
// Naeem chose every one of them by ear. A browser that refuses audio, or a
// page that is hidden, stays silent.
type AudioCtor = typeof AudioContext;

interface Kit {
  ctx: AudioContext;
  knock: AudioBuffer;
  ting: AudioBuffer;
  pop: AudioBuffer;
  noise: AudioBuffer;
}

let kit: Kit | null = null;

/** A short sound written sample by sample, then set to one loudness. */
function draw(ctx: AudioContext, seconds: number, peak: number, sample: (t: number) => number): AudioBuffer {
  const rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.round(rate * seconds), rate);
  const data = buffer.getChannelData(0);
  let top = 0;
  for (let i = 0; i < data.length; i += 1) {
    data[i] = sample(i / rate);
    top = Math.max(top, Math.abs(data[i]));
  }
  if (top > 0) for (let i = 0; i < data.length; i += 1) data[i] *= peak / top;
  return buffer;
}

const TURN = 2 * Math.PI;

/** A small struck body: one tone and a shorter bright one on top. */
const struck = (t: number, frequency: number, fade: number): number =>
  Math.min(1, t / 0.0008) *
  Math.exp(-t / fade) *
  (Math.sin(TURN * frequency * t) + 0.35 * Math.sin(TURN * frequency * 2.76 * t) * Math.exp(-t / fade));

const click = (t: number): number =>
  Math.min(1, t / 0.0004) * Math.exp(-t / 0.002) * (0.35 * (Math.random() * 2 - 1) + 0.3 * Math.sin(TURN * 2200 * t));

function build(ctx: AudioContext): Kit {
  return {
    ctx,
    knock: draw(ctx, 0.14, 0.48, (t) => struck(t, 820, 0.012) + 0.4 * click(t)),
    ting: draw(ctx, 0.3, 0.28, (t) => struck(t, 2093, 0.035)),
    pop: draw(
      ctx,
      0.12,
      0.9,
      (t) => Math.min(1, t / 0.002) * (Math.exp(-t / 0.009) * Math.sin(TURN * 285 * t) + 0.8 * Math.exp(-t / 0.006) * Math.sin(TURN * 575 * t))
    ),
    noise: draw(ctx, 1, 1, () => Math.random() * 2 - 1),
  };
}

/** Call from a tap: phones allow sound only after one. */
export function wakeOrbSound(): void {
  try {
    if (!kit) {
      const Ctor: AudioCtor | undefined =
        window.AudioContext ?? (window as Window & { webkitAudioContext?: AudioCtor }).webkitAudioContext;
      if (!Ctor) return;
      kit = build(new Ctor());
    }
    if (kit.ctx.state !== 'running') void kit.ctx.resume().catch(() => undefined);
  } catch {
    kit = null;
  }
}

function withKit(use: (k: Kit) => void): void {
  if (!kit || document.hidden) return;
  try {
    use(kit);
  } catch {
    // Silent if the browser refuses.
  }
}

function play(k: Kit, buffer: AudioBuffer, volume: number, speed = 1, after = 0, lowpass = 0): void {
  const source = k.ctx.createBufferSource();
  const gain = k.ctx.createGain();
  source.buffer = buffer;
  source.playbackRate.value = speed;
  gain.gain.value = volume;
  source.connect(gain);
  if (lowpass > 0) {
    const filter = k.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = lowpass;
    gain.connect(filter).connect(k.ctx.destination);
  } else {
    gain.connect(k.ctx.destination);
  }
  source.start(k.ctx.currentTime + 0.004 + after);
}

/** Each wait has its own three notes. */
const WAIT_NOTES: readonly (readonly number[])[] = [
  [1, 1.12, 1.26],
  [1.12, 1, 1.12],
  [0.94, 1.12, 1.33],
  [1.19, 1.06, 0.94],
  [1, 1.26, 1.12],
  [1.06, 1.06, 1.33],
  [1.12, 1.26, 1.5],
];

export const orbSound = {
  tap(): void {
    withKit((k) => play(k, k.knock, 0.8));
  },
  blink(): void {
    withKit((k) => play(k, k.ting, 0.75));
  },
  wait(turn: number): void {
    withKit((k) => {
      const notes = WAIT_NOTES[Math.abs(turn) % WAIT_NOTES.length];
      notes.forEach((note, i) => play(k, k.pop, 0.2, note * 0.8, 0.3 + i * 0.38, 1600));
    });
  },
  send(): void {
    withKit((k) => {
      const t = k.ctx.currentTime + 0.01;
      const source = k.ctx.createBufferSource();
      const filter = k.ctx.createBiquadFilter();
      const gain = k.ctx.createGain();
      source.buffer = k.noise;
      filter.type = 'bandpass';
      filter.Q.value = 1.1;
      filter.frequency.setValueAtTime(480, t);
      filter.frequency.exponentialRampToValueAtTime(2300, t + 0.34);
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.3, t + 0.17);
      gain.gain.linearRampToValueAtTime(0, t + 0.4);
      source.connect(filter).connect(gain).connect(k.ctx.destination);
      source.start(t);
      source.stop(t + 0.42);
    });
  },
  say(): void {
    withKit((k) => {
      const notes: readonly (readonly [number, number])[] = [
        [440, 0.13],
        [659.25, 0.19],
      ];
      notes.forEach(([frequency, volume], i) => {
        const t = k.ctx.currentTime + 0.01 + i * 0.12;
        const osc = k.ctx.createOscillator();
        const gain = k.ctx.createGain();
        osc.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(volume, t + 0.028);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.76);
        osc.connect(gain).connect(k.ctx.destination);
        osc.start(t);
        osc.stop(t + 0.78);
      });
    });
  },
};
