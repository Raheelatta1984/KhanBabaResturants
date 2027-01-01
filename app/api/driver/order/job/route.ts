import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getDriverCredential } from "@/lib/driver-credentials";
import { getDriver, trackingSnapshot } from "@/lib/drivers";
import { money } from "@/lib/money";

export const dynamic = "force-dynamic";

/**
 * GET /api/driver/order/job?credentialId=…
 *
 * The driver portal polls this so an order assigned while the driver is
 * signed in appears on its own — with the same summary and map the portal
 * renders on load. No write, no state: the answer is "the newest job for this
 * driver that is still live, or null".
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const credentialId = Number(url.searchParams.get("credentialId"));
  if (!Number.isInteger(credentialId) || credentialId <= 0) {
    return NextResponse.json({ error: "Credential is required" }, { status: 400 });
  }
  const db = await getDb();
  const credential = await getDriverCredential(db, credentialId);
  if (!credential) {
    return NextResponse.json({ error: "Credential not found" }, { status: 404 });
  }
  const driver = await getDriver(db, credential.driver_id);
  if (!driver || driver.status !== "approved") {
    return NextResponse.json({ error: "Driver not found" }, { status: 404 });
  }

  const job = await db.maybeOne<{
    id: number;
    order_id: number;
    status: string;
    customer_fee_cents: number;
  }>(
    `SELECT * FROM delivery_jobs WHERE driver_id = $1
       AND status IN ('requested','accepted','pickup','dropoff','delivered')
     ORDER BY id DESC LIMIT 1`,
    [driver.id],
  );
  const order = job
    ? await db.maybeOne<{
        id: number;
        code: string;
        address: string | null;
        suburb: string | null;
        postcode: string | null;
        delivery_lat: number | null;
        delivery_lng: number | null;
        delivery_fee_cents: number;
        dispatched_at: string | null;
        status: string;
      }>("SELECT * FROM orders WHERE id = $1", [job.order_id])
    : null;
  const tracking = order
    ? await trackingSnapshot(db, {
        id: order.id,
        code: order.code,
        address: order.address,
        suburb: order.suburb,
        postcode: order.postcode,
        delivery_lat: order.delivery_lat,
        delivery_lng: order.delivery_lng,
        dispatched_at: order.dispatched_at,
        status: order.status,
      })
    : null;

  return NextResponse.json({
    ok: true,
    job:
      job && order && tracking
        ? {
            id: job.id,
            orderCode: order.code,
            address: order.address,
            suburb: order.suburb,
            postcode: order.postcode,
            status: job.status,
            tracking,
            summary: {
              amount: money(job.customer_fee_cents ?? order.delivery_fee_cents ?? 0),
              location: {
                address: order.address,
                suburb: order.suburb,
                postcode: order.postcode,
                lat: order.delivery_lat,
                lng: order.delivery_lng,
              },
              totalKm: tracking.distanceKm,
              estimatedTimeMinutes: tracking.etaMinutes,
            },
          }
        : null,
  });
}
