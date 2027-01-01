/**
 * Where a music link points — client-safe, no database, no Node imports.
 *
 * The music system accepts any https URL, and the browser needs to know what to
 * do with it before it can play it. Three answers:
 *
 *   youtube  an 11-character video id — the player embeds it in the small video
 *            window and skips its ads
 *   direct   an audio file the <audio> element can play as-is
 *   embed    Spotify (and the other streaming sites) — the service's own embed
 *            player is loaded INSIDE our page, so pressing play in the console
 *            starts the music right here rather than opening another tab
 */
export type MusicLinkKind = "youtube" | "direct" | "embed";

const AUDIO_EXTENSIONS = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm)(\?|#|$)/i;

export function parseYouTubeId(input: string | null | undefined): string | null {
  if (!input) return null;
  const value = input.trim();
  if (!value) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(value)) return value;
  const match = value.match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/,
  );
  if (match) return match[1];
  const alt = value.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  return alt ? alt[1] : null;
}

/** Spotify: track / album / playlist / episode / show. Returns the embed path. */
export function spotifyEmbed(url: string): string | null {
  const match = url.match(
    /spotify\.com\/(?:intl-[a-z]{2}\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/,
  );
  if (!match) return null;
  return `https://open.spotify.com/embed/${match[1]}/${match[2]}?utm_source=generator`;
}

/** SoundCloud's own widget player, which takes the page URL as `url=`. */
export function soundcloudEmbed(url: string): string | null {
  if (!/soundcloud\.com\//i.test(url)) return null;
  return `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}&color=%23c8a24a&visual=false`;
}

/** Bandcamp's embedded player (album or track). */
export function bandcampEmbed(url: string): string | null {
  if (!/bandcamp\.com\//i.test(url)) return null;
  return `https://bandcamp.com/EmbeddedPlayer/?url=${encodeURIComponent(url)}`;
}

export function musicLinkKind(url: string): MusicLinkKind {
  if (parseYouTubeId(url)) return "youtube";
  if (spotifyEmbed(url) || soundcloudEmbed(url) || bandcampEmbed(url)) return "embed";
  if (AUDIO_EXTENSIONS.test(url)) return "direct";
  // Anything else that is a streaming page we cannot embed: treat as an embed
  // attempt on its own origin. The player falls back to a "start here" tap.
  return "embed";
}

/** The embeddable URL for a non-YouTube music page, or null. */
export function musicEmbedUrl(url: string): string | null {
  return spotifyEmbed(url) ?? soundcloudEmbed(url) ?? bandcampEmbed(url) ?? null;
}

/** A friendly name for the host, shown on the console ("Spotify"). */
export function musicHostLabel(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (host.includes("spotify")) return "Spotify";
    if (host.includes("soundcloud")) return "SoundCloud";
    if (host.includes("bandcamp")) return "Bandcamp";
    if (host.includes("youtube") || host.includes("youtu.be")) return "YouTube";
    return host;
  } catch {
    return "link";
  }
}

/** Never put a raw third-party URL into an iframe src. */
export function musicEmbedAllowed(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return /(^|\.)youtube(-nocookie)?\.com$|^youtu\.be$|(^|\.)spotify\.com$|(^|\.)soundcloud\.com$|(^|\.)bandcamp\.com$/.test(
      host,
    );
  } catch {
    return false;
  }
}
