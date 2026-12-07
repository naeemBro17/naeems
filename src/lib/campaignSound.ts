import { useSyncExternalStore } from 'react';

/**
 * Batch 78: the campaign's small sounds, made in the browser with the Web
 * Audio API (no audio files, nothing downloaded). All soft and short. The
 * speaker button on the free delivery bar turns them (and the vibration)
 * off or on; the choice is remembered on this device. Browsers let sound
 * start only after the shopper has tapped the page: before that nothing
 * plays and nothing is created.
 */

const KEY = 'naeems.campaignSound';

let soundOn = readSoundOn();
const listeners = new Set<() => void>();

function readSoundOn(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setCampaignSoundOn(next: boolean): void {
  soundOn = next;
  try {
    window.localStorage.setItem(KEY, next ? 'on' : 'off');
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): boolean {
  return soundOn;
}

export function useCampaignSoundOn(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

type AudioCtor = typeof AudioContext;
let ctx: AudioContext | null = null;

/** True once the shopper has tapped or typed on the page (the browser's
 *  rule for sound). Browsers without the flag are trusted to refuse. */
function hasTapped(): boolean {
  const nav = navigator as Navigator & { userActivation?: { hasBeenActive: boolean } };
  return nav.userActivation ? nav.userActivation.hasBeenActive : true;
}

/** A sound asked for while the audio is still waking up plays only if it
 *  wakes this soon (never late, out of the blue). */
const WAKE_MS = 300;

function audio(): AudioContext | null {
  if (!soundOn || !hasTapped()) return null;
  if (!ctx) {
    const Ctor: AudioCtor | undefined = window.AudioContext ?? (window as Window & { webkitAudioContext?: AudioCtor }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      ctx = new Ctor();
    } catch {
      return null;
    }
  }
  return ctx;
}

/** Plays now, or as soon as the audio wakes (iPhone starts it asleep). */
function withAudio(play: (a: AudioContext) => void): boolean {
  const a = audio();
  if (!a) return false;
  if (a.state === 'running') {
    play(a);
    return true;
  }
  const asked = Date.now();
  void a
    .resume()
    .then(() => {
      if (a.state === 'running' && Date.now() - asked < WAKE_MS) play(a);
    })
    .catch(() => undefined);
  return true;
}

/** One soft sine (or triangle) note with a quick rise and a gentle fall. */
function note(a: AudioContext, freq: number, at: number, length: number, volume: number, type: OscillatorType = 'sine'): void {
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(a.destination);
  osc.start(at);
  osc.stop(at + length + 0.02);
}

/** Returns false when no sound could play (off, or no tap yet). */
export function playChime(): boolean {
  return withAudio((a) => {
    const t = a.currentTime + 0.01;
    note(a, 880, t, 0.35, 0.07);
    note(a, 1318.5, t + 0.13, 0.45, 0.06);
  });
}

export function playPop(): boolean {
  return withAudio((a) => {
    const t = a.currentTime + 0.005;
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, t);
    osc.frequency.exponentialRampToValueAtTime(900, t + 0.07);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.09, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    osc.connect(gain).connect(a.destination);
    osc.start(t);
    osc.stop(t + 0.14);
  });
}

/** A short happy four-note rise, and a short buzz where phones allow it. */
export function playUnlock(): boolean {
  return withAudio((a) => {
    const t = a.currentTime + 0.01;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => note(a, f, t + i * 0.09, 0.28, 0.065, 'triangle'));
    try {
      navigator.vibrate?.([30, 40, 60]);
    } catch {
      // No vibration on this device.
    }
  });
}

/** A soft "whoosh": a breath of noise sweeping up through a filter. */
export function playWhoosh(): boolean {
  return withAudio((a) => {
    const t = a.currentTime + 0.005;
    const length = 0.36;
    const buffer = a.createBuffer(1, Math.ceil(a.sampleRate * length), a.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    const src = a.createBufferSource();
    src.buffer = buffer;
    const filter = a.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(380, t);
    filter.frequency.exponentialRampToValueAtTime(2200, t + length);
    const gain = a.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.16, t + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    src.connect(filter).connect(gain).connect(a.destination);
    src.start(t);
    src.stop(t + length + 0.02);
  });
}
