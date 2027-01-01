/**
 * Staff alert preferences and the alert feed — the database side of
 * lib/alerts.ts (which holds the shared, pure vocabulary).
 *
 * Who may change what (the rule the whole feature exists to enforce):
 *   - Department defaults ("Master alert setup") and per-login overrides are
 *     written by an ADMINISTRATOR only. Not managers, never the counter or
 *     kitchen login whose screen would play the sound. `assertAdmin` below is
 *     the single gate, called by every writer, so the route handler cannot
 *     accidentally widen it.
 *   - Staff sessions only ever *read* their own resolved preferences (via the
 *     polling feed) and preview sounds locally. Previewing is not a write.
 *
 * Storage:
 *   - department defaults live in the settings table under
 *     `staff_alert_defaults` (one JSON object) next to the master switch
 *     `staff_alerts_enabled`, so they are saved and read like every other
 *     master setting;
 *   - a login's own choices live on the staff row (`staff.alert_prefs`, JSON,
 *     NULL = inherit the department default for every event);
 *   - the feed itself is `staff_alert_events`: one row per hand-off
 *     (order placed / accepted / ready), written by lib/orders.ts at the
 *     moment the ticket changes desk. Browsers poll it; the row is the proof
 *     the sound was owed, not a transient client-side guess.
 */
import type { Db } from "./db";
import { getSettings, setSetting, settingValue } from "./settings";
import type { Role } from "./auth/core";
import {
  ALERT_EVENT_MAP,
  normalizeAlertPrefs,
  normalizeAlertPrefsByEvent,
  parseAlertOverride,
  parseAlertPrefsByEvent,
  readyEventForChannel,
  resolveAlertPrefs,
  departmentsForRole,
  type AlertEventType,
  type AlertOverride,
  type AlertPrefs,
  type AlertPrefsByEvent,
} from "./alerts";
import type { SpokenOrderFacts } from "./staff-voice";

export class AlertError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type AlertActor = { id: number; role: Role };

export const ALERT_DEFAULTS_SETTING = "staff_alert_defaults";
export const ALERTS_ENABLED_SETTING = "staff_alerts_enabled";

/** Only administrators maintain alert setup. This is the whole policy. */
export function assertCanManageAlerts(actor: AlertActor): void {
  if (actor.role !== "admin") {
    throw new AlertError(
      "Alert sounds are set in Master alert setup by an administrator. Staff screens play the sound they are given; they cannot change it.",
      403,
    );
  }
}

export async function getDepartmentAlertDefaults(db: Db): Promise<AlertPrefsByEvent> {
  const settings = await getSettings();
  // getSettings merges DEFAULT_SETTINGS, so a never-saved key still resolves
  // to the factory defaults; parse defensively either way.
  const raw = settingValue(settings, ALERT_DEFAULTS_SETTING, "");
  return raw ? parseAlertPrefsByEvent(raw) : parseAlertPrefsByEvent(null);
}

export async function getAlertsMasterEnabled(db: Db): Promise<boolean> {
  const settings = await getSettings();
  return settingValue(settings, ALERTS_ENABLED_SETTING, "1") !== "0";
}

/** Save department defaults (whole events, normalized). Admin only. */
export async function setDepartmentAlertDefaults(
  db: Db,
  actor: AlertActor,
  prefsByEvent: unknown,
): Promise<AlertPrefsByEvent> {
  assertCanManageAlerts(actor);
  const normalized = normalizeAlertPrefsByEvent(prefsByEvent);
  await setSetting(ALERT_DEFAULTS_SETTING, JSON.stringify(normalized), db);
  return normalized;
}

/** Flip the master switch: no staff screen makes a sound while it is off. Admin only. */
export async function setAlertsMasterEnabled(
  db: Db,
  actor: AlertActor,
  enabled: boolean,
): Promise<boolean> {
  assertCanManageAlerts(actor);
  await setSetting(ALERTS_ENABLED_SETTING, enabled ? "1" : "0", db);
  return enabled;
}

export type StaffAlertRow = {
  id: number;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  alert_prefs: string | null;
};

/** One login's overrides ({} = inherit the department default everywhere). */
export async function getStaffAlertOverride(
  db: Db,
  staffId: number,
): Promise<AlertOverride> {
  const row = await db.maybeOne<{ alert_prefs: string | null }>(
    "SELECT alert_prefs FROM staff WHERE id = $1",
    [staffId],
  );
  if (!row) throw new AlertError("Staff member not found", 404);
  return parseAlertOverride(row.alert_prefs);
}

/**
 * Set (or, with null, clear) one login's own alert choices. Admin only —
 * including when the login being changed is the administrator's own, which is
 * how an admin silences their own copy of a department sound.
 */
export async function setStaffAlertOverride(
  db: Db,
  actor: AlertActor,
  staffId: number,
  override: AlertOverride | null,
): Promise<AlertOverride> {
  assertCanManageAlerts(actor);
  const row = await db.maybeOne<{ id: number }>("SELECT id FROM staff WHERE id = $1", [
    staffId,
  ]);
  if (!row) throw new AlertError("Staff member not found", 404);
  if (override === null) {
    await db.query("UPDATE staff SET alert_prefs = NULL WHERE id = $1", [staffId]);
    return {};
  }
  const normalized: AlertOverride = {};
  for (const [event, prefs] of Object.entries(override)) {
    if (!(event in ALERT_EVENT_MAP)) continue;
    const type = event as AlertEventType;
    normalized[type] = normalizeAlertPrefs(prefs, (await getDepartmentAlertDefaults(db))[type]);
  }
  await db.query("UPDATE staff SET alert_prefs = $1 WHERE id = $2", [
    JSON.stringify(normalized),
    staffId,
  ]);
  return normalized;
}

/** What one login hears right now: master switch + department defaults + own override. */
export async function resolveStaffAlertPrefs(
  db: Db,
  staff: { id: number },
): Promise<{ masterEnabled: boolean; prefs: AlertPrefsByEvent; override: AlertOverride }> {
  const [defaults, masterEnabled, override] = await Promise.all([
    getDepartmentAlertDefaults(db),
    getAlertsMasterEnabled(db),
    getStaffAlertOverride(db, staff.id),
  ]);
  return {
    masterEnabled,
    prefs: resolveAlertPrefs(defaults, override),
    override,
  };
}

/* --------------------------------------------------------------------- feed */

export type StaffAlertEventRow = {
  id: number;
  event_type: AlertEventType;
  department: string;
  order_id: number | null;
  order_code: string | null;
  channel: string | null;
  customer_name: string | null;
  title: string;
  detail: string | null;
  created_at: string;
  /** The order's status when the feed was read (null when the order is gone). */
  order_status: string | null;
  /** JSON SpokenOrderFacts captured at the hand-off — what the screen reads aloud. */
  speech: string | null;
};

/**
 * Is this alert still waiting for the desk that hears it? An alert is "live"
 * from the moment it is written until the order moves past the stage the alert
 * represents — the counter accepts, the kitchen starts/finishes, the order is
 * completed or cancelled. This is the rule that lets a staff screen keep
 * sounding an order every few seconds until somebody acts on it, instead of
 * ringing once and forgetting it.
 */
export function alertIsAwaitingAction(
  eventType: AlertEventType,
  orderStatus: string | null,
  channel: string | null,
): boolean {
  switch (eventType) {
    case "counter_new_order":
      return orderStatus === "pending_confirm";
    case "kitchen_new_ticket":
      return orderStatus === "confirmed" || orderStatus === "preparing";
    case "delivery_ready":
      return orderStatus === "ready" && channel === "delivery";
    case "collection_ready":
      return orderStatus === "awaiting_collection";
    case "ready_to_serve":
      return orderStatus === "ready" && (channel === "dine_in" || channel === "table");
    default:
      return false;
  }
}

export type AlertOrderRef = {
  id: number;
  code: string;
  channel: string;
  customer_name: string;
  address?: string | null;
  suburb?: string | null;
  postcode?: string | null;
  table_id?: number | null;
  notes?: string | null;
  subtotal_cents?: number;
  total_cents?: number;
  payment_status?: string;
  payment_method?: string;
};

/**
 * The facts of an order, read for the spoken announcement. Failures here are
 * swallowed by the caller: an alert must never fail the order that wrote it.
 */
async function loadSpokenFacts(
  db: Db,
  order: AlertOrderRef,
): Promise<SpokenOrderFacts> {
  const items = await db.query<{
    name: string;
    variant_label: string | null;
    qty: number;
    spice_level: string | null;
    notes: string | null;
  }>(
    `SELECT name, variant_label, qty, spice_level, notes
       FROM order_items WHERE order_id = $1 ORDER BY id`,
    [order.id],
  );
  let tableName: string | null = null;
  if (order.table_id) {
    const table = await db.maybeOne<{ name: string }>(
      "SELECT name FROM dining_tables WHERE id = $1",
      [order.table_id],
    );
    tableName = table?.name ?? null;
  }
  // A delivery announces the street and suburb; a table order names its table;
  // a pickup has nowhere to be delivered to, so it names nothing.
  const location =
    order.channel === "delivery"
      ? [order.address, order.suburb].filter(Boolean).join(", ") || null
      : order.channel === "table"
        ? tableName
        : null;
  return {
    code: order.code,
    channel: order.channel,
    customerName: order.customer_name,
    location,
    tableName,
    subtotalCents: Number(order.subtotal_cents ?? 0),
    totalCents: Number(order.total_cents ?? 0),
    paymentStatus: order.payment_status ?? "unpaid",
    paymentMethod: order.payment_method ?? "counter",
    items: items.map((item) => ({
      name: item.name,
      variantLabel: item.variant_label,
      qty: Number(item.qty),
      spiceLevel: item.spice_level,
      notes: item.notes,
    })),
    notes: order.notes ?? null,
  };
}

/**
 * Record that a ticket has landed on a desk. Called from the order lifecycle
 * at the exact hand-off (lib/orders.ts): created → counter, confirmed →
 * kitchen, ready → delivery / click & collect / counter-to-serve.
 *
 * The row carries the facts the screen reads out loud (`speech`), captured at
 * this moment, so the announcement names the real customer, location, items
 * and payment state without re-reading the order later.
 *
 * Failures are swallowed deliberately: an alert must never fail the order
 * that triggered it (the ticket itself is already committed and the screens
 * refresh on their own). The error is logged so a missing table is visible
 * in the function log rather than silently eating every sound.
 */
export async function recordOrderAlert(
  db: Db,
  eventType: AlertEventType,
  order: AlertOrderRef,
  options: { detail?: string } = {},
): Promise<void> {
  try {
    const meta = ALERT_EVENT_MAP[eventType];
    const channelLabel =
      order.channel === "delivery"
        ? "Delivery"
        : order.channel === "pickup"
          ? "Click & collect"
          : order.channel === "table"
            ? "Table order"
            : "Dine-in";
    const detail =
      eventType === "counter_new_order"
        ? `${channelLabel} order ${order.code} from ${order.customer_name} is waiting to be accepted.`
        : eventType === "kitchen_new_ticket"
          ? `${order.code} (${channelLabel}, ${order.customer_name}) was accepted at the counter and sent to the kitchen.`
          : eventType === "delivery_ready"
            ? `${order.code} is packed. Request a courier from the delivery desk.`
            : eventType === "collection_ready"
              ? `${order.code} is ready for collection at the counter.`
              : `${order.code} is ready to serve to ${order.customer_name}.`;
    const spokenDetail = options.detail?.trim() || detail;
    let speech: string | null;
    try {
      speech = JSON.stringify(await loadSpokenFacts(db, order));
    } catch (error) {
      speech = null;
      console.error("spoken alert facts could not be read", error);
    }
    await db.query(
      `INSERT INTO staff_alert_events (event_type, department, order_id, order_code, channel, customer_name, title, detail, speech)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        eventType,
        meta.department,
        order.id,
        order.code,
        order.channel,
        order.customer_name,
        meta.label,
        spokenDetail,
        speech,
      ],
    );
  } catch (error) {
    console.error("recordOrderAlert failed (order itself is unaffected)", error);
  }
}

/** The ready-moment event for an order, by its channel. */
export function readyAlertForChannel(channel: string): AlertEventType {
  return readyEventForChannel(channel);
}

/** Newest alert id a role may hear — the baseline a screen starts polling from. */
export async function latestAlertId(db: Db, role: Role): Promise<number> {
  const departments = departmentsForRole(role);
  const row = await db.maybeOne<{ id: number | null }>(
    "SELECT MAX(id) AS id FROM staff_alert_events WHERE department = ANY($1::text[])",
    [departments],
  );
  return Number(row?.id ?? 0);
}

/** Alerts after `afterId` for a role's departments, oldest first. */
export async function listAlertsSince(
  db: Db,
  role: Role,
  afterId: number,
  limit = 20,
): Promise<StaffAlertEventRow[]> {
  const departments = departmentsForRole(role);
  return db.query<StaffAlertEventRow>(
    `SELECT a.id, a.event_type, a.department, a.order_id, a.order_code, a.channel,
            a.customer_name, a.title, a.detail, a.created_at, o.status AS order_status,
            a.speech
     FROM staff_alert_events a
     LEFT JOIN orders o ON o.id = a.order_id
     WHERE a.id > $1 AND a.department = ANY($2::text[])
     ORDER BY a.id ASC LIMIT $3`,
    [afterId, departments, limit],
  );
}

/**
 * Alerts for a role's departments whose order is STILL waiting on that desk —
 * the "ringing" set. A screen polls this alongside the incremental feed: while
 * an order is unaccepted (or the kitchen has not acted), its alert stays here
 * and the screen keeps sounding it every few seconds; the moment the order is
 * accepted, bumped or completed it drops out and the sound stops on its own.
 */
export async function listLiveAlerts(
  db: Db,
  role: Role,
  limit = 50,
): Promise<StaffAlertEventRow[]> {
  const departments = departmentsForRole(role);
  return db.query<StaffAlertEventRow>(
    `SELECT a.id, a.event_type, a.department, a.order_id, a.order_code, a.channel,
            a.customer_name, a.title, a.detail, a.created_at, o.status AS order_status,
            a.speech
     FROM staff_alert_events a
     LEFT JOIN orders o ON o.id = a.order_id
     WHERE a.department = ANY($1::text[])
       AND (
         (a.event_type = 'counter_new_order' AND o.status = 'pending_confirm')
         OR (a.event_type = 'kitchen_new_ticket' AND o.status IN ('confirmed','preparing'))
         OR (a.event_type = 'delivery_ready' AND o.status = 'ready' AND a.channel = 'delivery')
         OR (a.event_type = 'collection_ready' AND o.status = 'awaiting_collection')
         OR (a.event_type = 'ready_to_serve' AND o.status = 'ready' AND a.channel IN ('dine_in','table'))
       )
     ORDER BY a.id ASC
     LIMIT $2`,
    [departments, limit],
  );
}

export type StaffAlertListRow = StaffAlertRow & { override: AlertOverride };

/** Every login with its stored override, for Master alert setup. */
export async function listStaffAlertRows(db: Db): Promise<StaffAlertListRow[]> {
  const rows = await db.query<StaffAlertRow>(
    `SELECT id, name, email, role, active, alert_prefs FROM staff
     ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, role, name`,
  );
  return rows.map((row) => ({ ...row, override: parseAlertOverride(row.alert_prefs) }));
}

export type { AlertPrefs };
