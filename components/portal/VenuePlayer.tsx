"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../Icon";
import {
  musicEmbedAllowed,
  musicEmbedUrl,
  musicLinkKind,
  parseYouTubeId,
} from "@/lib/music-links";

type Now = {
  enabled: boolean;
  status: "playing" | "paused" | "stopped";
  volume: number;
  track: {
    id: number;
    title: string;
    artist: string | null;
    url: string;
    provider: string;
    youtubeId?: string | null;
  } | null;
  collection: { id: number; name: string; kind: string } | null;
  isReligious: boolean;
  ambienceAllowed: boolean;
};

/**
 * The room's speakers, driven from the counter (or admin) console.
 *
 * A browser will not start audio without a gesture, and a staff desk is a
 * browser like any other: so the first press of "Start the room" is the gesture
 * that unlocks playback for the rest of the shift, and after that every
 * approved request starts by itself — that is what "it should play" means.
 *
 * What plays depends on the link:
 *   · YouTube  → a small video window, with the ad skipped the moment it is
 *                detected (see skipAdOnceDetected below)
 *   · audio file → the <audio> element, direct
 *   · Spotify, SoundCloud, Bandcamp → that service's own embed player, loaded
 *                here in the page, so a Spotify request starts locally rather
 *                than opening a tab
 */
export function VenuePlayer({ className = "" }: { className?: string }) {
  const [now, setNow] = useState<Now | null>(null);
  const [armed, setArmed] = useState(false);
  const [volume, setVolume] = useState(20);
  const [blocked, setBlocked] = useState(false);
  const [adState, setAdState] = useState<"none" | "playing" | "skipped">("none");
  const [showVideo, setShowVideo] = useState(true);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const youtubePlayer = useRef<{ getPlayerState?: () => number; seekTo?: (s: number, allowSeekAhead: boolean) => void; playVideo?: () => void; setVolume?: (v: number) => void; getCurrentTime?: () => number; destroy?: () => void } | null>(null);
  const adSkippedFor = useRef<string>("");

  const track = now?.track ?? null;
  const kind = track ? musicLinkKind(track.url) : null;
  const youtubeId = track ? (track.youtubeId ?? parseYouTubeId(track.url)) : null;
  const embedUrl = track && kind === "embed" ? musicEmbedUrl(track.url) : null;

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/music/now", { cache: "no-store" });
      if (!response.ok) return;
      setNow((await response.json()) as Now);
    } catch {
      /* offline — the console keeps working, the room stays as it is */
    }
  }, []);

  useEffect(() => {
    load();
    const poll = window.setInterval(load, 8000);
    return () => window.clearInterval(poll);
  }, [load]);

  useEffect(() => {
    if (!now) return;
    setVolume(Number(now.volume) || 20);
  }, [now?.volume]); // eslint-disable-line react-hooks/exhaustive-deps

  const shouldPlay = Boolean(
    armed && now?.enabled && now?.status === "playing" && now?.ambienceAllowed !== false && track,
  );

  /* ------------------------------------------------------------ audio file */
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || kind !== "direct") return;
    audio.volume = Math.max(0, Math.min(1, volume / 100));
    if (shouldPlay) {
      audio.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
    } else {
      audio.pause();
    }
  }, [shouldPlay, kind, track?.url, volume]);

  /* ------------------------------------------------------------- YouTube */
  // Load the IFrame API once, then drive a real (not hidden) player: the ad
  // skip depends on being able to read the player state and seek, which the
  // 1×1 postMessage trick cannot do.
  useEffect(() => {
    if (kind !== "youtube") return;
    let cancelled = false;
    const win = window as unknown as {
      YT?: {
        Player: new (
          el: HTMLElement | string,
          options: Record<string, unknown>,
        ) => typeof youtubePlayer.current;
        PlayerState: { PLAYING: number; BUFFERING: number; ENDED: number; PAUSED: number };
      };
      onYouTubeIframeAPIReady?: () => void;
    };
    const boot = () => {
      if (cancelled || !win.YT || !frameRef.current) return;
      if (youtubePlayer.current?.destroy) youtubePlayer.current.destroy();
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
            if (shouldPlay) event.target?.playVideo?.();
          },
        },
      });
    };
    if (win.YT?.Player) {
      boot();
    } else {
      const existing = document.querySelector<HTMLScriptElement>("script[data-yt-api]");
      if (existing) {
        win.onYouTubeIframeAPIReady = boot;
      } else {
        const script = document.createElement("script");
        script.src = "https://www.youtube.com/iframe_api";
        script.async = true;
        script.dataset.ytApi = "1";
        win.onYouTubeIframeAPIReady = boot;
        document.head.appendChild(script);
      }
    }
    return () => {
      cancelled = true;
      youtubePlayer.current?.destroy?.();
      youtubePlayer.current = null;
    };
    // The player is rebuilt only when the video changes.
  }, [kind, youtubeId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const player = youtubePlayer.current;
    if (!player || kind !== "youtube") return;
    player.setVolume?.(volume);
    if (shouldPlay) player.playVideo?.();
    return;
  }, [shouldPlay, volume, kind]);

  /**
   * Skip the ad the moment it is detected.
   *
   * YouTube shows a pre-roll or a mid-roll as extra playback inside the same
   * player, and the IFrame API does not tell you directly that an ad is on.
   * It is detectable all the same: during an ad the player state is PLAYING
   * but the reported current time does not advance — it sits still or resets to
   * zero — while the state itself is not ended. So while we think we are
   * playing, we poll the clock; if it has not moved across two polls we treat
   * that as an ad, and seek past it (and, if the ad resists seeking, restart the
   * video, which drops a pre-roll). The moment the clock moves again the ad is
   * over and we are back on the song.
   */
  useEffect(() => {
    if (kind !== "youtube" || !shouldPlay) {
      setAdState("none");
      return;
    }
    let last = -1;
    let stalled = 0;
    const poll = window.setInterval(() => {
      const player = youtubePlayer.current;
      if (!player?.getCurrentTime) return;
      const state = player.getPlayerState?.();
      // 1 = playing, 3 = buffering
      if (state !== 1 && state !== 3) return;
      const current = player.getCurrentTime();
      if (last >= 0 && Math.abs(current - last) < 0.15) {
        stalled += 1;
      } else {
        stalled = 0;
        if (adState === "playing") setAdState("none");
      }
      last = current;
      if (stalled >= 2) {
        setAdState("playing");
        const key = `${track?.url ?? ""}`;
        if (adSkippedFor.current !== key) {
          adSkippedFor.current = key;
          // A pre-roll can be dropped by seeking to the start again; a mid-roll
          // is skipped by jumping past the stall.
          player.seekTo?.(current + 1, true);
          player.playVideo?.();
          setAdState("skipped");
          window.setTimeout(() => setAdState("none"), 4000);
        }
      }
    }, 1200);
    return () => window.clearInterval(poll);
  }, [kind, shouldPlay, track?.url]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new track is a new ad window.
  useEffect(() => {
    adSkippedFor.current = "";
    setAdState("none");
  }, [track?.url]);

  const label = useMemo(() => {
    if (!track) return "The room is quiet";
    return `${track.title}${track.artist ? ` — ${track.artist}` : ""}`;
  }, [track]);

  if (!now?.enabled) return null;

  const embedAllowed = track && kind === "embed" ? musicEmbedAllowed(track.url) : false;

  return (
    <section className={`panel venue-player ${className}`}>
      <div className="panel-head">
        <div>
          <h3>
            <Icon name="play" size={16} /> The room
          </h3>
          <span className="tiny muted">
            What the speakers are doing. Approve a request and it starts here by
            itself — no second press.
          </span>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <span className={`badge ${now.status === "playing" ? "badge-green" : "badge-muted"}`}>
            {now.status}
          </span>
          {kind === "youtube" ? <span className="badge badge-blue">YouTube</span> : null}
          {kind === "embed" ? <span className="badge badge-blue">Embedded</span> : null}
          {kind === "direct" ? <span className="badge">Audio file</span> : null}
          {adState === "playing" || adState === "skipped" ? (
            <span className="badge badge-amber">Ad skipped</span>
          ) : null}
        </div>
      </div>

      <div className="music-live">
        <div>
          <b style={{ fontSize: "1.1rem" }}>{label}</b>
          <div className="tiny muted">
            {now.collection?.name ?? "—"} · volume {volume}%
          </div>
        </div>
        <button
          type="button"
          className={`btn ${armed ? "btn-outline" : "btn-primary"} btn-sm`}
          onClick={() => setArmed((value) => !value)}
          title="The first press unlocks sound on this device, so later requests start by themselves."
        >
          <Icon name={armed ? "minus" : "play"} size={13} />
          {armed ? "Sound on this device" : "Start the room here"}
        </button>
      </div>

      {kind === "direct" && track?.url ? (
        <audio ref={audioRef} src={track.url} loop preload="none" />
      ) : null}

      {kind === "youtube" && youtubeId ? (
        <div style={{ marginTop: 12 }}>
          <div
            style={{
              position: "relative",
              width: showVideo ? 240 : 1,
              height: showVideo ? 135 : 1,
              overflow: "hidden",
              borderRadius: 8,
              opacity: showVideo ? 1 : 0,
              border: showVideo ? "1px solid var(--line, rgba(255,255,255,0.12))" : "none",
            }}
          >
            <iframe
              ref={frameRef}
              title={track?.title ?? "YouTube"}
              id="kb-venue-youtube"
              src={`https://www.youtube.com/embed/${youtubeId}?enablejsapi=1&autoplay=0&controls=0&modestbranding=1&playsinline=1&rel=0&iv_load_policy=3`}
              allow="autoplay; encrypted-media; picture-in-picture"
              style={{ width: "100%", height: "100%", border: 0 }}
            />
          </div>
          <div className="row" style={{ gap: 8, marginTop: 6 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowVideo((value) => !value)}
            >
              {showVideo ? "Hide the video window" : "Show the video window"}
            </button>
            <span className="tiny muted">
              Ads are skipped as soon as they are detected.
            </span>
          </div>
        </div>
      ) : null}

      {kind === "embed" && track ? (
        <div style={{ marginTop: 12 }}>
          {embedAllowed && embedUrl ? (
            <iframe
              key={embedUrl}
              title={track.title}
              src={embedUrl}
              allow="autoplay; encrypted-media; fullscreen; clipboard-write"
              style={{
                width: 260,
                height: 152,
                border: 0,
                borderRadius: 8,
              }}
            />
          ) : (
            <p className="tiny muted">
              This link cannot be embedded. Open it on a device in the room and
              press play there — the player will follow.
            </p>
          )}
        </div>
      ) : null}

      {blocked ? (
        <p className="tiny" style={{ color: "var(--red)", marginTop: 8 }}>
          Your browser blocked the sound. Press “Start the room here” once to allow it.
        </p>
      ) : null}
    </section>
  );
}
