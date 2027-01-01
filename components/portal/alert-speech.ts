"use client";

/**
 * Reading a staff alert out loud.
 *
 * Uses the browser's own speech synthesis, so there is nothing to download, no
 * key, and no per-word cost — and it keeps working when the tablet is locked
 * to the kitchen screen. Two things make it reliable in practice:
 *
 *   1. Long sentences are spoken as one utterance per sentence. Chrome drops a
 *      single utterance that runs past ~15 seconds; a queue of short ones keeps
 *      going, which matters when an order has eight items on it.
 *   2. A voice is chosen once, preferring Australian English, and reused, so
 *      the same screen always sounds like the same person.
 *
 * Safari and Chrome refuse to speak at all until the page has had a real user
 * gesture, which is what unlockAlertSpeech() on the "enable sound" tap is for.
 */

function synthesis(): SpeechSynthesis | null {
  if (typeof window === "undefined") return null;
  return "speechSynthesis" in window ? window.speechSynthesis : null;
}

export function alertSpeechSupported(): boolean {
  return Boolean(synthesis());
}

let cachedVoice: SpeechSynthesisVoice | null = null;

/** An English voice, Australian first — this is a Western Sydney kitchen. */
function pickVoice(): SpeechSynthesisVoice | null {
  const voices = synthesis()?.getVoices() ?? [];
  if (voices.length === 0) return null;
  const byLang = (lang: string) => voices.find((v) => v.lang?.toLowerCase() === lang);
  return (
    cachedVoice ??
    byLang("en-au") ??
    byLang("en-gb") ??
    voices.find((v) => /^en/i.test(v.lang ?? "")) ??
    voices[0] ??
    null
  );
}

/** Voices arrive asynchronously in Chrome; warm the cache when they do. */
export function primeAlertSpeech(): void {
  const s = synthesis();
  if (!s) return;
  cachedVoice = pickVoice();
  s.addEventListener?.("voiceschanged", () => {
    cachedVoice = pickVoice();
  });
}

/** Call from a user gesture so the browser allows later speech. */
export function unlockAlertSpeech(): void {
  const s = synthesis();
  if (!s) return;
  primeAlertSpeech();
  // A silent, instant utterance is enough to unlock — no audible sound.
  try {
    const warm = new SpeechSynthesisUtterance(" ");
    warm.volume = 0;
    s.speak(warm);
    s.cancel();
  } catch {
    /* speech is a bonus, never a blocker */
  }
}

/** Stop whatever is being said (used when an alert is acknowledged). */
export function stopAlertSpeech(): void {
  try {
    synthesis()?.cancel();
  } catch {
    /* ignore */
  }
}

/** Split a paragraph into sentence-sized utterances. */
export function splitForSpeech(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Say it. Any announcement already in progress is cut off so two orders never
 * talk over each other. `volume` is the same 0–100 scale the sound uses.
 */
export function speakAlert(
  text: string,
  options: { volume?: number; rate?: number } = {},
): void {
  const s = synthesis();
  if (!s || !text.trim()) return;
  const voice = pickVoice();
  const volume = Math.min(100, Math.max(0, options.volume ?? 80)) / 100;
  const rate = options.rate ?? 0.95;
  try {
    s.cancel();
    for (const sentence of splitForSpeech(text)) {
      const utterance = new SpeechSynthesisUtterance(sentence);
      if (voice) utterance.voice = voice;
      utterance.lang = voice?.lang ?? "en-AU";
      utterance.volume = volume;
      utterance.rate = rate;
      utterance.pitch = 1;
      s.speak(utterance);
    }
  } catch {
    /* speech is a bonus, never a blocker */
  }
}
