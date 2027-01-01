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
import {
  alertHighlight,
  parseSpokenFacts,
  speakStaffAlert,
  type SpokenOrderFacts,
} from "@/lib/staff-voice";
import { Icon } from "../Icon";
import { isAlertSoundUnlocked, playAlertSound, unlockAlertSound } from "./alert-sound";
import {
  alertSpeechSupported,
  primeAlertSpeech,
  speakAlert,
  stopAlertSpeech,
  unlockAlertSpeech,
} from "./alert-speech";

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
  /** JSON SpokenOrderFacts — the order as it was when the ticket landed. */
  speech?: string | null;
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
  /** Where the customer is — or which table — so the banner names it. */
  place: string | null;
  /** Paid / pay at counter — the thing staff most often need to know at a glance. */
  payment: string;
  paymentTone: "paid" | "due" | "refunded";
};

/** An alert the screen is still reminding about, with the sound it should play. */
type Ringing = AlertFeedItem & {
  prefs: AlertPrefs | null;
  /** What to say out loud for this alert (role-aware, resolved once). */
  line: string | null;
  /** The banner the staff member dismissed for this alert, if any. */
  bannerDismissed?: boolean;
  /** When it last sounded or was spoken (ms). Drives the one-minute cadence. */
  lastHeardAt?: number;
};

/**
 * One reminder per minute, not one per alert: several orders waiting on the
 * same desk are reminded one after the other rather than four voices at once.
 * The one heard longest ago goes first — that is what makes it take turns
 * instead of always picking the first order in the list and starving the rest.
 * Returns null while every waiting alert is still inside its own minute.
 */
function takeDueReminder(
  ringing: Iterable<Ringing>,
  now: number,
  intervalMs: number,
): Ringing | null {
  let oldest: Ringing | null = null;
  for (const alert of ringing) {
    if (!alert.prefs) continue;
    const heard = alert.lastHeardAt ?? 0;
    if (heard + intervalMs > now) continue; // this one is not due yet
    if (!oldest || heard < (oldest.lastHeardAt ?? 0)) oldest = alert;
  }
  return oldest;
}

/**
 * How long a quiet reminder waits. The alert itself sounds the moment the order
 * lands; if nobody has opened or acknowledged it, the screen reminds them again
 * once a minute — every minute, for as long as the order is still waiting on
 * this desk. (Not a five-second loop: an unanswered beep every few seconds was
 * ignored in the room, and the reminder is also read out in full.)
 */
const REMIND_MS = 60_000;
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

/** Facts for an alert: the captured blob, or the little we know without it. */
function factsFor(alert: AlertFeedItem): SpokenOrderFacts | null {
  return (
    parseSpokenFacts(alert.speech) ?? {
      code: alert.order_code ?? "",
      channel: alert.channel ?? "",
      customerName: alert.customer_name ?? "",
      location: null,
      tableName: null,
      subtotalCents: 0,
      totalCents: 0,
      paymentStatus: "unpaid",
      paymentMethod: "counter",
      items: [],
      notes: null,
    }
  );
}

/**
 * Where "Open order" goes for each desk. The order page is the customer's
 * tracking view, so a counter or kitchen login is sent to its OWN screen with
 * that ticket highlighted instead:
 *
 *   counter   → /counter?focus=KB-1042   (accept / payment / handover)
 *   kitchen   → /kitchen?focus=KB-1042   (ticket columns with item prep)
 *   delivery  → /delivery?focus=KB-1042  (courier runs)
 *   admin     → /admin/orders?focus=…    (the order register)
 */
export function focusHrefFor(role: Role, orderCode: string | null, fallback: string): string {
  if (!orderCode) return fallback;
  const code = encodeURIComponent(orderCode);
  switch (role) {
    case "counter":
      return `/counter?focus=${code}`;
    case "kitchen":
      return `/kitchen?focus=${code}`;
    case "delivery":
      return `/delivery?focus=${code}`;
    case "admin":
    case "manager":
      return `/admin/orders?focus=${code}`;
    default:
      return fallback;
  }
}

/**
 * The sound a staff screen makes when work lands on its desk — and keeps
 * making until somebody acts.
 *
 * Mounted once by PortalNav (every staff screen), it polls the alert feed for
 * the departments this login may hear and, for each new alert:
 *   1. plays the sound the ADMINISTRATOR configured for that event type,
 *   2. READS THE ORDER OUT LOUD when the administrator enabled speech for that
 *      desk (lib/staff-voice.ts): "Ayesha, attention counter. We have received
 *      a new order for click and collect. Customer Ayesha from Mount Druitt.
 *      Order KB-1042. One chicken biryani, hot. Total 84 dollars. Payment due
 *      at the counter." This is what reaches somebody who is not standing in
 *      front of the screen,
 *   3. shows a banner naming the customer, their location and whether the
 *      money is already paid, and
 *   4. refreshes the page so the ticket itself appears immediately.
 *
 * It sounds once, then REMINDS the room every minute — not every few seconds —
 * for as long as the order is still waiting on this desk (the server's `live`
 * set). A reminder that lands while nobody is at the screen is fine; it just
 * means the next minute's reminder comes round again, in full words. Opening or
 * acknowledging stops it here; accepting the order makes the server drop it
 * from `live`, stopping it everywhere on its own. The "Open order" button opens
 * THIS desk's screen with the ticket highlighted — never the customer's
 * tracking page.
 *
 * The first poll only takes a baseline for NEW alerts, so opening the counter
 * mid-service does not replay the day as banners — but genuinely pending
 * orders are still in `live` and do ring.
 */
export function StaffAlertWatcher({
  role,
  staffName,
}: {
  role: Role;
  /** The signed-in staff member, addressed by name in the spoken line. */
  staffName?: string;
}) {
  const router = useRouter();
  const [banners, setBanners] = useState<Banner[]>([]);
  const [unlocked, setUnlocked] = useState(false);
  const [needsSound, setNeedsSound] = useState(false);
  const [needsSpeech, setNeedsSpeech] = useState(false);
  const afterIdRef = useRef<number | null>(null);
  const prefsRef = useRef<StaffPrefs | null>(null);
  /** Alerts this screen is still sounding, by alert id. */
  const ringingRef = useRef<Map<number, Ringing>>(new Map());
  /** Alert ids opened/dismissed here, so a refresh does not ring them again. */
  const ackedRef = useRef<Set<number>>(new Set());
  const titleRef = useRef<string | null>(null);
  const refreshTimer = useRef<number | null>(null);
  const inFlight = useRef(false);

  // The "enable sound" tap: unlocks the browser's audio and speech (and asks
  // for notification permission) and previews this login's own alert.
  // It changes nothing on the server — the administrator's choice stands.
  async function enableSound() {
    const ok = await unlockAlertSound();
    unlockAlertSpeech();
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
          if (prefs.speak && alertSpeechSupported()) {
            speakAlert("Alert sound enabled. Orders will be read out loud on this screen.");
          }
          break;
        }
      }
    }
  }

  function acknowledge(id: number) {
    ackedRef.current.add(id);
    saveAcked(ackedRef.current);
    ringingRef.current.delete(id);
    stopAlertSpeech();
    setBanners((prev) => {
      const next = prev.filter((b) => b.id !== id);
      if (next.length === 0 && titleRef.current) {
        document.title = titleRef.current;
        titleRef.current = null;
      }
      return next;
    });
  }

  /** Hide the banner but keep the alert ringing — it is still not dealt with. */
  function dismissBanner(id: number) {
    const entry = ringingRef.current.get(id);
    if (entry) entry.bannerDismissed = true;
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
    primeAlertSpeech();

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
        const myEvents = eventTypesForRole(role);
        setNeedsSound(
          myEvents.some((type) => prefsMakeSound(data.prefs[type], data.masterEnabled)),
        );
        setNeedsSpeech(
          myEvents.some(
            (type) =>
              data.masterEnabled && data.prefs[type].enabled && data.prefs[type].speak,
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
        const spoken = new Set<AlertEventType>();
        for (const alert of data.alerts) {
          if (acked.has(alert.id)) continue;
          const prefs = current?.prefs[alert.event_type] ?? null;
          const master = current?.masterEnabled ?? false;
          const facts = factsFor(alert);
          if (prefs && master && prefs.enabled) {
            // Once per event type per batch — three orders at once are one
            // announcement, not three sirens.
            if (!played.has(alert.event_type) && prefsMakeSound(prefs, master)) {
              playAlertSound(prefs);
              played.add(alert.event_type);
            }
            if (prefs.speak && !spoken.has(alert.event_type) && facts) {
              const line = speakStaffAlert(alert.event_type, facts, staffName);
              if (line && alertSpeechSupported()) {
                speakAlert(line, { volume: prefs.volume });
                spoken.add(alert.event_type);
              }
            }
            if (prefs.banner) {
              if ("Notification" in window && Notification.permission === "granted") {
                try {
                  new Notification(alert.title, {
                    body: `${alert.order_code ?? ""} ${alert.detail ?? alert.customer_name ?? ""}`.trim(),
                    tag: `kb-alert-${alert.id}`,
                  });
                } catch {
                  /* notifications are a bonus, never a blocker */
                }
              }
              const meta = ALERT_EVENT_MAP[alert.event_type];
              const highlight = alertHighlight(facts);
              fresh.push({
                id: alert.id,
                title: alert.title,
                detail:
                  `${alert.order_code ? `${alert.order_code} · ` : ""}${alert.detail ?? alert.customer_name ?? ""}`.trim(),
                orderCode: alert.order_code,
                href: focusHrefFor(role, alert.order_code, meta.href),
                place: highlight.place,
                payment: highlight.payment,
                paymentTone: highlight.paymentTone,
              });
            }
          }
          // It has just sounded (or been shown) in this poll: the first quiet
          // reminder is a minute from now, not a moment later.
          ringing.set(alert.id, {
            ...alert,
            prefs,
            line: facts ? speakStaffAlert(alert.event_type, facts, staffName) : null,
            lastHeardAt: Date.now(),
          });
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
            const facts = factsFor(alert);
            ringing.set(alert.id, {
              ...alert,
              prefs: current?.prefs[alert.event_type] ?? null,
              line: facts ? speakStaffAlert(alert.event_type, facts, staffName) : null,
              lastHeardAt: Date.now(),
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

    // The reminder: every minute, remind the room about an order that is still
    // waiting on this desk. One alert at a time (round-robin, so three waiting
    // orders are three reminders rather than a chorus), and each one only once
    // its own minute is up. Nothing to do if the alert was opened, dismissed-
    // and-acknowledged, or the order moved on — the poll above has already
    // pruned those out of the ringing map.
    const repeat = window.setInterval(() => {
      const current = prefsRef.current;
      if (!current) return;
      const now = Date.now();
      const due = takeDueReminder(ringingRef.current.values(), now, REMIND_MS);
      if (!due) return;
      const prefs = due.prefs;
      if (!prefs || !current.masterEnabled || !prefs.enabled) return;
      if (prefsMakeSound(prefs, current.masterEnabled)) playAlertSound(prefs);
      if (prefs.speak && due.line && alertSpeechSupported()) {
        speakAlert(due.line, { volume: prefs.volume });
      }
      due.lastHeardAt = now;
    }, REMIND_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(repeat);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pointerdown", tryUnlockFromGesture);
      window.removeEventListener("keydown", tryUnlockFromGesture);
      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
      if (titleRef.current) document.title = titleRef.current;
      stopAlertSpeech();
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
            {banner.place || banner.payment ? (
              <span className="alert-highlights">
                {banner.place ? (
                  <span className="alert-chip alert-chip-place">
                    <Icon name="pin" size={12} /> {banner.place}
                  </span>
                ) : null}
                {banner.payment ? (
                  <span className={`alert-chip alert-chip-${banner.paymentTone}`}>
                    <Icon name="cash" size={12} /> {banner.payment}
                  </span>
                ) : null}
              </span>
            ) : null}
            <span style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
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
                onClick={() => dismissBanner(banner.id)}
                title="Hide this banner — it keeps sounding until the order is dealt with"
              >
                Dismiss
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => acknowledge(banner.id)}
                title="Acknowledge — stops the sound and the banner on this screen"
              >
                Acknowledge
              </button>
            </span>
          </span>
        </div>
      ))}
      {!unlocked && (needsSound || needsSpeech) ? (
        <button
          type="button"
          className="alert-enable"
          onClick={() => void enableSound()}
          title="Browsers only allow sound and speech after a tap. This does not change your alert settings — those are set by the administrator."
        >
          <Icon name="bell" size={16} />
          <span>
            <b>
              Enable {needsSpeech ? "spoken alerts and sound" : "alert sound"} on this screen
            </b>
            <small>
              {needsSpeech
                ? "New orders are read out loud — customer, location, items and whether the money is already paid — and reminded every minute until they are accepted or opened."
                : "New orders keep sounding here, and are reminded every minute, until they are accepted or opened."}{" "}
              Set by your administrator.
            </small>
          </span>
        </button>
      ) : null}
    </div>
  );
}
