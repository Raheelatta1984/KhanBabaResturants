import { requireRole } from "@/lib/auth/guard";
import { getDb } from "@/lib/db";
import {
  getAlertsMasterEnabled,
  getDepartmentAlertDefaults,
  listStaffAlertRows,
} from "@/lib/alerts-store";
import { AlertAdmin } from "@/components/portal/AlertAdmin";
import { Icon } from "@/components/Icon";

export const dynamic = "force-dynamic";

export const metadata = { title: "Master alert setup" };

/**
 * Master alert setup — the one place an administrator chooses the sound each
 * desk hears. Managers may look (read-only); counter and kitchen logins
 * cannot change their sound at all: their screens play what is set here,
 * per department and per login. The server enforces it again in
 * POST /api/ops/alerts (administrator only), so this is not just hidden UI.
 */
export default async function AdminAlertsPage() {
  const session = await requireRole(["admin", "manager"]);
  const db = await getDb();
  const [defaults, masterEnabled, staff] = await Promise.all([
    getDepartmentAlertDefaults(db),
    getAlertsMasterEnabled(db),
    listStaffAlertRows(db),
  ]);
  const isAdmin = session.role === "admin";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Master alert setup</h1>
          <p>
            The sound a desk hears when work lands on it: a bell at the counter
            for a new order, urgent beeps in the kitchen when the counter
            forwards a ticket, a chime at the delivery desk when a courier run
            is packed, and a soft chime for click &amp; collect. Every alert is
            set per department and per type of request — and, if needed, per
            individual staff login below.
          </p>
        </div>
      </div>

      <div className="notice" style={{ marginBottom: 18 }}>
        <Icon name="bell" size={15} />
        <span>
          <strong>Administrator-only by design.</strong> Counter and kitchen
          staff cannot change their alert sound — their screens play (and can
          preview) what is set here. {isAdmin ? "" : "Ask an administrator to change it."}
        </span>
      </div>

      <AlertAdmin
        isAdmin={isAdmin}
        masterEnabled={masterEnabled}
        defaults={defaults}
        staff={staff}
      />
    </>
  );
}
