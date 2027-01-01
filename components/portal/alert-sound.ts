/**
 * Alert sound synthesis for staff screens.
 *
 * There are no audio files to load (and none to 404): each administrator-chosen
 * sound is a small Web Audio pattern, so "bell at the counter, urgent beeps in
 * the kitchen" works on any device with no asset pipeline.
 *
 * Browsers refuse to start audio before a user gesture, so a screen must be
 * "unlocked" by one tap/click/keypress (the watcher shows an Enable button
 * for exactly this). Unlocking only resumes the context — it never changes
 * which sound plays; that choice belongs to the administrator.
 */
import type { AlertPrefs, AlertSoundId } from "@/lib/alerts";

type Note = { freq: number; at: number; dur: number; type: OscillatorType };

const PATTERNS: Record<Exclude<AlertSoundId, "off">, Note[]> = {
  // One gentle two-note ding.
  "soft-chime": [
    { freq: 880, at: 0, dur: 0.35, type: "sine" },
    { freq: 1318.5, at: 0.14, dur: 0.55, type: "sine" },
  ],
  // Two bright bell strikes.
  bell: [
    { freq: 1568, at: 0, dur: 0.45, type: "triangle" },
    { freq: 2093, at: 0.02, dur: 0.3, type: "sine" },
    { freq: 1568, at: 0.3, dur: 0.6, type: "triangle" },
    { freq: 2093, at: 0.32, dur: 0.4, type: "sine" },
  ],
  // Three short beeps — the kitchen printer.
  urgent: [
    { freq: 740, at: 0, dur: 0.13, type: "square" },
    { freq: 740, at: 0.19, dur: 0.13, type: "square" },
    { freq: 740, at: 0.38, dur: 0.13, type: "square" },
  ],
  // Rising C–E–G–C chime.
  melodic: [
    { freq: 523.25, at: 0, dur: 0.3, type: "sine" },
    { freq: 659.25, at: 0.16, dur: 0.3, type: "sine" },
    { freq: 783.99, at: 0.32, dur: 0.34, type: "sine" },
    { freq: 1046.5, at: 0.48, dur: 0.55, type: "sine" },
  ],
};

let context: AudioContext | null = null;

function getContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!context) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;
    context = new Ctor();
  }
  return context;
}

/** Resume/create the audio context. Call from a user gesture. Returns success. */
export async function unlockAlertSound(): Promise<boolean> {
  const ctx = getContext();
  if (!ctx) return false;
  try {
    if (ctx.state === "suspended") await ctx.resume();
    return ctx.state === "running";
  } catch {
    return false;
  }
}

export function isAlertSoundUnlocked(): boolean {
  return context?.state === "running";
}

/** Play one administrator-configured sound. Safe to call when still locked: it
 *  simply schedules nothing audible until the context is running. */
export function playAlertSound(prefs: Pick<AlertPrefs, "sound" | "volume" | "repeat">): void {
  if (prefs.sound === "off" || prefs.volume <= 0) return;
  const ctx = getContext();
  if (!ctx || ctx.state !== "running") return;
  const pattern = PATTERNS[prefs.sound];
  const patternLength = Math.max(...pattern.map((n) => n.at + n.dur));
  const master = ctx.createGain();
  master.gain.value = Math.min(1, Math.max(0, prefs.volume / 100)) * 0.9;
  master.connect(ctx.destination);
  const start = ctx.currentTime + 0.02;
  const repeats = Math.min(3, Math.max(1, Math.round(prefs.repeat) || 1));
  for (let r = 0; r < repeats; r += 1) {
    const offset = start + r * (patternLength + 0.18);
    for (const note of pattern) {
      const osc = ctx.createOscillator();
      osc.type = note.type;
      osc.frequency.value = note.freq;
      const gain = ctx.createGain();
      const t0 = offset + note.at;
      // Fast attack, exponential decay — a struck tone, not a sustained buzz.
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(1, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.dur);
      osc.connect(gain).connect(master);
      osc.start(t0);
      osc.stop(t0 + note.dur + 0.05);
    }
  }
}
