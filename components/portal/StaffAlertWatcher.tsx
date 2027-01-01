"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ALERT_EVENT_MAP,
  eventTypesForRole,
  prefsMakeSound,
  type AlertEventType,
  type AlertPrefs,
  type AlertPrefsByEvent,
} from "@/lib/alerts";
import type { Role } from "@/lib/auth/core";
import { Icon } from "../Icon";
import { isAlertSoundUnlocked, playAlertSound, unlockAlertSound } from "./alert-sound";

type StaffPrefs = { masterEnabled: boolean; prefs: AlertPrefsByEvent };

type AlertFeedItem = {
  id: number;
  event_type: AlertEventType;
  order_code: string | null;
  channel: string | null;
  customer_name: string | null;
  title: string;
  detail: string | null;
  created_at: string;
  order_status?: string | null;
};

type FeedResponse = {
  ok: boolean;
  alerts: AlertFeedItem[];
  /** Alerts whose order is still waiting on this desk — the ringing set. */
  live: AlertFeedItem[];
  latestId: number;
  masterEnabled: boolean;
  prefs: AlertPrefsByEvent;
};

type Banner = {
  id: number;
  title: string;
  detail: string;
  /** The order this banner opens. Null when the alert has no order attached. */
  orderCode: string | null;
  href: string;
};

/** An alert the screen is still sounding, with the sound it should play. */
type Ringing = AlertFeedItem & { prefs: AlertPrefs | null };

/** The pause between rings. The order keeps sounding until somebody acts. */
const REPEAT_MS = 5000;
/** Opened/acknowledged alert ids, remembered so a refresh does not ring again. */
const ACK_KEY = "kb-staff-alert-acked";
const ACK_LIMIT = 300;

function loadAcked(): number[] {
  try {
    const raw = window.localStorage.getItem(ACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((n): n is number => Number.isInteger(n))
      : [];
  } catch {
    return [];
  }
}

function saveAcked(ids: Iterable<number>): void {
  try {
    window.localStorage.setItem(ACK_KEY, JSON.stringify([...ids].slice(-ACK_LIMIT)));
  } catch {
    /* private mode — the ack simply will not survive a refresh */
  }
}

/**
 * The sound a staff screen makes when work lands on its desk — and keeps
 * making until somebody acts.
 *
 * Mounted once by PortalNav (every staff screen), it polls the alert feed for
 * the departments this login may hear — counter logins get new orders and
 * click-&-collect ready alerts, kitchen logins get forwarded tickets, the
 * delivery desk gets packed deliveries — and, for each new alert:
 *   1. plays the sound the ADMINISTRATOR configured for that event type
 *      (this component can preview it after a tap, never change it),
 *   2. shows a banner naming the order, whose Open button goes straight to
 *      that order, and
 *   3. refreshes the page so the ticket itself appears immediately.
 *
 * It does not ring once and forget. While an alert's order is still waiting on
 * this desk (the server's `live` set), the screen sounds it again every five
 * seconds. Tapping Open — or Dismiss — acknowledges that alert on this screen
 * and it stops; accepting the order (or the kitchen acting on it) makes the
 * server drop it from `live`, which stops it everywhere on its own. So a new
 * order is impossible to miss and impossible to keep hearing after it is
 * dealt with.
 *
 * The first poll only takes a baseline for NEW alerts (the newest alert id at
 * sign-in), so opening the counter mid-service does not replay the whole day
 * as banners — but genuinely pending orders are still in `live` and do ring.
 */
export function StaffAlertWatcher({ role }: { role: Role }) {
  const router = useRouter();
  const [banners, setBanners] = useState<Banner[]>([]);
  const [unlocked, setUnlocked] = useState(false);
  const [needsSound, setNeedsSound] = useState(false);
  const afterIdRef = useRef<number | null>(null);
  const prefsRef = useRef<StaffPrefs | null>(null);
  /** Alerts this screen is still sounding, by alert id. */
  const ringingRef = useRef<Map<number, Ringing>>(new Map());
  /** Alert ids opened/dismissed here, so a refresh does not ring them again. */
  const ackedRef = useRef<Set<number>>(new Set());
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

  function acknowledge(id: number) {
    ackedRef.current.add(id);
    saveAcked(ackedRef.current);
    ringingRef.current.delete(id);
    setBanners((prev) => {
      const next = prev.filter((b) => b.id !== id);
      if (next.length === 0 && titleRef.current) {
        document.title = titleRef.current;
        titleRef.current = null;
      }
      return next;
    });
  }

  useEffect(() => {
    let cancelled = false;

    ackedRef.current = new Set(loadAcked());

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
        // First poll on this screen is a baseline ("remember where the feed
        // is, show no new banners"). Later polls send the real cursor.
        const baseline = afterIdRef.current === null;
        const res = await fetch(
          `/api/ops/alerts?afterId=${afterId}${baseline ? "&baseline=1" : ""}`,
          {
            credentials: "same-origin",
            cache: "no-store",
          },
        );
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
          // Baseline poll: remember where the feed is.
          afterIdRef.current = data.latestId;
        }
        const acked = ackedRef.current;
        const current = prefsRef.current;
        const ringing = ringingRef.current;

        // New alerts: one announcement, one banner. (An alert the order has
        // already moved past is still worth a banner, it just must not ring.)
        const fresh: Banner[] = [];
        const played = new Set<AlertEventType>();
        for (const alert of data.alerts) {
          if (acked.has(alert.id)) continue;
          const prefs = current?.prefs[alert.event_type] ?? null;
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
                orderCode: alert.order_code,
                href: alert.order_code ? `/order/${alert.order_code}` : meta.href,
              });
            }
          }
          ringing.set(alert.id, { ...alert, prefs });
        }

        // The live set drives the repeating sound: keep what is still waiting
        // on this desk, refresh its sound, and drop anything resolved (or
        // already acknowledged) so it stops ringing by itself.
        const liveIds = new Set<number>();
        for (const alert of data.live) {
          liveIds.add(alert.id);
          if (acked.has(alert.id)) continue;
          const existing = ringing.get(alert.id);
          if (existing) {
            existing.prefs = current?.prefs[alert.event_type] ?? null;
          } else {
            ringing.set(alert.id, {
              ...alert,
              prefs: current?.prefs[alert.event_type] ?? null,
            });
          }
        }
        for (const id of [...ringing.keys()]) {
          if (!liveIds.has(id) || acked.has(id)) ringing.delete(id);
        }

        if (fresh.length > 0) {
          setBanners((prev) => [...prev, ...fresh].slice(-3));
          if (document.visibilityState === "hidden") {
            titleRef.current ??= document.title;
            document.title = `(${fresh.length}) ${fresh[fresh.length - 1].title} · Khan Baba Ops`;
          }
          // The ticket itself must appear now, not on the next AutoRefresh tick.
          // Only when something new actually landed — a quiet poll must not
          // re-render the whole portal every four seconds.
          if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
          refreshTimer.current = window.setTimeout(() => router.refresh(), 500);
        }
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

    // The repeat: every five seconds, sound each event type that still has an
    // order waiting on this desk. It stops on its own when the order is acted
    // on (the server drops it from `live`) or when the banner is opened.
    const repeat = window.setInterval(() => {
      const current = prefsRef.current;
      if (!current) return;
      const played = new Set<AlertEventType>();
      for (const alert of ringingRef.current.values()) {
        const prefs = alert.prefs;
        if (!prefs || !prefsMakeSound(prefs, current.masterEnabled)) continue;
        if (played.has(alert.event_type)) continue;
        played.add(alert.event_type);
        playAlertSound(prefs);
      }
    }, REPEAT_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(repeat);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pointerdown", tryUnlockFromGesture);
      window.removeEventListener("keydown", tryUnlockFromGesture);
      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
      if (titleRef.current) document.title = titleRef.current;
    };
    // role is stable for a signed-in screen; router identity is stable too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
              <Link
                href={banner.href}
                className="btn btn-primary btn-sm"
                onClick={() => acknowledge(banner.id)}
              >
                Open order
              </Link>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => acknowledge(banner.id)}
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
            <small>
              New orders keep sounding here every 5 seconds until they are
              accepted or opened. Set by your administrator.
            </small>
          </span>
        </button>
      ) : null}
    </div>
  );
}
