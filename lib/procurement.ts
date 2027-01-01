/**
 * Procurement — raw materials, stock on hand, vendors and purchase orders.
 *
 * The production ledger (`lib/production.ts`) answers "what did this dish
 * cost". This module answers the questions a kitchen actually asks before it
 * can cook:
 *
 *   - how much do we have, in weight/volume AND in packs?   (stockOnHand)
 *   - what do we need to buy?                               (purchaseSuggestions)
 *   - who is the primary vendor for it?                     (vendorForMaterial)
 *   - raise a purchase order from the suggestion            (createPurchaseOrder)
 *   - record what we paid the vendor                        (recordVendorPayment)
 *
 * Everything is in the material's own base unit (kg, L, packet, each) — the
 * one unit materials.stock_qty has always been in — so nothing about the
 * existing costing changes. A dish that uses 100 g of salt reduces stock by
 * 0.1 kg and writes a movement row; that is the whole of the inventory story.
 */
import type { Db } from "./db";
import { getSettings, setSetting, settingValue } from "./settings";
import { money } from "./money";

export class ProcurementError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------------------------------------------ stock */

export type StockOnHandRow = {
  id: number;
  name: string;
  sku: string | null;
  restaurant_plu: string | null;
  restaurant_description: string | null;
  category: string | null;
  unit: string;
  pack_unit: string | null;
  pack_qty: number;
  pack_cost_cents: number;
  /** Total on hand, in the material's base unit (kg / L / packet / each). */
  stock_qty: number;
  reorder_level: number;
  supplier: string | null;
  primary_vendor_id: number | null;
  primary_vendor_name: string | null;
  vendor_plu: string | null;
  vendor_barcode: string | null;
  vendor_description: string | null;
  stock_counted_at: string | null;
};

export type StockOnHand = StockOnHandRow & {
  /** How many purchase packs that works out at ("5 packets of 500 g"). */
  pack_count: number;
  /** Total as the kitchen says it: "2.5 kg", "12 L", "5 packets". */
  quantity_label: string;
  pack_label: string;
  /** Percentage of the reorder level remaining, 0–100 (capped). */
  cover_percent: number;
  low: boolean;
};

function packName(row: { pack_unit: string | null; unit: string }): string {
  if (row.pack_unit) return row.pack_unit;
  if (row.unit === "kg") return "bag";
  if (row.unit === "L") return "bottle";
  return "pack";
}

function fmtQty(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return Number.isInteger(rounded) ? `${rounded}` : `${rounded}`;
}

export function describeStock(row: StockOnHandRow): StockOnHand {
  const perPack = Number(row.pack_qty) > 0 ? Number(row.pack_qty) : 1;
  const packCount = Number((Number(row.stock_qty) / perPack).toFixed(2));
  const reorder = Number(row.reorder_level) || 0;
  const cover = reorder > 0 ? Math.min(100, Math.round((Number(row.stock_qty) / reorder) * 100)) : 100;
  return {
    ...row,
    stock_qty: Number(row.stock_qty),
    pack_count: packCount,
    quantity_label: `${fmtQty(Number(row.stock_qty))} ${row.unit}`,
    pack_label: `${fmtQty(packCount)} × ${fmtQty(perPack)} ${row.unit} ${packName(row)}`,
    cover_percent: cover,
    low: Number(row.stock_qty) <= reorder,
  };
}

/** Every active material with its stock on hand, total and in packs. */
export async function stockOnHand(db: Db): Promise<StockOnHand[]> {
  const rows = await db.query<StockOnHandRow>(
    `SELECT m.id, m.name, m.sku, m.restaurant_plu, m.restaurant_description, m.category,
            m.unit, m.pack_unit, m.pack_qty, m.pack_cost_cents, m.stock_qty, m.reorder_level,
            m.supplier, m.primary_vendor_id, m.stock_counted_at,
            v.name AS primary_vendor_name,
            vi.vendor_plu, vi.vendor_barcode, vi.vendor_description
       FROM materials m
       LEFT JOIN vendors v ON v.id = m.primary_vendor_id
       LEFT JOIN LATERAL (
         SELECT vi.vendor_plu, vi.vendor_barcode, vi.vendor_description
           FROM vendor_items vi
          WHERE vi.material_id = m.id AND vi.active
          ORDER BY vi.is_primary DESC, vi.id LIMIT 1
       ) vi ON TRUE
      WHERE m.active
      ORDER BY m.name`,
  );
  return rows.map(describeStock);
}

export type MaterialMovementRow = {
  id: number;
  material_id: number;
  material_name: string;
  delta: number;
  stock_after: number | null;
  unit: string;
  reason: string;
  note: string | null;
  actor: string;
  created_at: string;
};

/** The stock ledger for one material (or all) — what moved and why. */
export async function materialMovements(
  db: Db,
  options: { materialId?: number; limit?: number } = {},
): Promise<MaterialMovementRow[]> {
  const limit = Math.min(500, Math.max(1, options.limit ?? 60));
  const where = options.materialId ? "WHERE mv.material_id = $2" : "";
  return db.query<MaterialMovementRow>(
    `SELECT mv.id, mv.material_id, m.name AS material_name, mv.delta, mv.stock_after,
            mv.unit, mv.reason, mv.note, mv.actor, mv.created_at
       FROM material_movements mv JOIN materials m ON m.id = mv.material_id
       ${where}
      ORDER BY mv.id DESC LIMIT $1`,
    options.materialId ? [limit, options.materialId] : [limit],
  );
}

/** A physical count: set stock to what is on the shelf and record the delta. */
export async function recordStockCount(
  db: Db,
  input: { materialId: number; countedQty: number; actor: string; note?: string },
): Promise<{ before: number; after: number; delta: number }> {
  if (!Number.isFinite(input.countedQty) || input.countedQty < 0) {
    throw new ProcurementError("Counted quantity must be zero or more");
  }
  return db.transaction(async (tx) => {
    const material = await tx.maybeOne<{ stock_qty: number; unit: string }>(
      "SELECT stock_qty, unit FROM materials WHERE id = $1 FOR UPDATE",
      [input.materialId],
    );
    if (!material) throw new ProcurementError("Material not found", 404);
    const before = Number(material.stock_qty);
    const after = Number(input.countedQty);
    const delta = Number((after - before).toFixed(4));
    await tx.query(
      "UPDATE materials SET stock_qty = $1, stock_counted_at = now() WHERE id = $2",
      [after, input.materialId],
    );
    await tx.query(
      `INSERT INTO material_movements
         (material_id, delta, stock_after, unit, reason, actor, note)
       VALUES ($1, $2, $3, $4, 'count', $5, $6)`,
      [input.materialId, delta, after, material.unit, input.actor, input.note?.slice(0, 200) ?? null],
    );
    return { before, after, delta };
  });
}

/** A delivery arriving against a purchase order: add it to stock. */
export async function receiveStock(
  db: Db,
  input: { materialId: number; qty: number; actor: string; purchaseOrderId?: number | null; note?: string },
): Promise<{ after: number; unit: string }> {
  if (!Number.isFinite(input.qty) || input.qty <= 0) {
    throw new ProcurementError("Quantity received must be greater than zero");
  }
  return db.transaction(async (tx) => {
    const material = await tx.maybeOne<{ stock_qty: number; unit: string }>(
      "SELECT stock_qty, unit FROM materials WHERE id = $1 FOR UPDATE",
      [input.materialId],
    );
    if (!material) throw new ProcurementError("Material not found", 404);
    const after = Number((Number(material.stock_qty) + input.qty).toFixed(4));
    await tx.query("UPDATE materials SET stock_qty = $1 WHERE id = $2", [after, input.materialId]);
    await tx.query(
      `INSERT INTO material_movements
         (material_id, delta, stock_after, unit, reason, purchase_order_id, actor, note)
       VALUES ($1, $2, $3, $4, 'purchase', $5, $6, $7)`,
      [
        input.materialId,
        input.qty,
        after,
        material.unit,
        input.purchaseOrderId ?? null,
        input.actor,
        input.note?.slice(0, 200) ?? null,
      ],
    );
    return { after, unit: material.unit };
  });
}

/* --------------------------------------------------------------- vendors */

export type VendorRow = {
  id: number;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  abn: string | null;
  address: string | null;
  suburb: string | null;
  postcode: string | null;
  payment_terms: string | null;
  bank_name: string | null;
  bank_bsb: string | null;
  bank_account: string | null;
  pay_id: string | null;
  notes: string | null;
  active: boolean;
};

export async function listVendors(db: Db): Promise<VendorRow[]> {
  return db.query<VendorRow>("SELECT * FROM vendors ORDER BY active DESC, name");
}

export type VendorItemRow = {
  id: number;
  vendor_id: number;
  material_id: number;
  material_name: string;
  material_unit: string;
  vendor_plu: string | null;
  vendor_barcode: string | null;
  vendor_description: string | null;
  pack_qty: number;
  pack_cost_cents: number;
  moq: number;
  is_primary: boolean;
  lead_days: number | null;
  active: boolean;
};

export async function listVendorItems(db: Db, vendorId?: number): Promise<VendorItemRow[]> {
  return db.query<VendorItemRow>(
    `SELECT vi.*, m.name AS material_name, m.unit AS material_unit
       FROM vendor_items vi JOIN materials m ON m.id = vi.material_id
      ${vendorId ? "WHERE vi.vendor_id = $1" : ""}
      ORDER BY m.name`,
    vendorId ? [vendorId] : [],
  );
}

export async function upsertVendor(
  db: Db,
  input: Partial<VendorRow> & { name: string },
): Promise<VendorRow> {
  const name = (input.name ?? "").trim();
  if (name.length < 2) throw new ProcurementError("Vendor name is required");
  if (input.id) {
    await db.query(
      `UPDATE vendors SET name=$1, contact_name=$2, phone=$3, email=$4, abn=$5, address=$6,
         suburb=$7, postcode=$8, payment_terms=$9, bank_name=$10, bank_bsb=$11, bank_account=$12,
         pay_id=$13, notes=$14, active=$15 WHERE id=$16`,
      [
        name, input.contact_name ?? null, input.phone ?? null, input.email ?? null, input.abn ?? null,
        input.address ?? null, input.suburb ?? null, input.postcode ?? null, input.payment_terms ?? null,
        input.bank_name ?? null, input.bank_bsb ?? null, input.bank_account ?? null, input.pay_id ?? null,
        input.notes ?? null, input.active !== false, input.id,
      ],
    );
  }
  if (input.id) {
    return (await db.maybeOne<VendorRow>("SELECT * FROM vendors WHERE id = $1", [input.id]))!;
  }
  const id = await db.insert(
    `INSERT INTO vendors (name, contact_name, phone, email, abn, address, suburb, postcode,
       payment_terms, bank_name, bank_bsb, bank_account, pay_id, notes, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
    [
      name, input.contact_name ?? null, input.phone ?? null, input.email ?? null, input.abn ?? null,
      input.address ?? null, input.suburb ?? null, input.postcode ?? null, input.payment_terms ?? null,
      input.bank_name ?? null, input.bank_bsb ?? null, input.bank_account ?? null, input.pay_id ?? null,
      input.notes ?? null, input.active !== false,
    ],
  );
  return (await db.maybeOne<VendorRow>("SELECT * FROM vendors WHERE id = $1", [id]))!;
}

/**
 * Link a material to a vendor's catalogue entry.
 *
 * Only one vendor can be the primary source for a material at a time — a
 * vendor that deals only in chicken meat is the primary for chicken — so
 * setting `isPrimary` clears the flag on the others in the same transaction.
 */
export async function linkVendorItem(
  db: Db,
  input: {
    vendorId: number;
    materialId: number;
    vendorPlu?: string | null;
    vendorBarcode?: string | null;
    vendorDescription?: string | null;
    packQty?: number;
    packCostCents?: number;
    moq?: number;
    isPrimary?: boolean;
    leadDays?: number | null;
  },
): Promise<VendorItemRow> {
  const material = await db.maybeOne<{ id: number }>("SELECT id FROM materials WHERE id = $1", [
    input.materialId,
  ]);
  if (!material) throw new ProcurementError("Material not found", 404);
  return db.transaction(async (tx) => {
    if (input.isPrimary) {
      await tx.query(
        "UPDATE vendor_items SET is_primary = FALSE WHERE material_id = $1",
        [input.materialId],
      );
      await tx.query("UPDATE materials SET primary_vendor_id = $1 WHERE id = $2", [
        input.vendorId,
        input.materialId,
      ]);
    }
    const id = await tx.insert(
      `INSERT INTO vendor_items
         (vendor_id, material_id, vendor_plu, vendor_barcode, vendor_description,
          pack_qty, pack_cost_cents, moq, is_primary, lead_days)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (vendor_id, material_id) DO UPDATE SET
         vendor_plu = EXCLUDED.vendor_plu, vendor_barcode = EXCLUDED.vendor_barcode,
         vendor_description = EXCLUDED.vendor_description, pack_qty = EXCLUDED.pack_qty,
         pack_cost_cents = EXCLUDED.pack_cost_cents, moq = EXCLUDED.moq,
         is_primary = EXCLUDED.is_primary, lead_days = EXCLUDED.lead_days
       RETURNING id`,
      [
        input.vendorId,
        input.materialId,
        input.vendorPlu?.slice(0, 60) || null,
        input.vendorBarcode?.slice(0, 60) || null,
        input.vendorDescription?.slice(0, 200) || null,
        Number(input.packQty ?? 1) > 0 ? Number(input.packQty) : 1,
        Math.max(0, Math.round(Number(input.packCostCents ?? 0))),
        Number(input.moq ?? 1) > 0 ? Number(input.moq) : 1,
        Boolean(input.isPrimary),
        input.leadDays ?? null,
      ],
    );
    return (await tx.maybeOne<VendorItemRow>(
      `SELECT vi.*, m.name AS material_name, m.unit AS material_unit
         FROM vendor_items vi JOIN materials m ON m.id = vi.material_id WHERE vi.id = $1`,
      [id],
    ))!;
  });
}

/** Create a raw material (the master item) with its restaurant identifiers. */
export async function createMaterial(
  db: Db,
  input: {
    name: string;
    sku?: string | null;
    restaurantPlu?: string | null;
    restaurantDescription?: string | null;
    category?: string | null;
    unit: string;
    packUnit?: string | null;
    packQty: number;
    packCostCents: number;
    stockQty: number;
    reorderLevel: number;
    supplier?: string | null;
    primaryVendorId?: number | null;
  },
): Promise<number> {
  const name = (input.name ?? "").trim();
  if (name.length < 2) throw new ProcurementError("Material name is required");
  if (!(Number(input.packQty) > 0)) throw new ProcurementError("Pack quantity must be greater than zero");
  return db.insert(
    `INSERT INTO materials (name, sku, restaurant_plu, restaurant_description, category,
        unit, pack_unit, pack_qty, pack_cost_cents, stock_qty, reorder_level, supplier, primary_vendor_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [
      name,
      input.sku?.trim() || null,
      input.restaurantPlu?.trim() || null,
      input.restaurantDescription?.trim() || null,
      input.category?.trim() || null,
      input.unit || "kg",
      input.packUnit?.trim() || null,
      Number(input.packQty),
      Math.max(0, Math.round(Number(input.packCostCents))),
      Number(input.stockQty ?? 0),
      Number(input.reorderLevel ?? 0),
      input.supplier?.trim() || null,
      input.primaryVendorId ?? null,
    ],
  );
}

/** Edit the master identifiers on a material (never its live stock — use a count). */
export async function updateMaterial(
  db: Db,
  id: number,
  input: {
    name?: string;
    restaurantPlu?: string | null;
    restaurantDescription?: string | null;
    category?: string | null;
    packUnit?: string | null;
    packQty?: number;
    packCostCents?: number;
    reorderLevel?: number;
    primaryVendorId?: number | null;
    supplier?: string | null;
  },
): Promise<void> {
  const current = await db.maybeOne<{
    name: string;
    restaurant_plu: string | null;
    restaurant_description: string | null;
    category: string | null;
    pack_unit: string | null;
    pack_qty: number;
    pack_cost_cents: number;
    reorder_level: number;
    primary_vendor_id: number | null;
    supplier: string | null;
  }>("SELECT * FROM materials WHERE id = $1", [id]);
  if (!current) throw new ProcurementError("Material not found", 404);
  await db.query(
    `UPDATE materials SET name=$1, restaurant_plu=$2, restaurant_description=$3, category=$4,
       pack_unit=$5, pack_qty=$6, pack_cost_cents=$7, reorder_level=$8, primary_vendor_id=$9, supplier=$10
     WHERE id=$11`,
    [
      input.name?.trim() || current.name,
      input.restaurantPlu === undefined ? current.restaurant_plu : input.restaurantPlu?.trim() || null,
      input.restaurantDescription === undefined
        ? current.restaurant_description
        : input.restaurantDescription?.trim() || null,
      input.category === undefined ? current.category : input.category?.trim() || null,
      input.packUnit === undefined ? current.pack_unit : input.packUnit?.trim() || null,
      input.packQty === undefined ? current.pack_qty : Math.max(1, Number(input.packQty)),
      input.packCostCents === undefined ? current.pack_cost_cents : Math.max(0, Math.round(Number(input.packCostCents))),
      input.reorderLevel === undefined ? current.reorder_level : Math.max(0, Number(input.reorderLevel)),
      input.primaryVendorId === undefined ? current.primary_vendor_id : input.primaryVendorId,
      input.supplier === undefined ? current.supplier : input.supplier?.trim() || null,
      id,
    ],
  );
}

/* ---------------------------------------------------- purchase suggestion */

export type PurchaseSuggestion = {
  material: StockOnHand;
  /** How many packs to buy to get back above the reorder level (at least moq). */
  suggested_packs: number;
  suggested_qty: number;
  estimated_cost_cents: number;
  vendor: { id: number; name: string } | null;
  vendor_item: VendorItemRow | null;
  reason: string;
};

/**
 * What we need to buy, and from whom.
 *
 * A material is suggested when it is at or below its reorder level (or empty),
 * or when a dish recently ran short of it — a shortfall recorded on a
 * `material_movements` row. The quantity is what it takes to get back to twice
 * the reorder level, rounded up to whole packs, and never below the vendor's
 * minimum. The vendor is the primary one, falling back to whoever we last
 * bought it from, falling back to the free-text supplier on the material.
 */
export async function purchaseSuggestions(
  db: Db,
  options: { limit?: number; includeAll?: boolean } = {},
): Promise<PurchaseSuggestion[]> {
  const stock = await stockOnHand(db);
  const vendorItems = await db.query<VendorItemRow & { vendor_name: string }>(
    `SELECT vi.*, m.name AS material_name, m.unit AS material_unit, v.name AS vendor_name
       FROM vendor_items vi JOIN materials m ON m.id = vi.material_id
       JOIN vendors v ON v.id = vi.vendor_id
      WHERE vi.active AND v.active
      ORDER BY vi.is_primary DESC, vi.id`,
  );
  const byMaterial = new Map<number, VendorItemRow & { vendor_name: string }>();
  for (const item of vendorItems) {
    if (!byMaterial.has(item.material_id)) byMaterial.set(item.material_id, item);
  }
  // A shortfall recorded while cooking is a demand signal even if the shelf
  // still shows stock (a dish may have been made with less than the recipe).
  const shortfalls = await db.query<{ material_id: number; short: number }>(
    `SELECT material_id, SUM(-delta) AS short
       FROM material_movements
      WHERE reason = 'shortfall' AND created_at >= now() - interval '7 days'
      GROUP BY material_id`,
  );
  const shortMap = new Map(shortfalls.map((row) => [Number(row.material_id), Number(row.short)]));

  const out: PurchaseSuggestion[] = [];
  for (const material of stock) {
    const short = shortMap.get(material.id) ?? 0;
    if (!options.includeAll && !material.low && short <= 0) continue;
    if (material.reorder_level <= 0 && short <= 0 && material.stock_qty > 0) continue;
    const vi = byMaterial.get(material.id) ?? null;
    const packQty = Number(vi?.pack_qty ?? material.pack_qty) || 1;
    const target = Math.max(material.reorder_level * 2, short + material.reorder_level, packQty);
    const neededQty = Math.max(0, target - material.stock_qty);
    let packs = Math.ceil(neededQty / packQty);
    if (vi?.moq && packs < Number(vi.moq)) packs = Number(vi.moq);
    if (packs < 1) packs = 1;
    const packCost = Number(vi?.pack_cost_cents ?? material.pack_cost_cents) || 0;
    out.push({
      material,
      suggested_packs: packs,
      suggested_qty: Number((packs * packQty).toFixed(4)),
      estimated_cost_cents: packs * packCost,
      vendor: vi ? { id: vi.vendor_id, name: vi.vendor_name } : null,
      vendor_item: vi,
      reason: material.stock_qty <= 0
        ? "Out of stock"
        : material.low
          ? `At or below reorder level (${fmtQty(material.stock_qty)} ${material.unit} on hand, reorder at ${fmtQty(material.reorder_level)} ${material.unit})`
          : `A dish ran short by ${fmtQty(short)} ${material.unit} in the last 7 days`,
    });
  }
  out.sort((a, b) => Number(b.material.low) - Number(a.material.low) || b.estimated_cost_cents - a.estimated_cost_cents);
  return out.slice(0, options.limit ?? 50);
}

/* -------------------------------------------------------- purchase orders */

export type PurchaseOrderRow = {
  id: number;
  reference: string;
  vendor_id: number;
  vendor_name: string;
  status: string;
  order_date: string | null;
  expected_date: string | null;
  received_at: string | null;
  subtotal_cents: number;
  delivery_cents: number;
  total_cents: number;
  paid_cents: number;
  notes: string | null;
  created_by: string;
  created_at: string;
  line_count: number;
};

export type PurchaseOrderLineRow = {
  id: number;
  purchase_order_id: number;
  material_id: number;
  material_name: string;
  description: string;
  vendor_plu: string | null;
  vendor_barcode: string | null;
  pack_qty: number;
  packs: number;
  qty: number;
  unit: string;
  unit_cost_cents: number;
  line_total_cents: number;
  received_qty: number;
};

async function nextPoReference(db: Db, vendorName: string): Promise<string> {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const initials = vendorName
    .split(/\s+/)
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase()
    .slice(0, 3) || "VEN";
  const row = await db.one<{ c: number }>("SELECT COUNT(*) AS c FROM purchase_orders");
  return `PO-${stamp}-${initials}-${String(Number(row.c) + 1).padStart(3, "0")}`;
}

export async function listPurchaseOrders(db: Db, limit = 40): Promise<PurchaseOrderRow[]> {
  return db.query<PurchaseOrderRow>(
    `SELECT po.*, v.name AS vendor_name,
            (SELECT COUNT(*) FROM purchase_order_lines l WHERE l.purchase_order_id = po.id) AS line_count
       FROM purchase_orders po JOIN vendors v ON v.id = po.vendor_id
      ORDER BY po.id DESC LIMIT $1`,
    [limit],
  );
}

export async function getPurchaseOrder(
  db: Db,
  id: number,
): Promise<{ order: PurchaseOrderRow; lines: PurchaseOrderLineRow[] } | null> {
  const order = await db.maybeOne<PurchaseOrderRow>(
    `SELECT po.*, v.name AS vendor_name,
            (SELECT COUNT(*) FROM purchase_order_lines l WHERE l.purchase_order_id = po.id) AS line_count
       FROM purchase_orders po JOIN vendors v ON v.id = po.vendor_id WHERE po.id = $1`,
    [id],
  );
  if (!order) return null;
  const lines = await db.query<PurchaseOrderLineRow>(
    `SELECT l.*, m.name AS material_name FROM purchase_order_lines l
       JOIN materials m ON m.id = l.material_id
      WHERE l.purchase_order_id = $1 ORDER BY l.id`,
    [id],
  );
  return { order, lines };
}

/**
 * Raise a purchase order. A chief, the counter or an administrator can do this
 * — the brief is explicit that anybody on the floor may order more onions —
 * and it is always raised against ONE vendor, because that is who it is sent
 * to. Lines that arrive without a vendor are skipped, which is why the caller
 * groups the suggestion by vendor first.
 */
export async function createPurchaseOrder(
  db: Db,
  input: {
    vendorId: number;
    actor: string;
    notes?: string | null;
    expectedDays?: number | null;
    deliveryCents?: number;
    lines: {
      materialId: number;
      packs: number;
      packQty?: number;
      packCostCents?: number;
      description?: string;
      vendorPlu?: string | null;
      vendorBarcode?: string | null;
    }[];
  },
): Promise<{ order: PurchaseOrderRow; lines: PurchaseOrderLineRow[] }> {
  if (!input.lines?.length) throw new ProcurementError("Add at least one line to the order");
  const vendor = await db.maybeOne<VendorRow>("SELECT * FROM vendors WHERE id = $1", [input.vendorId]);
  if (!vendor) throw new ProcurementError("Vendor not found", 404);
  const reference = await nextPoReference(db, vendor.name);
  const deliveryCents = Math.max(0, Math.round(Number(input.deliveryCents ?? 0)));
  const expected = input.expectedDays
    ? new Date(Date.now() + input.expectedDays * 86_400_000).toISOString().slice(0, 10)
    : null;

  const id = await db.transaction(async (tx) => {
    const orderId = await tx.insert(
      `INSERT INTO purchase_orders
         (reference, vendor_id, status, order_date, expected_date, delivery_cents, notes, created_by)
       VALUES ($1, $2, 'draft', CURRENT_DATE, $3, $4, $5, $6) RETURNING id`,
      [reference, vendor.id, expected, deliveryCents, input.notes?.slice(0, 400) ?? null, input.actor],
    );
    let subtotal = 0;
    for (const line of input.lines) {
      const material = await tx.maybeOne<{
        id: number;
        name: string;
        unit: string;
        pack_qty: number;
        pack_cost_cents: number;
        restaurant_description: string | null;
      }>("SELECT * FROM materials WHERE id = $1", [line.materialId]);
      if (!material) continue;
      const packs = Math.max(0.01, Number(line.packs));
      const packQty = Number(line.packQty ?? material.pack_qty) || 1;
      const packCost = Math.round(Number(line.packCostCents ?? material.pack_cost_cents) || 0);
      const qty = Number((packs * packQty).toFixed(4));
      const lineTotal = Math.round(packs * packCost);
      subtotal += lineTotal;
      await tx.query(
        `INSERT INTO purchase_order_lines
           (purchase_order_id, material_id, description, vendor_plu, vendor_barcode,
            pack_qty, packs, qty, unit, unit_cost_cents, line_total_cents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          orderId,
          material.id,
          line.description?.slice(0, 200) || material.restaurant_description || material.name,
          line.vendorPlu?.slice(0, 60) || null,
          line.vendorBarcode?.slice(0, 60) || null,
          packQty,
          packs,
          qty,
          material.unit,
          packCost,
          lineTotal,
        ],
      );
    }
    await tx.query(
      "UPDATE purchase_orders SET subtotal_cents = $1, total_cents = $1 + delivery_cents WHERE id = $2",
      [subtotal, orderId],
    );
    return orderId;
  });

  const created = (await getPurchaseOrder(db, id))!;
  return created;
}

export async function setPurchaseOrderStatus(
  db: Db,
  id: number,
  status: "draft" | "sent" | "received" | "cancelled",
): Promise<void> {
  const allowed = ["draft", "sent", "received", "cancelled"];
  if (!allowed.includes(status)) throw new ProcurementError("Unknown order status");
  await db.query(
    `UPDATE purchase_orders SET status = $1, updated_at = now(),
       received_at = CASE WHEN $1 = 'received' THEN now() ELSE received_at END
     WHERE id = $2`,
    [status, id],
  );
}

/**
 * Book a delivery in: every line's ordered quantity is added to stock, the
 * movement ledger gets one row per line, and the order is marked received.
 * A partially delivered order can be booked with `factor` < 1.
 */
export async function receivePurchaseOrder(
  db: Db,
  input: { orderId: number; actor: string; factor?: number },
): Promise<{ received: number; totalQty: number }> {
  const po = await db.maybeOne<{ id: number; status: string }>(
    "SELECT id, status FROM purchase_orders WHERE id = $1",
    [input.orderId],
  );
  if (!po) throw new ProcurementError("Purchase order not found", 404);
  if (po.status === "received") throw new ProcurementError("This order has already been received");
  if (po.status === "cancelled") throw new ProcurementError("This order was cancelled");
  const requestedFactor = Number(input.factor ?? 1);
  const factor = Number.isFinite(requestedFactor) && requestedFactor > 0 ? requestedFactor : 1;
  const lines = await db.query<PurchaseOrderLineRow>(
    "SELECT * FROM purchase_order_lines WHERE purchase_order_id = $1 ORDER BY id",
    [input.orderId],
  );
  let totalQty = 0;
  for (const line of lines) {
    const qty = Number((Number(line.qty) * factor).toFixed(4));
    if (qty <= 0) continue;
    await receiveStock(db, {
      materialId: line.material_id,
      qty,
      actor: input.actor,
      purchaseOrderId: input.orderId,
      note: `Received on ${line.description}`,
    });
    await db.query(
      "UPDATE purchase_order_lines SET received_qty = $1 WHERE id = $2",
      [qty, line.id],
    );
    totalQty += qty;
  }
  await setPurchaseOrderStatus(db, input.orderId, "received");
  return { received: lines.length, totalQty: Number(totalQty.toFixed(4)) };
}

/* -------------------------------------------------------- vendor payments */

export type VendorPaymentRow = {
  id: number;
  vendor_id: number;
  vendor_name: string;
  purchase_order_id: number | null;
  po_reference: string | null;
  amount_cents: number;
  paid_at: string;
  method: string;
  reference: string | null;
  note: string | null;
  recorded_by: string;
};

export async function listVendorPayments(db: Db, limit = 60): Promise<VendorPaymentRow[]> {
  return db.query<VendorPaymentRow>(
    `SELECT vp.*, v.name AS vendor_name, po.reference AS po_reference
       FROM vendor_payments vp JOIN vendors v ON v.id = vp.vendor_id
       LEFT JOIN purchase_orders po ON po.id = vp.purchase_order_id
      ORDER BY vp.paid_at DESC, vp.id DESC LIMIT $1`,
    [limit],
  );
}

/** What each vendor is owed: totals ordered, paid and outstanding. */
export async function vendorBalances(db: Db): Promise<
  { vendor_id: number; vendor_name: string; ordered_cents: number; paid_cents: number; outstanding_cents: number }[]
> {
  return db.query(
    `SELECT v.id AS vendor_id, v.name AS vendor_name,
            COALESCE((SELECT SUM(po.total_cents) FROM purchase_orders po
                       WHERE po.vendor_id = v.id AND po.status <> 'cancelled'), 0) AS ordered_cents,
            COALESCE((SELECT SUM(vp.amount_cents) FROM vendor_payments vp WHERE vp.vendor_id = v.id), 0) AS paid_cents,
            GREATEST(0,
              COALESCE((SELECT SUM(po.total_cents) FROM purchase_orders po
                         WHERE po.vendor_id = v.id AND po.status <> 'cancelled'), 0)
              - COALESCE((SELECT SUM(vp.amount_cents) FROM vendor_payments vp WHERE vp.vendor_id = v.id), 0)
            ) AS outstanding_cents
       FROM vendors v WHERE v.active ORDER BY v.name`,
  );
}

export async function recordVendorPayment(
  db: Db,
  input: {
    vendorId: number;
    amountCents: number;
    method?: string;
    reference?: string | null;
    note?: string | null;
    purchaseOrderId?: number | null;
    actor: string;
  },
): Promise<VendorPaymentRow> {
  if (!(Number(input.amountCents) > 0)) throw new ProcurementError("Payment amount must be greater than zero");
  const vendor = await db.maybeOne<{ id: number }>("SELECT id FROM vendors WHERE id = $1", [input.vendorId]);
  if (!vendor) throw new ProcurementError("Vendor not found", 404);
  const method = ["bank", "card", "cash", "payid", "cheque"].includes(input.method ?? "")
    ? input.method!
    : "bank";
  const id = await db.insert(
    `INSERT INTO vendor_payments (vendor_id, purchase_order_id, amount_cents, method, reference, note, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [
      input.vendorId,
      input.purchaseOrderId ?? null,
      Math.round(Number(input.amountCents)),
      method,
      input.reference?.slice(0, 80) || null,
      input.note?.slice(0, 200) || null,
      input.actor,
    ],
  );
  if (input.purchaseOrderId) {
    await db.query(
      "UPDATE purchase_orders SET paid_cents = paid_cents + $1, updated_at = now() WHERE id = $2",
      [Math.round(Number(input.amountCents)), input.purchaseOrderId],
    );
  }
  return (await db.maybeOne<VendorPaymentRow>(
    `SELECT vp.*, v.name AS vendor_name, po.reference AS po_reference
       FROM vendor_payments vp JOIN vendors v ON v.id = vp.vendor_id
       LEFT JOIN purchase_orders po ON po.id = vp.purchase_order_id WHERE vp.id = $1`,
    [id],
  ))!;
}

/* ------------------------------------------------------------- purchase */

/** Who may raise a purchase order — the brief asks for admin, kitchen and counter. */
export const PROCUREMENT_SETTING = "procurement_who_can_order";
export const PROCUREMENT_ROLES = ["admin", "manager", "kitchen", "counter"] as const;

export async function canRaisePurchaseOrder(db: Db, role: string): Promise<boolean> {
  const raw = settingValue(await getSettings(), PROCUREMENT_SETTING, "1");
  // 1 = everybody on the floor, 0 = administrators only.
  if (raw === "0") return role === "admin" || role === "manager";
  return (PROCUREMENT_ROLES as readonly string[]).includes(role);
}

/** A one-line summary for the counters: "3 items to order · $412.10". */
export async function procurementSummary(db: Db): Promise<{
  suggestions: number;
  estimated_cents: number;
  lowStock: number;
  openOrders: number;
}> {
  const suggestions = await purchaseSuggestions(db);
  const open = await db.one<{ c: number }>(
    "SELECT COUNT(*) AS c FROM purchase_orders WHERE status IN ('draft','sent')",
  );
  return {
    suggestions: suggestions.length,
    estimated_cents: suggestions.reduce((sum, s) => sum + s.estimated_cost_cents, 0),
    lowStock: suggestions.filter((s) => s.material.low).length,
    openOrders: Number(open.c),
  };
}

/** A purchase order rendered as a plain-text order a vendor can be sent. */
export function purchaseOrderText(
  order: PurchaseOrderRow,
  lines: PurchaseOrderLineRow[],
  vendor: VendorRow,
): string {
  const rows = lines.map(
    (line) =>
      `  ${`${line.packs} × ${fmtQty(line.pack_qty)} ${line.unit} ${line.material_name}`.padEnd(46)}` +
      `${line.vendor_plu ? `PLU ${line.vendor_plu}  ` : ""}` +
      `${line.vendor_barcode ? `Barcode ${line.vendor_barcode}  ` : ""}` +
      `${money(line.unit_cost_cents)} / pack  ${money(line.line_total_cents)}`,
  );
  return [
    `PURCHASE ORDER ${order.reference}`,
    `Date: ${order.order_date ?? "—"}${order.expected_date ? `   Expected: ${order.expected_date}` : ""}`,
    `Vendor: ${vendor.name}${vendor.abn ? `   ABN ${vendor.abn}` : ""}`,
    vendor.contact_name || vendor.phone || vendor.email
      ? `Contact: ${[vendor.contact_name, vendor.phone, vendor.email].filter(Boolean).join(" · ")}`
      : "",
    order.notes ? `Notes: ${order.notes}` : "",
    "",
    ...rows,
    "",
    `Subtotal ${money(order.subtotal_cents)}` +
      (order.delivery_cents ? `   Delivery ${money(order.delivery_cents)}` : "") +
      `   TOTAL ${money(order.total_cents)}`,
    vendor.payment_terms ? `Terms: ${vendor.payment_terms}` : "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}
