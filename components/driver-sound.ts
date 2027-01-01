"use client";

/**
 * Driver portal notification sound.
 *
 * Synthesized with Web Audio — there is no audio file to ship or 404, and the
 * same tone works on every phone and tablet. Browsers still refuse to start
 * audio before a user gesture, so the portal unlocks the context on the first
 * tap/click (unlockDriverSound); until then playDriverNotificationSound is
 * silent, exactly like every other sound on the site.
 */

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

/** Resume/create the audio context. Call from a user gesture. */
export async function unlockDriverSound(): Promise<boolean> {
  const ctx = getContext();
  if (!ctx) return false;
  try {
    if (ctx.state === "suspended") await ctx.resume();
    return ctx.state === "running";
  } catch {
    return false;
  }
}

export function isDriverSoundUnlocked(): boolean {
  return context?.state === "running";
}

/**
 * One rising three-note chime — "a delivery just landed". Safe to call at any
 * time: it schedules nothing audible until the context is running.
 */
export function playDriverNotificationSound(): void {
  const ctx = getContext();
  if (!ctx || ctx.state !== "running") return;
  const notes = [
    { freq: 880, at: 0, dur: 0.22, type: "sine" as OscillatorType },
    { freq: 1174.66, at: 0.16, dur: 0.22, type: "sine" as OscillatorType },
    { freq: 1567.98, at: 0.32, dur: 0.34, type: "triangle" as OscillatorType },
  ];
  const master = ctx.createGain();
  master.gain.value = 0.85;
  master.connect(ctx.destination);
  const start = ctx.currentTime + 0.02;
  for (const note of notes) {
    const osc = ctx.createOscillator();
    osc.type = note.type;
    osc.frequency.value = note.freq;
    const gain = ctx.createGain();
    const t0 = start + note.at;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(1, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.dur);
    osc.connect(gain).connect(master);
    osc.start(t0);
    osc.stop(t0 + note.dur + 0.05);
  }
}
