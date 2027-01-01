import Link from "next/link";
import { getDb } from "@/lib/db";
import { money } from "@/lib/money";
import { Icon } from "@/components/Icon";
import { PurchaseOrderBuilder, type BuilderSuggestion } from "@/components/portal/PurchaseOrderBuilder";
import { canRaisePurchaseOrder, purchaseSuggestions } from "@/lib/procurement";

/**
 * The purchase suggestion list as the counter and the kitchen see it.
 *
 * The brief is explicit that the list is not an administrator's report: the
 * chief who just ran out of onions and the cashier who took the delivery both
 * need to see it, and either of them can raise the order from here. The full
 * console — masters, vendors, payments — stays under Procurement in admin.
 */
export async function PurchaseSuggestionsPanel({ role }: { role: string }) {
  const db = await getDb();
  const [suggestions, allowed] = await Promise.all([
    purchaseSuggestions(db, { limit: 12 }),
    canRaisePurchaseOrder(db, role),
  ]);
  if (suggestions.length === 0) return null;

  const estimated = suggestions.reduce((sum, s) => sum + s.estimated_cost_cents, 0);
  const builder: BuilderSuggestion[] = suggestions.map((s) => ({
    materialId: s.material.id,
    name: s.material.name,
    unit: s.material.unit,
    packQty: Number(s.vendor_item?.pack_qty ?? s.material.pack_qty),
    packCostCents: Number(s.vendor_item?.pack_cost_cents ?? s.material.pack_cost_cents),
    suggestedPacks: s.suggested_packs,
    vendorId: s.vendor?.id ?? null,
    vendorName: s.vendor?.name ?? null,
    vendorPlu: s.vendor_item?.vendor_plu ?? null,
    vendorBarcode: s.vendor_item?.vendor_barcode ?? null,
    description: s.material.restaurant_description ?? s.material.name,
    reason: s.reason,
    onHand: s.material.stock_qty,
  }));
  const vendorIds = [...new Set(builder.map((b) => b.vendorId).filter((id): id is number => Boolean(id)))];
  const vendors = vendorIds.length
    ? await db.query<{ id: number; name: string }>(
        `SELECT id, name FROM vendors WHERE active AND id = ANY($1::int[]) ORDER BY name`,
        [vendorIds],
      )
    : [];
  const vendorOptions = vendors.map((vendor) => ({ value: String(vendor.id), label: vendor.name }));

  return (
    <section className="panel" style={{ marginTop: 18 }}>
      <div className="panel-head">
        <div>
          <h3>
            <Icon name="truck" size={16} /> Purchase suggestions
          </h3>
          <span className="tiny muted">
            Raw materials at or below their reorder level. Tick what to buy and
            raise the order — the vendor is the primary source for that item.
          </span>
        </div>
        <span className="badge badge-amber">
          {suggestions.length} · {money(estimated)}
        </span>
      </div>

      {allowed ? (
        <PurchaseOrderBuilder suggestions={builder} vendors={vendorOptions} />
      ) : (
        <>
          <p className="small muted">
            Purchase orders are set to administrators only. See the list below and
            ask an administrator to raise it.
          </p>
          <ul className="small" style={{ margin: "8px 0 0 18px" }}>
            {builder.map((line) => (
              <li key={line.materialId}>
                <b>{line.name}</b> — {line.reason} · suggested {line.suggestedPacks} ×{" "}
                {line.packQty} {line.unit}
                {line.vendorName ? ` from ${line.vendorName}` : ""}
              </li>
            ))}
          </ul>
        </>
      )}

      <p className="tiny muted" style={{ marginTop: 10 }}>
        Stock on hand, vendors and payments live in{" "}
        <Link href="/admin/procurement" style={{ color: "var(--blue)" }}>
          Procurement
        </Link>
        .
      </p>
    </section>
  );
}
