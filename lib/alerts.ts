/**
 * Staff alert sounds — the shared vocabulary for "something new needs you".
 *
 * This module is deliberately pure (no database, no React, no Node APIs) so the
 * exact same definitions can be used by:
 *   - the server, to store and resolve what each login should hear,
 *   - the admin "Master alert setup" screen, to offer the choices, and
 *   - the browser watcher on every staff screen, to play the sound.
 *
 * The workflow the sounds follow is the restaurant's own hand-off chain:
 *
 *   customer places an order ──► counter hears it        (counter_new_order)
 *   counter accepts ───────────► kitchen hears it        (kitchen_new_ticket)
 *   kitchen bumps a delivery ──► delivery desk hears it  (delivery_ready)
 *   kitchen bumps a pickup ────► click & collect hears it(collection_ready)
 *   kitchen bumps a dine-in ───► counter hears it again  (ready_to_serve)
 *
 * Every alert is therefore differentiated twice over: by the department that
 * must act on it, and by the type of request. The administrator picks, per
 * event type, which sound that department's screens (and optionally one named
 * login) will hear. Counter and kitchen staff can preview their sound — the
 * "enable sound" tap every browser requires — but they can never change the
 * choice: only an administrator writes these preferences (enforced in
 * lib/alerts-store.ts and app/api/ops/alerts/route.ts).
 */

import type { Role } from "./auth/core";

/** The departments that receive work. Click & collect is a desk, not a login
 *  role: its alerts land on the counter and delivery screens. */
export type AlertDepartment = "counter" | "kitchen" | "delivery" | "click_collect";

export type AlertEventType =
  | "counter_new_order"
  | "kitchen_new_ticket"
  | "delivery_ready"
  | "collection_ready"
  | "ready_to_serve";

export type AlertSoundId =
  | "off"
  | "soft-chime"
  | "bell"
  | "urgent"
  | "melodic";

export type AlertPrefs = {
  /** Master switch for this event type. */
  enabled: boolean;
  /** Which sound to play. "off" = banner only, no noise. */
  sound: AlertSoundId;
  /** 0–100, applied to the synthesized tone. */
  volume: number;
  /** How many times the sound pattern plays back to back (1–3). */
  repeat: number;
  /** Show the on-screen banner (and a browser notification, if allowed). */
  banner: boolean;
  /**
   * Read the alert out loud, in words, naming the customer, the order, every
   * item and whether the money is already paid. This is what reaches a staff
   * member who is nowhere near the screen — see lib/staff-voice.ts.
   */
  speak: boolean;
};

export type AlertPrefsByEvent = Record<AlertEventType, AlertPrefs>;

/** A staff login's own choice: per event, or absent to inherit the department default. */
export type AlertOverride = Partial<Record<AlertEventType, AlertPrefs>>;

export const ALERT_EVENT_TYPES: AlertEventType[] = [
  "counter_new_order",
  "kitchen_new_ticket",
  "delivery_ready",
  "collection_ready",
  "ready_to_serve",
];

export const ALERT_SOUNDS: { id: AlertSoundId; label: string; blurb: string }[] = [
  { id: "off", label: "Silent (banner only)", blurb: "Flags the new ticket on screen without making a sound." },
  { id: "soft-chime", label: "Soft chime", blurb: "One gentle ding. Suits a quiet counter." },
  { id: "bell", label: "Service bell", blurb: "Two clear bell strikes, hard to miss across the room." },
  { id: "urgent", label: "Urgent beeps", blurb: "Three short beeps — the kitchen-printer sound." },
  { id: "melodic", label: "Melodic chime", blurb: "A rising four-note chime." },
];

export const ALERT_SOUND_IDS = ALERT_SOUNDS.map((s) => s.id) as AlertSoundId[];

export type AlertEventMeta = {
  type: AlertEventType;
  /** Short name for the admin screen and the staff banner. */
  label: string;
  department: AlertDepartment;
  /** Which desk(s) the alert is aimed at, in plain words. */
  audience: string;
  /** What has just happened when this fires. */
  description: string;
  /** The staff portal the banner links to. */
  href: string;
};

export const ALERT_EVENTS: AlertEventMeta[] = [
  {
    type: "counter_new_order",
    label: "New order at the counter",
    department: "counter",
    audience: "Counter / front of house",
    description:
      "A customer (web, WhatsApp, table or phone) has just placed an order. It is waiting for the counter to accept it before the kitchen sees it.",
    href: "/counter",
  },
  {
    type: "kitchen_new_ticket",
    label: "New ticket in the kitchen",
    department: "kitchen",
    audience: "Kitchen display",
    description:
      "The counter has accepted an order and pushed it to the kitchen. The kitchen hears its own sound the moment the ticket lands.",
    href: "/kitchen",
  },
  {
    type: "delivery_ready",
    label: "Delivery packed — courier needed",
    department: "delivery",
    audience: "Delivery desk",
    description:
      "The kitchen has bumped a delivery order. It is packed and waiting for the delivery coordinator to request a courier.",
    href: "/delivery",
  },
  {
    type: "collection_ready",
    label: "Click & collect ready",
    department: "click_collect",
    audience: "Click & collect (counter + delivery desks)",
    description:
      "A pickup order is packed and waiting at the counter for the customer to collect.",
    href: "/counter",
  },
  {
    type: "ready_to_serve",
    label: "Ready to serve (dine-in)",
    department: "counter",
    audience: "Counter / front of house",
    description:
      "The kitchen has bumped a dine-in or table order. The counter should take it to the table.",
    href: "/counter",
  },
];

export const ALERT_DEPARTMENT_LABELS: Record<AlertDepartment, string> = {
  counter: "Counter",
  kitchen: "Kitchen",
  delivery: "Delivery desk",
  click_collect: "Click & collect",
};

export const ALERT_EVENT_MAP: Record<AlertEventType, AlertEventMeta> = Object.fromEntries(
  ALERT_EVENTS.map((event) => [event.type, event]),
) as Record<AlertEventType, AlertEventMeta>;

/** Departments each login role is allowed to hear. Admins and managers
 *  supervise every desk, so they hear all of them (and can silence any
 *  department for their own login in Master alert setup). */
export function departmentsForRole(role: Role): AlertDepartment[] {
  switch (role) {
    case "counter":
      return ["counter", "click_collect"];
    case "kitchen":
      return ["kitchen"];
    case "delivery":
      return ["delivery", "click_collect"];
    default: // admin, manager
      return ["counter", "kitchen", "delivery", "click_collect"];
  }
}

/** Event types a login role can ever be alerted for. */
export function eventTypesForRole(role: Role): AlertEventType[] {
  const departments = departmentsForRole(role);
  return ALERT_EVENTS.filter((e) => departments.includes(e.department)).map((e) => e.type);
}

/** Where a given order channel's "ready" moment belongs. */
export function readyEventForChannel(channel: string): AlertEventType {
  if (channel === "delivery") return "delivery_ready";
  if (channel === "pickup") return "collection_ready";
  return "ready_to_serve"; // dine_in, table
}

/**
 * The factory department defaults. Each event starts on a different sound so
 * the desks are distinguishable by ear before the administrator changes
 * anything: bell at the counter, urgent beeps in the kitchen, a melodic
 * chime for the courier desk and a soft chime for collection.
 */
export const DEFAULT_ALERT_PREFS: AlertPrefsByEvent = {
  counter_new_order: { enabled: true, sound: "bell", volume: 80, repeat: 1, banner: true, speak: true },
  kitchen_new_ticket: { enabled: true, sound: "urgent", volume: 85, repeat: 1, banner: true, speak: true },
  delivery_ready: { enabled: true, sound: "melodic", volume: 80, repeat: 1, banner: true, speak: true },
  collection_ready: { enabled: true, sound: "soft-chime", volume: 75, repeat: 1, banner: true, speak: true },
  ready_to_serve: { enabled: true, sound: "soft-chime", volume: 70, repeat: 1, banner: true, speak: true },
};

export function defaultAlertPrefs(): AlertPrefsByEvent {
  return JSON.parse(JSON.stringify(DEFAULT_ALERT_PREFS)) as AlertPrefsByEvent;
}

/** Coerce anything untrusted (a form post, a stored JSON blob) into safe prefs. */
export function normalizeAlertPrefs(value: unknown, fallback: AlertPrefs): AlertPrefs {
  const raw = (value ?? {}) as Partial<Record<string, unknown>>;
  const sound = raw.sound;
  const volume = Number(raw.volume);
  const repeat = Math.round(Number(raw.repeat));
  return {
    enabled: raw.enabled === undefined ? fallback.enabled : Boolean(raw.enabled),
    sound: ALERT_SOUND_IDS.includes(sound as AlertSoundId)
      ? (sound as AlertSoundId)
      : fallback.sound,
    volume: Number.isFinite(volume)
      ? Math.min(100, Math.max(0, Math.round(volume)))
      : fallback.volume,
    repeat: Number.isFinite(repeat) ? Math.min(3, Math.max(1, repeat)) : fallback.repeat,
    banner: raw.banner === undefined ? fallback.banner : Boolean(raw.banner),
    speak: raw.speak === undefined ? fallback.speak : Boolean(raw.speak),
  };
}

/** Normalize a whole {event: prefs} object over the defaults. Unknown events are dropped. */
export function normalizeAlertPrefsByEvent(value: unknown): AlertPrefsByEvent {
  const raw = (value ?? {}) as Record<string, unknown>;
  const out = {} as AlertPrefsByEvent;
  for (const type of ALERT_EVENT_TYPES) {
    out[type] = normalizeAlertPrefs(raw[type], DEFAULT_ALERT_PREFS[type]);
  }
  return out;
}

/** Parse a stored JSON blob (settings value or staff.alert_prefs) defensively. */
export function parseAlertPrefsByEvent(json: string | null | undefined): AlertPrefsByEvent {
  if (!json) return defaultAlertPrefs();
  try {
    return normalizeAlertPrefsByEvent(JSON.parse(json));
  } catch {
    return defaultAlertPrefs();
  }
}

/** A login's override blob: only the events it actually customizes survive. */
export function parseAlertOverride(json: string | null | undefined): AlertOverride {
  if (!json) return {};
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
  const out: AlertOverride = {};
  for (const type of ALERT_EVENT_TYPES) {
    if (raw[type] && typeof raw[type] === "object") {
      out[type] = normalizeAlertPrefs(raw[type], DEFAULT_ALERT_PREFS[type]);
    }
  }
  return out;
}

/**
 * What one login actually hears: the department default for the event,
 * replaced by that login's own override where one is set.
 */
export function resolveAlertPrefs(
  departmentDefaults: AlertPrefsByEvent,
  override: AlertOverride,
): AlertPrefsByEvent {
  const out = {} as AlertPrefsByEvent;
  for (const type of ALERT_EVENT_TYPES) {
    out[type] = override[type] ? { ...override[type] } : { ...departmentDefaults[type] };
  }
  return out;
}

/** Does this prefs set make any noise at all? (Master switch + per-event.) */
export function prefsMakeSound(prefs: AlertPrefs, masterEnabled: boolean): boolean {
  return masterEnabled && prefs.enabled && prefs.sound !== "off" && prefs.volume > 0;
}
