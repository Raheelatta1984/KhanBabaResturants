"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ALERT_EVENT_MAP,
  eventTypesForRole,
  prefsMakeSound,
  type AlertEventType,
  type AlertPrefsByEvent,
} from "@/lib/alerts";
import type { Role } from "@/lib/auth/core";
import { Icon } from "../Icon";
import { isAlertSoundUnlocked, playAlertSound, unlockAlertSound } from "./alert-sound";

type StaffPrefs = { masterEnabled: boolean; prefs: AlertPrefsByEvent };

type FeedResponse = {
  ok: boolean;
  alerts: {
    id: number;
    event_type: AlertEventType;
    order_code: string | null;
    channel: string | null;
    customer_name: string | null;
    title: string;
    detail: string | null;
    created_at: string;
  }[];
  latestId: number;
  masterEnabled: boolean;
  prefs: AlertPrefsByEvent;
};

type Banner = {
  id: number;
  title: string;
  detail: string;
  href: string;
};

/**
 * The sound a staff screen makes when work lands on its desk.
 *
 * Mounted once by PortalNav (every staff screen), it polls the alert feed for
 * the departments this login may hear — counter logins get new orders and
 * click-&-collect ready alerts, kitchen logins get forwarded tickets, the
 * delivery desk gets packed deliveries — and, for each new alert:
 *   1. plays the sound the ADMINISTRATOR configured for that event type
 *      (this component can preview it after a tap, never change it),
 *   2. shows a banner naming the order, and
 *   3. refreshes the page so the ticket itself appears immediately.
 *
 * The first poll only takes a baseline (the newest alert id at sign-in), so
 * opening the counter mid-service does not replay the whole day's orders.
 */
export function StaffAlertWatcher({ role }: { role: Role }) {
  const router = useRouter();
  const [banners, setBanners] = useState<Banner[]>([]);
  const [unlocked, setUnlocked] = useState(false);
  const [needsSound, setNeedsSound] = useState(false);
  const afterIdRef = useRef<number | null>(null);
  const prefsRef = useRef<StaffPrefs | null>(null);
  const titleRef = useRef<string | null>(null);
  const refreshTimer = useRef<number | null>(null);
  const inFlight = useRef(false);

  // The "enable sound" tap: unlocks the browser's audio (and asks for
  // notification permission) and previews this login's own alert sound.
  // It changes nothing on the server — the administrator's choice stands.
  async function enableSound() {
    const ok = await unlockAlertSound();
    setUnlocked(ok || isAlertSoundUnlocked());
    if (!ok) return;
    if ("Notification" in window && Notification.permission === "default") {
      void Notification.requestPermission().catch(() => undefined);
    }
    const current = prefsRef.current;
    if (current) {
      for (const type of eventTypesForRole(role)) {
        const prefs = current.prefs[type];
        if (prefsMakeSound(prefs, current.masterEnabled)) {
          playAlertSound(prefs);
          break;
        }
      }
    }
  }

  useEffect(() => {
    let cancelled = false;

    const tryUnlockFromGesture = () => {
      if (isAlertSoundUnlocked()) setUnlocked(true);
    };
    window.addEventListener("pointerdown", tryUnlockFromGesture);
    window.addEventListener("keydown", tryUnlockFromGesture);
    if (isAlertSoundUnlocked()) setUnlocked(true);

    async function poll() {
      if (inFlight.current || cancelled) return;
      inFlight.current = true;
      try {
        const afterId = afterIdRef.current ?? 0;
        // First poll on this screen is a baseline ("sound nothing, remember
        // where the feed is"). Later polls send the real cursor — which is
        // legitimately 0 until the first alert of the day exists.
        const baseline = afterIdRef.current === null;
        const res = await fetch(
          `/api/ops/alerts?afterId=${afterId}${baseline ? "&baseline=1" : ""}`,
          {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = (await res.json()) as FeedResponse;
        if (cancelled || !data.ok) return;
        prefsRef.current = { masterEnabled: data.masterEnabled, prefs: data.prefs };
        setNeedsSound(
          eventTypesForRole(role).some((type) =>
            prefsMakeSound(data.prefs[type], data.masterEnabled),
          ),
        );

        if (afterIdRef.current === null) {
          // Baseline poll: remember where the feed is, sound nothing.
          afterIdRef.current = data.latestId;
          return;
        }
        if (data.alerts.length === 0) {
          afterIdRef.current = Math.max(afterIdRef.current, data.latestId);
          return;
        }

        afterIdRef.current = Math.max(
          afterIdRef.current,
          data.alerts[data.alerts.length - 1]?.id ?? data.latestId,
        );

        const current = prefsRef.current;
        const fresh: Banner[] = [];
        const played = new Set<AlertEventType>();
        for (const alert of data.alerts) {
          const prefs = current?.prefs[alert.event_type];
          const master = current?.masterEnabled ?? false;
          if (prefs && master && prefs.enabled) {
            // Once per event type per batch — three orders at once are one
            // announcement, not three sirens.
            if (!played.has(alert.event_type) && prefsMakeSound(prefs, master)) {
              playAlertSound(prefs);
              played.add(alert.event_type);
            }
            if (prefs.banner) {
              if ("Notification" in window && Notification.permission === "granted") {
                try {
                  new Notification(alert.title, {
                    body: `${alert.order_code ?? ""} ${alert.detail ?? ""}`.trim(),
                    tag: `kb-alert-${alert.id}`,
                  });
                } catch {
                  /* notifications are a bonus, never a blocker */
                }
              }
              const meta = ALERT_EVENT_MAP[alert.event_type];
              fresh.push({
                id: alert.id,
                title: alert.title,
                detail:
                  `${alert.order_code ? `${alert.order_code} · ` : ""}${alert.detail ?? alert.customer_name ?? ""}`.trim(),
                href:
                  alert.event_type === "kitchen_new_ticket" && alert.order_code
                    ? `${meta.href}?focus=${encodeURIComponent(alert.order_code)}`
                    : meta.href,
              });
            }
          }
        }
        if (fresh.length > 0) {
          setBanners((prev) => [...prev, ...fresh].slice(-3));
          if (document.visibilityState === "hidden") {
            titleRef.current ??= document.title;
            document.title = `(${fresh.length}) ${fresh[fresh.length - 1].title} · Khan Baba Ops`;
          }
        }
        // The ticket itself must appear now, not on the next AutoRefresh tick.
        if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
        refreshTimer.current = window.setTimeout(() => router.refresh(), 500);
      } catch {
        /* offline / signing out — the next poll retries */
      } finally {
        inFlight.current = false;
      }
    }

    void poll();
    const timer = window.setInterval(() => void poll(), 4000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pointerdown", tryUnlockFromGesture);
      window.removeEventListener("keydown", tryUnlockFromGesture);
      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
      if (titleRef.current) document.title = titleRef.current;
    };
    // role is stable for a signed-in screen; router identity is stable too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function dismiss(id: number) {
    setBanners((prev) => {
      const next = prev.filter((b) => b.id !== id);
      if (next.length === 0 && titleRef.current) {
        document.title = titleRef.current;
        titleRef.current = null;
      }
      return next;
    });
  }

  return (
    <div className="alert-stack" aria-live="polite">
      {banners.map((banner) => (
        <div key={banner.id} className="alert-banner" role="status">
          <span className="alert-banner-icon">
            <Icon name="bell" size={18} />
          </span>
          <span className="alert-banner-body">
            <b>{banner.title}</b>
            <span className="tiny">{banner.detail}</span>
            <span style={{ display: "flex", gap: 8, marginTop: 6 }}>
              <Link href={banner.href} className="btn btn-primary btn-sm">
                Open queue
              </Link>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => dismiss(banner.id)}
              >
                Dismiss
              </button>
            </span>
          </span>
        </div>
      ))}
      {!unlocked && needsSound ? (
        <button
          type="button"
          className="alert-enable"
          onClick={() => void enableSound()}
          title="Browsers only allow sound after a tap. This does not change your alert sound — that is set by the administrator."
        >
          <Icon name="bell" size={16} />
          <span>
            <b>Enable alert sound on this screen</b>
            <small>New orders will sound here. Set by your administrator.</small>
          </span>
        </button>
      ) : null}
    </div>
  );
}
