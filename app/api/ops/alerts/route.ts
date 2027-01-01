import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getApiSession } from "@/lib/auth/api";
import {
  AlertError,
  latestAlertId,
  listAlertsSince,
  listLiveAlerts,
  resolveStaffAlertPrefs,
  setAlertsMasterEnabled,
  setDepartmentAlertDefaults,
  setStaffAlertOverride,
  getDepartmentAlertDefaults,
} from "@/lib/alerts-store";
import { ALERT_EVENT_MAP, type AlertOverride } from "@/lib/alerts";
import type { Role } from "@/lib/auth/core";
import { withActionLog } from "@/lib/ops/actions";

export const dynamic = "force-dynamic";

const ALL_ROLES: Role[] = ["admin", "manager", "counter", "kitchen", "delivery"];

/**
 * GET — the staff alert feed. Every signed-in staff screen polls this (see
 * StaffAlertWatcher in PortalNav) for alerts on ITS departments plus its own
 * resolved sound choices, so an administrator's change in Master alert setup
 * takes effect on already-open kitchen/counter screens within seconds.
 *
 * `?baseline=1` is the first poll on a fresh screen: it returns where the
 * feed currently is and shows no NEW alerts, so opening the kitchen
 * mid-service does not replay the day's banners. (The cursor itself may
 * legitimately be 0 on a quiet day — the first alert ever recorded has id 1 —
 * so baseline is its own flag, never inferred from the cursor.)
 *
 * `live` is different: it is every alert for this login's departments whose
 * order is still waiting on that desk. It is returned on every poll (baseline
 * included) and is what lets a screen keep sounding an unaccepted order every
 * few seconds until the counter accepts it or somebody opens it.
 *
 * This route is read-only for staff. There is deliberately no way for a
 * counter or kitchen login to change its sound here — writes are POST below
 * and administrator-only.
 */
export async function GET(request: Request) {
  const session = await getApiSession(ALL_ROLES);
  if (!session)
    return NextResponse.json({ error: "Sign in to continue" }, { status: 401 });
  const db = await getDb();
  const url = new URL(request.url);
  const afterIdRaw = Number(url.searchParams.get("afterId") ?? "0");
  const afterId = Number.isInteger(afterIdRaw) && afterIdRaw > 0 ? afterIdRaw : 0;
  const [{ masterEnabled, prefs }, latestId, live] = await Promise.all([
    resolveStaffAlertPrefs(db, session),
    latestAlertId(db, session.role),
    listLiveAlerts(db, session.role),
  ]);
  const baseline = url.searchParams.get("baseline") === "1";
  const alerts = baseline ? [] : await listAlertsSince(db, session.role, afterId, 20);
  return NextResponse.json({
    ok: true,
    alerts,
    live,
    latestId,
    masterEnabled,
    prefs,
  });
}

type Body = {
  action?: string;
  event?: string;
  prefs?: unknown;
  override?: AlertOverride | null;
  staffId?: number;
  enabled?: boolean;
};

/**
 * POST — Master alert setup. ADMINISTRATOR ONLY.
 *
 * assertCanManageAlerts in lib/alerts-store.ts is the gate for every action
 * below: a manager, counter, kitchen or delivery session gets a 403 naming
 * the rule, and the attempt is written to the action log as denied. Staff
 * screens can preview/play their configured sound after a tap, but the
 * choice itself is master data owned by the administrator.
 */
async function post(request: Request) {
  const session = await getApiSession(ALL_ROLES);
  if (!session)
    return NextResponse.json({ error: "Sign in to continue" }, { status: 401 });

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const db = await getDb();
  try {
    switch (body.action) {
      case "set_department": {
        // One event type (from its card) or the whole map. Saving one merges
        // over the current defaults so cards can save independently.
        let prefsByEvent: unknown = body.prefs;
        if (body.event) {
          if (!(body.event in ALERT_EVENT_MAP)) {
            throw new AlertError(`Unknown alert type: ${body.event}`);
          }
          const current = await getDepartmentAlertDefaults(db);
          prefsByEvent = {
            ...current,
            [body.event]: body.prefs ?? {},
          };
        }
        const saved = await setDepartmentAlertDefaults(db, session, prefsByEvent);
        return NextResponse.json({ ok: true, prefs: saved });
      }
      case "set_staff": {
        const staffId = Number(body.staffId);
        if (!Number.isInteger(staffId) || staffId <= 0) {
          throw new AlertError("Choose the staff login to update");
        }
        const override =
          body.override === null || body.override === undefined
            ? null
            : (body.override as AlertOverride);
        const saved = await setStaffAlertOverride(db, session, staffId, override);
        return NextResponse.json({ ok: true, staffId, override: saved });
      }
      case "set_master": {
        const enabled = await setAlertsMasterEnabled(db, session, Boolean(body.enabled));
        return NextResponse.json({ ok: true, masterEnabled: enabled });
      }
      default:
        throw new AlertError("Unknown alert action");
    }
  } catch (error) {
    if (error instanceof AlertError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("alert settings failed", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Could not save alert settings",
      },
      { status: 500 },
    );
  }
}

/** Every change (and every denied attempt by non-admin staff) is action-logged. */
export const POST = withActionLog("alerts", post, { fallback: "update" });
