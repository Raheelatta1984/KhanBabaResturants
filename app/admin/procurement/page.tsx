import { getDb } from "@/lib/db";
import { money } from "@/lib/money";
import { formatDateTime } from "@/lib/time";
import { Icon } from "@/components/Icon";
import { ActionForm } from "@/components/portal/ActionForm";
import { OpsButton } from "@/components/portal/OpsButton";
import { PurchaseOrderBuilder } from "@/components/portal/PurchaseOrderBuilder";
import { StockCountForm } from "@/components/portal/StockCountForm";
import {
  listPurchaseOrders,
  listVendorItems,
  listVendorPayments,
  listVendors,
  materialMovements,
  procurementSummary,
  purchaseSuggestions,
  stockOnHand,
  vendorBalances,
} from "@/lib/procurement";

export const dynamic = "force-dynamic";

/**
 * Procurement — the buying side of the kitchen.
 *
 * Three sub-sections, as asked for: vendor management, vendor payment
 * management, and the raw-material master with the purchase suggestions that
 * fall out of stock on hand. The counter and the kitchen get the same
 * suggestion list (and can raise the order) on their own portals.
 */
export default async function AdminProcurementPage() {
  const db = await getDb();
  const [stock, suggestions, vendors, vendorItems, orders, payments, balances, movements, summary] =
    await Promise.all([
      stockOnHand(db),
      purchaseSuggestions(db),
      listVendors(db),
      listVendorItems(db),
      listPurchaseOrders(db),
      listVendorPayments(db),
      vendorBalances(db),
      materialMovements(db, { limit: 40 }),
      procurementSummary(db),
    ]);

  const vendorOptions = vendors
    .filter((vendor) => vendor.active)
    .map((vendor) => ({ value: String(vendor.id), label: vendor.name }));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Procurement</h1>
          <p>
            Raw materials, what is on hand in weight and in packs, who we buy
            from, what we owe them, and the purchase orders raised from the
            suggestion list.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <span className="badge badge-amber">
            {summary.suggestions} to order · {money(summary.estimated_cents)}
          </span>
          <span className="badge">{stock.filter((s) => s.low).length} low stock</span>
          <span className="badge">{summary.openOrders} open order(s)</span>
        </div>
      </div>

      <nav className="sub-nav" style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        <a className="btn btn-ghost btn-sm" href="#purchase-suggestions">
          Purchase suggestions
        </a>
        <a className="btn btn-ghost btn-sm" href="#raw-materials">
          Raw material master
        </a>
        <a className="btn btn-ghost btn-sm" href="#stock-on-hand">
          Stock on hand
        </a>
        <a className="btn btn-ghost btn-sm" href="#purchase-orders">
          Purchase orders
        </a>
        <a className="btn btn-ghost btn-sm" href="#vendor-management">
          Vendor management
        </a>
        <a className="btn btn-ghost btn-sm" href="#vendor-payments">
          Vendor payment management
        </a>
      </nav>

      {/* ---------------------------------------------------- suggestions */}
      <section id="purchase-suggestions" className="panel">
        <div className="panel-head">
          <div>
            <h3>
              <Icon name="flame" size={16} /> Purchase suggestions
            </h3>
            <span className="tiny muted">
              Every material at or below its reorder level, or that a dish ran
              short of this week. The counter and the kitchen see this same list
              and can raise the order.
            </span>
          </div>
          <span className="badge badge-amber">{suggestions.length}</span>
        </div>

        {suggestions.length === 0 ? (
          <p className="small muted">
            Everything is above its reorder level. Nothing to buy today.
          </p>
        ) : (
          <PurchaseOrderBuilder
            suggestions={suggestions.map((s) => ({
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
            }))}
            vendors={vendorOptions}
          />
        )}
      </section>

      {/* ------------------------------------------------------ stock on hand */}
      <section id="stock-on-hand" className="panel" style={{ marginTop: 18 }}>
        <div className="panel-head">
          <div>
            <h3>
              <Icon name="box" size={16} /> Stock on hand
            </h3>
            <span className="tiny muted">
              Both ways at once — total on hand in weight or volume, and the same
              quantity counted in purchase packs.
            </span>
          </div>
          <span className="badge">{stock.length} materials</span>
        </div>
        <div className="table-wrap" style={{ maxHeight: 520, overflowY: "auto" }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Raw material</th>
                <th>Category</th>
                <th>On hand (weight / volume)</th>
                <th>On hand (packs)</th>
                <th>Reorder at</th>
                <th>Primary vendor</th>
                <th>Count</th>
              </tr>
            </thead>
            <tbody>
              {stock.map((row) => (
                <tr key={row.id} style={row.low ? { background: "var(--red-soft)" } : undefined}>
                  <td>
                    <b className="small">{row.name}</b>
                    <div className="tiny muted">
                      {row.restaurant_plu ? `PLU ${row.restaurant_plu}` : row.sku ?? "—"}
                      {row.restaurant_description ? ` · ${row.restaurant_description}` : ""}
                    </div>
                  </td>
                  <td className="tiny">{row.category ?? "—"}</td>
                  <td>
                    <b className="small">{row.quantity_label}</b>
                    {row.low ? (
                      <div className="tiny" style={{ color: "var(--red)" }}>
                        Low — {row.cover_percent}% of reorder level
                      </div>
                    ) : null}
                  </td>
                  <td className="small">{row.pack_label}</td>
                  <td className="tiny">
                    {row.reorder_level} {row.unit}
                  </td>
                  <td className="tiny">{row.primary_vendor_name ?? "—"}</td>
                  <td>
                    <StockCountForm materialId={row.id} unit={row.unit} current={row.stock_qty} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ------------------------------------------------------ raw materials */}
      <section id="raw-materials" className="panel" style={{ marginTop: 18 }}>
        <div className="panel-head">
          <div>
            <h3>
              <Icon name="layers" size={16} /> Raw material master
            </h3>
            <span className="tiny muted">
              One row per raw material — onion, garlic, paste, cutlery, spices,
              milk — with our PLU and description beside the vendor&apos;s.
            </span>
          </div>
        </div>
        <div className="table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Material</th>
                <th>Restaurant PLU</th>
                <th>Restaurant description</th>
                <th>Vendor PLU</th>
                <th>Vendor barcode</th>
                <th>Vendor description</th>
                <th>Pack</th>
              </tr>
            </thead>
            <tbody>
              {stock.map((row) => {
                const item = vendorItems.find((vi) => vi.material_id === row.id && vi.is_primary)
                  ?? vendorItems.find((vi) => vi.material_id === row.id);
                return (
                  <tr key={row.id}>
                    <td>
                      <b className="small">{row.name}</b>
                      <div className="tiny muted">
                        {row.sku ?? "—"} · {row.unit}
                      </div>
                    </td>
                    <td className="tiny">{row.restaurant_plu ?? "—"}</td>
                    <td className="tiny">{row.restaurant_description ?? "—"}</td>
                    <td className="tiny">{item?.vendor_plu ?? "—"}</td>
                    <td className="tiny">{item?.vendor_barcode ?? "—"}</td>
                    <td className="tiny">{item?.vendor_description ?? "—"}</td>
                    <td className="tiny">
                      {row.pack_qty} {row.unit} {row.pack_unit ? row.pack_unit : "pack"} ·{" "}
                      {money(row.pack_cost_cents)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="grid grid-2" style={{ marginTop: 18, alignItems: "start" }}>
          <div>
            <h4 style={{ fontSize: "1rem", marginBottom: 10 }}>Add a raw material</h4>
            <ActionForm
              endpoint="/api/ops/procurement"
              action="material"
              submitLabel="Add raw material"
              fields={[
                { name: "name", label: "Material name", placeholder: "Onions", full: true },
                { name: "category", label: "Category", placeholder: "Produce" },
                { name: "restaurantPlu", label: "Restaurant PLU", placeholder: "KB-ONI-01" },
                { name: "restaurantDescription", label: "Restaurant description", placeholder: "Brown onions, 2 kg bag" },
                { name: "sku", label: "Internal SKU", placeholder: "MAT-ONI" },
                { name: "unit", label: "Stock unit", placeholder: "kg", defaultValue: "kg" },
                { name: "packUnit", label: "Pack name", placeholder: "bag", defaultValue: "bag" },
                { name: "packQty", label: "Weight / volume per pack", type: "number", defaultValue: 1, suffix: "in the stock unit" },
                { name: "packCost", label: "Cost per pack", type: "number", defaultValue: 0, suffix: "dollars" },
                { name: "stockQty", label: "Opening stock", type: "number", defaultValue: 0, suffix: "in the stock unit" },
                { name: "reorderLevel", label: "Reorder level", type: "number", defaultValue: 0, suffix: "in the stock unit" },
                { name: "supplier", label: "Supplier (free text)", placeholder: "ABC Poultry" },
                { name: "primaryVendorId", label: "Primary vendor", type: "select", options: [{ value: "", label: "— none —" }, ...vendorOptions] },
              ]}
            />
          </div>
          <div>
            <h4 style={{ fontSize: "1rem", marginBottom: 10 }}>Record a delivery</h4>
            <ActionForm
              endpoint="/api/ops/procurement"
              action="receive-stock"
              submitLabel="Add to stock"
              fields={[
                {
                  name: "materialId",
                  label: "Material",
                  type: "select",
                  options: stock.map((row) => ({ value: String(row.id), label: `${row.name} (${row.quantity_label})` })),
                },
                { name: "qty", label: "Quantity received", type: "number", defaultValue: 0, suffix: "in the stock unit" },
                { name: "note", label: "Note", placeholder: "Delivered by ABC Poultry", full: true },
              ]}
            />
            <h4 style={{ fontSize: "1rem", margin: "16px 0 10px" }}>Recent stock movements</h4>
            <div className="table-wrap" style={{ maxHeight: 240, overflowY: "auto" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Material</th>
                    <th>Δ</th>
                    <th>Why</th>
                    <th>After</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((row) => (
                    <tr key={row.id}>
                      <td className="tiny">{row.material_name}</td>
                      <td className="tiny" style={{ color: row.delta < 0 ? "var(--red)" : "var(--green)" }}>
                        {row.delta > 0 ? "+" : ""}
                        {Number(row.delta).toFixed(3)}
                      </td>
                      <td className="tiny">{row.reason}</td>
                      <td className="tiny">
                        {row.stock_after !== null ? `${Number(row.stock_after).toFixed(3)} ${row.unit}` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------- purchase orders */}
      <section id="purchase-orders" className="panel" style={{ marginTop: 18 }}>
        <div className="panel-head">
          <div>
            <h3>
              <Icon name="bag" size={16} /> Purchase orders
            </h3>
            <span className="tiny muted">
              Raised from the suggestion above. Receiving an order puts every
              line back into stock.
            </span>
          </div>
        </div>
        {orders.length === 0 ? (
          <p className="small muted">No purchase orders yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Vendor</th>
                  <th>Status</th>
                  <th>Lines</th>
                  <th>Total</th>
                  <th>Paid</th>
                  <th>Raised</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.id}>
                    <td>
                      <b className="small">{order.reference}</b>
                      <div className="tiny muted">by {order.created_by}</div>
                    </td>
                    <td className="small">{order.vendor_name}</td>
                    <td>
                      <span
                        className={`badge ${
                          order.status === "received"
                            ? "badge-green"
                            : order.status === "cancelled"
                              ? ""
                              : "badge-amber"
                        }`}
                      >
                        {order.status}
                      </span>
                    </td>
                    <td className="tiny">{order.line_count}</td>
                    <td className="small">{money(order.total_cents)}</td>
                    <td className="tiny">
                      {money(order.paid_cents)}
                      {order.total_cents - order.paid_cents > 0 ? (
                        <div style={{ color: "var(--red)" }}>
                          {money(order.total_cents - order.paid_cents)} owing
                        </div>
                      ) : null}
                    </td>
                    <td className="tiny">{formatDateTime(order.created_at)}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      {order.status === "draft" ? (
                        <OpsButton
                          endpoint="/api/ops/procurement"
                          payload={{ action: "order-status", purchaseOrderId: order.id, status: "sent" }}
                          className="btn btn-outline btn-sm"
                          successMessage="Marked sent"
                        >
                          Mark sent
                        </OpsButton>
                      ) : null}
                      {order.status === "draft" || order.status === "sent" ? (
                        <OpsButton
                          endpoint="/api/ops/procurement"
                          payload={{ action: "receive-order", purchaseOrderId: order.id, factor: 1 }}
                          className="btn btn-primary btn-sm"
                          confirmMessage={`Book in ${order.reference} and add every line to stock?`}
                          successMessage="Received into stock"
                        >
                          Receive
                        </OpsButton>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* -------------------------------------------------- vendor management */}
      <section id="vendor-management" className="panel" style={{ marginTop: 18 }}>
        <div className="panel-head">
          <div>
            <h3>
              <Icon name="truck" size={16} /> Vendor management
            </h3>
            <span className="tiny muted">
              Who we buy from, what they call each item and which vendor is the
              primary source for it — ABC Poultry is the primary for chicken.
            </span>
          </div>
          <span className="badge">{vendors.length} vendor(s)</span>
        </div>

        {vendors.length === 0 ? (
          <p className="small muted">No vendors yet — add the first one below.</p>
        ) : (
          <div className="table-wrap" style={{ maxHeight: 360, overflowY: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Vendor</th>
                  <th>Contact</th>
                  <th>ABN</th>
                  <th>Terms</th>
                  <th>Items</th>
                  <th>Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {vendors.map((vendor) => {
                  const balance = balances.find((b) => b.vendor_id === vendor.id);
                  const items = vendorItems.filter((vi) => vi.vendor_id === vendor.id);
                  return (
                    <tr key={vendor.id}>
                      <td>
                        <b className="small">{vendor.name}</b>
                        <div className="tiny muted">
                          {vendor.suburb ?? ""} {vendor.postcode ?? ""}
                          {vendor.active ? "" : " · inactive"}
                        </div>
                      </td>
                      <td className="tiny">
                        {vendor.contact_name ?? "—"}
                        <div className="muted">{vendor.phone ?? vendor.email ?? ""}</div>
                      </td>
                      <td className="tiny">{vendor.abn ?? "—"}</td>
                      <td className="tiny">{vendor.payment_terms ?? "—"}</td>
                      <td className="tiny">
                        {items.length === 0 ? (
                          "—"
                        ) : (
                          items.map((item) => (
                            <div key={item.id}>
                              {item.material_name}
                              {item.is_primary ? (
                                <span className="badge badge-green" style={{ marginLeft: 4 }}>
                                  primary
                                </span>
                              ) : null}
                              <span className="muted">
                                {" "}
                                {item.pack_qty} {item.material_unit} · {money(item.pack_cost_cents)}
                              </span>
                            </div>
                          ))
                        )}
                      </td>
                      <td className="tiny">
                        {balance ? (
                          <>
                            <b>{money(balance.outstanding_cents)}</b>
                            <div className="muted">of {money(balance.ordered_cents)} ordered</div>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="grid grid-2" style={{ marginTop: 18, alignItems: "start" }}>
          <div>
            <h4 style={{ fontSize: "1rem", marginBottom: 10 }}>Add a vendor</h4>
            <ActionForm
              endpoint="/api/ops/procurement"
              action="vendor"
              submitLabel="Add vendor"
              fields={[
                { name: "name", label: "Vendor name", placeholder: "ABC Poultry", full: true },
                { name: "contactName", label: "Contact", placeholder: "Ali" },
                { name: "phone", label: "Phone", placeholder: "02 9000 0000" },
                { name: "email", label: "Email", placeholder: "orders@abcpoultry.com.au", type: "email" },
                { name: "abn", label: "ABN" },
                { name: "address", label: "Address", full: true },
                { name: "suburb", label: "Suburb" },
                { name: "postcode", label: "Postcode" },
                { name: "paymentTerms", label: "Payment terms", placeholder: "7 days" },
                { name: "bankName", label: "Bank" },
                { name: "bankBsb", label: "BSB" },
                { name: "bankAccount", label: "Account" },
                { name: "notes", label: "Notes", type: "textarea", full: true },
              ]}
            />
          </div>
          <div>
            <h4 style={{ fontSize: "1rem", marginBottom: 10 }}>Link a vendor to a material</h4>
            <ActionForm
              endpoint="/api/ops/procurement"
              action="link-vendor-item"
              submitLabel="Save vendor item"
              fields={[
                { name: "vendorId", label: "Vendor", type: "select", options: vendorOptions },
                {
                  name: "materialId",
                  label: "Material",
                  type: "select",
                  options: stock.map((row) => ({ value: String(row.id), label: row.name })),
                },
                { name: "vendorPlu", label: "Vendor PLU", placeholder: "ABC-CHK-01" },
                { name: "vendorBarcode", label: "Vendor barcode", placeholder: "9312345678901" },
                { name: "vendorDescription", label: "Vendor description", placeholder: "Chicken, whole, fresh 2 kg", full: true },
                { name: "packQty", label: "Vendor pack size", type: "number", defaultValue: 1, suffix: "in the material unit" },
                { name: "packCost", label: "Vendor pack cost", type: "number", defaultValue: 0, suffix: "dollars" },
                { name: "moq", label: "Minimum order", type: "number", defaultValue: 1, suffix: "packs" },
                { name: "isPrimary", label: "Primary vendor for this material", type: "checkbox", full: true },
                { name: "leadDays", label: "Lead time", type: "number", defaultValue: 1, suffix: "days" },
              ]}
            />
          </div>
        </div>
      </section>

      {/* -------------------------------------------------- vendor payments */}
      <section id="vendor-payments" className="panel" style={{ marginTop: 18 }}>
        <div className="panel-head">
          <div>
            <h3>
              <Icon name="cash" size={16} /> Vendor payment management
            </h3>
            <span className="tiny muted">
              What each vendor is owed, what has been paid, and against which
              order.
            </span>
          </div>
        </div>

        {balances.length > 0 ? (
          <div className="table-wrap" style={{ marginBottom: 16 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Vendor</th>
                  <th>Ordered</th>
                  <th>Paid</th>
                  <th>Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {balances.map((row) => (
                  <tr key={row.vendor_id}>
                    <td className="small">{row.vendor_name}</td>
                    <td className="small">{money(row.ordered_cents)}</td>
                    <td className="small">{money(row.paid_cents)}</td>
                    <td className="small" style={{ color: row.outstanding_cents > 0 ? "var(--red)" : undefined }}>
                      {money(row.outstanding_cents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        <div className="grid grid-2" style={{ alignItems: "start" }}>
          <div>
            <h4 style={{ fontSize: "1rem", marginBottom: 10 }}>Record a payment</h4>
            <ActionForm
              endpoint="/api/ops/procurement"
              action="vendor-payment"
              submitLabel="Record payment"
              fields={[
                { name: "vendorId", label: "Vendor", type: "select", options: vendorOptions },
                {
                  name: "purchaseOrderId",
                  label: "Against purchase order",
                  type: "select",
                  options: [
                    { value: "", label: "— on account —" },
                    ...orders
                      .filter((order) => order.status !== "cancelled")
                      .map((order) => ({
                        value: String(order.id),
                        label: `${order.reference} · ${money(order.total_cents - order.paid_cents)} owing`,
                      })),
                  ],
                },
                { name: "paymentAmount", label: "Amount", type: "number", defaultValue: 0, suffix: "dollars" },
                {
                  name: "method",
                  label: "Method",
                  type: "select",
                  options: [
                    { value: "bank", label: "Bank transfer" },
                    { value: "card", label: "Card" },
                    { value: "cash", label: "Cash" },
                    { value: "payid", label: "PayID" },
                    { value: "cheque", label: "Cheque" },
                  ],
                },
                { name: "reference", label: "Reference", placeholder: "EFT 88213" },
                { name: "note", label: "Note", type: "textarea", full: true },
              ]}
            />
          </div>
          <div>
            <h4 style={{ fontSize: "1rem", marginBottom: 10 }}>Payments</h4>
            {payments.length === 0 ? (
              <p className="small muted">No payments recorded yet.</p>
            ) : (
              <div className="table-wrap" style={{ maxHeight: 300, overflowY: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Paid</th>
                      <th>Vendor</th>
                      <th>Order</th>
                      <th>Method</th>
                      <th>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((payment) => (
                      <tr key={payment.id}>
                        <td className="tiny">{payment.paid_at}</td>
                        <td className="small">{payment.vendor_name}</td>
                        <td className="tiny">{payment.po_reference ?? "—"}</td>
                        <td className="tiny">{payment.method}</td>
                        <td className="small">{money(payment.amount_cents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
