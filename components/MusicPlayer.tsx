"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { musicEmbedAllowed, musicEmbedUrl, musicLinkKind, parseYouTubeId } from "@/lib/music-links";

type Snapshot = {
  enabled: boolean;
  status: "playing" | "paused" | "stopped";
  volume: number;
  collection: { id: number; name: string; kind: "music" | "religious" } | null;
  track: {
    id: number;
    title: string;
    artist: string | null;
    url: string;
    provider: "audio" | "youtube";
    youtubeId: string | null;
    kind: "music" | "religious";
  } | null;
  isReligious: boolean;
  ambienceAllowed: boolean;
  encouragement: { active: boolean; message: string } | null;
  requestsOpen: boolean;
  theme?: string;
};

const PREF_KEY = "kb_lahore_sound";

/**
 * The room's music, on the customer's own device.
 *
 * It always starts silent: browsers block autoplay, and a restaurant site that
 * makes noise uninvited is a bad guest. One tap turns on the same low-volume
 * Lahore ambience that is playing in the restaurant, and the preference is
 * remembered for the next visit. The mute button is always one tap away.
 *
 * A religious collection (naat, hamd, tilawat) keeps this player silent by
 * design — the guest sees what is playing, but no music is layered over it.
 */
export function MusicPlayer() {
  const pathname = usePathname() ?? "/";
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [wanted, setWanted] = useState(false);
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState(20);
  const [blocked, setBlocked] = useState(false);
  const [open, setOpen] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const youtubePlayer = useRef<{
    getPlayerState?: () => number;
    seekTo?: (seconds: number, allowSeekAhead: boolean) => void;
    playVideo?: () => void;
    pauseVideo?: () => void;
    setVolume?: (volume: number) => void;
    getCurrentTime?: () => number;
    destroy?: () => void;
  } | null>(null);
  const adSkippedFor = useRef("");
  const [adState, setAdState] = useState<"none" | "playing" | "skipped">("none");

  const hidden =
    pathname.startsWith("/admin") ||
    pathname.startsWith("/counter") ||
    pathname.startsWith("/kitchen") ||
    pathname.startsWith("/delivery") ||
    pathname.startsWith("/staff") ||
    pathname.startsWith("/checkout");

  // Remember the guest's choice on this device.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(PREF_KEY);
      if (saved === "on") {
        setMuted(false);
        setWanted(true);
      }
    } catch {
      /* private mode — silent by default */
    }
  }, []);

  // The Lahore theme is a preference, not a different site: the CSS variables
  // shift to deep green / marigold and the motifs appear, while every layout and
  // contrast rule stays the same.
  useEffect(() => {
    if (!snapshot?.theme) return;
    document.documentElement.dataset.theme = snapshot.theme;
  }, [snapshot?.theme]);

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const response = await fetch("/api/music/now", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as Snapshot;
        if (!alive) return;
        setSnapshot(data);
        if (!muted) setVolume(data.volume);
      } catch {
        /* offline — the site works without sound */
      }
    }
    load();
    const timer = window.setInterval(load, 20000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [muted]);

  const shouldSound =
    !hidden &&
    Boolean(snapshot?.enabled) &&
    snapshot?.status === "playing" &&
    snapshot?.ambienceAllowed !== false &&
    !muted &&
    wanted;

  const track = snapshot?.track ?? null;
  const linkKind = track ? musicLinkKind(track.url) : null;
  const youtubeId = track ? (track.youtubeId ?? parseYouTubeId(track.url)) : null;
  const embedUrl = track && linkKind === "embed" ? musicEmbedUrl(track.url) : null;

  // Audio element playback (mp3 / wav / ogg).
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (snapshot?.track?.provider !== "audio") return;
    audio.volume = Math.max(0, Math.min(1, volume / 100));
    if (shouldSound && snapshot.track) {
      audio.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
    } else {
      audio.pause();
    }
  }, [shouldSound, snapshot?.track?.url, snapshot?.track?.provider, volume]);

  // YouTube: a small video window, driven through the IFrame API so the ad can
  // be seen and skipped. A hidden 1×1 frame cannot read the player state, and
  // without the player state an ad is indistinguishable from the song.
  useEffect(() => {
    if (linkKind !== "youtube" || !youtubeId) return;
    let cancelled = false;
    const win = window as unknown as {
      YT?: {
        Player: new (el: HTMLElement, options: Record<string, unknown>) => typeof youtubePlayer.current;
      };
      onYouTubeIframeAPIReady?: () => void;
    };
    const boot = () => {
      if (cancelled || !win.YT || !frameRef.current) return;
      youtubePlayer.current?.destroy?.();
      youtubePlayer.current = new win.YT.Player(frameRef.current, {
        videoId: youtubeId,
        playerVars: {
          autoplay: 1,
          controls: 0,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          iv_load_policy: 3,
          disablekb: 1,
          loop: 1,
          playlist: youtubeId,
        },
        events: {
          onReady: (event: { target: typeof youtubePlayer.current }) => {
            event.target?.setVolume?.(volume);
            if (shouldSound) event.target?.playVideo?.();
            else event.target?.pauseVideo?.();
          },
        },
      });
    };
    if (win.YT?.Player) boot();
    else if (document.querySelector("script[data-yt-api]")) win.onYouTubeIframeAPIReady = boot;
    else {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.dataset.ytApi = "1";
      win.onYouTubeIframeAPIReady = boot;
      document.head.appendChild(script);
    }
    return () => {
      cancelled = true;
      youtubePlayer.current?.destroy?.();
      youtubePlayer.current = null;
    };
    // Rebuilt only when the video itself changes.
  }, [linkKind, youtubeId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const player = youtubePlayer.current;
    if (!player || linkKind !== "youtube") return;
    player.setVolume?.(volume);
    if (shouldSound) player.playVideo?.();
    else player.pauseVideo?.();
  }, [shouldSound, volume, linkKind]);

  /**
   * Skip the ad the moment it is detected.
   *
   * YouTube reports an ad as ordinary playback inside the same player and does
   * not say so through the IFrame API. What it cannot hide is the clock: during
   * an ad the player state is PLAYING while the current time stops advancing or
   * snaps back to zero. So while we believe the song is playing we sample the
   * clock every 1.2 s; two identical readings is an ad, and we seek past it and
   * restart — which drops a pre-roll. The moment the clock moves again, the ad is
   * over and the song is playing.
   */
  useEffect(() => {
    if (linkKind !== "youtube" || !shouldSound) {
      setAdState("none");
      return;
    }
    let last = -1;
    let stalled = 0;
    const timer = window.setInterval(() => {
      const player = youtubePlayer.current;
      if (!player?.getCurrentTime) return;
      const state = player.getPlayerState?.();
      if (state !== 1 && state !== 3) return;
      const current = player.getCurrentTime();
      if (last >= 0 && Math.abs(current - last) < 0.15) stalled += 1;
      else {
        stalled = 0;
        if (adState !== "none") setAdState("none");
      }
      last = current;
      if (stalled >= 2) {
        setAdState("playing");
        const key = track?.url ?? "";
        if (adSkippedFor.current !== key) {
          adSkippedFor.current = key;
          player.seekTo?.(current + 1, true);
          player.playVideo?.();
          setAdState("skipped");
          window.setTimeout(() => setAdState("none"), 4000);
        }
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [linkKind, shouldSound, track?.url]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    adSkippedFor.current = "";
    setAdState("none");
  }, [track?.url]);

  if (hidden || !snapshot?.enabled || !snapshot.track) return null;

  const religious = snapshot.isReligious;
  const label = religious
    ? `Recitation · ${snapshot.track.title}`
    : snapshot.track.title + (snapshot.track.artist ? ` · ${snapshot.track.artist}` : "");

  return (
    <div className={`music-dock ${open ? "is-open" : ""}`} aria-live="polite">
      {snapshot.track.provider === "audio" && snapshot.track.url ? (
        <audio ref={audioRef} src={snapshot.track.url} loop preload="none" />
      ) : null}
      {linkKind === "youtube" && youtubeId ? (
        <div className="music-video" aria-label="Music video">
          <iframe
            ref={frameRef}
            title={snapshot.track.title}
            src={`https://www.youtube.com/embed/${youtubeId}?enablejsapi=1&autoplay=0&controls=0&modestbranding=1&playsinline=1&rel=0&iv_load_policy=3`}
            allow="autoplay; encrypted-media; picture-in-picture"
            style={{ width: "100%", height: "100%", border: 0, display: "block" }}
          />
          {adState !== "none" ? (
            <span className="music-video-ad">Ad skipped</span>
          ) : null}
        </div>
      ) : null}
      {linkKind === "embed" && track && embedUrl && musicEmbedAllowed(track.url) ? (
        <iframe
          key={embedUrl}
          title={track.title}
          className="music-embed"
          src={embedUrl}
          allow="autoplay; encrypted-media; fullscreen"
        />
      ) : null}

      <div className="music-dock-bar">
        <span className={`music-dot ${shouldSound ? "is-live" : ""} ${religious ? "is-religious" : ""}`} aria-hidden="true" />
        <div className="music-meta">
          <span className="music-eyebrow">
            {religious ? "Lahore · recitation" : "Lahore in the room"}
          </span>
          <span className="music-title">{label}</span>
        </div>
        <button
          type="button"
          className="music-icon"
          aria-label={muted || !shouldSound ? "Turn on Lahore ambience" : "Mute the music"}
          title={muted || !shouldSound ? "Turn sound on" : "Mute"}
          onClick={() => {
            const next = muted || !shouldSound;
            setMuted(!next);
            setWanted(next);
            try {
              window.localStorage.setItem(PREF_KEY, next ? "on" : "off");
            } catch {
              /* ignore */
            }
          }}
        >
          <Icon name={muted || !shouldSound ? "play" : "minus"} size={14} />
        </button>
        <button
          type="button"
          className="music-icon"
          aria-label={open ? "Close music details" : "Music details"}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <Icon name={open ? "close" : "gear"} size={14} />
        </button>
      </div>

      {snapshot.encouragement?.active ? (
        <p className="music-encourage">{snapshot.encouragement.message}</p>
      ) : null}

      {open ? (
        <div className="music-dock-panel">
          {religious ? (
            <p className="tiny" style={{ color: "var(--accent)" }}>
              A religious collection is playing. Music stays silent out of respect — the recitation is
              the sound of the room.
            </p>
          ) : (
            <>
              <label className="music-volume">
                <span className="tiny muted">Volume {volume}%</span>
                <input
                  type="range"
                  min={0}
                  max={60}
                  value={volume}
                  onChange={(event) => setVolume(Number(event.target.value))}
                  aria-label="Ambience volume"
                />
              </label>
              <p className="tiny muted" style={{ marginTop: 8 }}>
                Kept low on purpose. Off is always one tap away, on every device, online or at the
                table.
              </p>
            </>
          )}
          {snapshot.encouragement ? (
            <p className="tiny" style={{ color: "var(--green)", marginTop: 8 }}>
              {snapshot.encouragement.message}
            </p>
          ) : null}
          {blocked ? (
            <p className="tiny" style={{ color: "var(--red)", marginTop: 8 }}>
              Your browser blocked the sound. Tap the play button once more.
            </p>
          ) : null}
          <div className="row" style={{ gap: 10, marginTop: 10, flexWrap: "wrap" }}>
            {snapshot.requestsOpen ? (
              <Link href="/music" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
                Request a song
              </Link>
            ) : null}
            <Link href="/music" className="tiny muted" onClick={() => setOpen(false)}>
              What is playing
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
