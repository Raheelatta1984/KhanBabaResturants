import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getApiSession } from "@/lib/auth/api";
import { withActionLog } from "@/lib/ops/actions";
import {
  ProcurementError,
  canRaisePurchaseOrder,
  createMaterial,
  createPurchaseOrder,
  linkVendorItem,
  purchaseSuggestions,
  receivePurchaseOrder,
  receiveStock,
  recordStockCount,
  recordVendorPayment,
  setPurchaseOrderStatus,
  updateMaterial,
  upsertVendor,
} from "@/lib/procurement";

export const dynamic = "force-dynamic";

const PROCUREMENT_ROLES = ["admin", "manager", "kitchen", "counter"] as const;

type Body = {
  action?: string;
  materialId?: number;
  qty?: number;
  countedQty?: number;
  note?: string;
  vendorId?: number;
  vendor?: Parameters<typeof upsertVendor>[1];
  vendorItem?: Parameters<typeof linkVendorItem>[1];
  material?: Parameters<typeof createMaterial>[1];
  update?: Parameters<typeof updateMaterial>[2];
  purchaseOrderId?: number;
  factor?: number;
  status?: "draft" | "sent" | "received" | "cancelled";
  payment?: Parameters<typeof recordVendorPayment>[1];
  order?: {
    vendorId: number;
    notes?: string;
    expectedDays?: number;
    deliveryCents?: number;
    lines: Parameters<typeof createPurchaseOrder>[1]["lines"];
  };
};

/**
 * The admin and counter forms are one flat POST each, so accept the same
 * fields either nested under their object or flat on the body. `packCost` is
 * in dollars from a form and `packCostCents` in cents from a client that has
 * already done the arithmetic.
 */
function normalise(body: Body & Record<string, unknown>) {
  const num = (...values: unknown[]): number | undefined => {
    for (const value of values) {
      if (value === undefined || value === null || value === "") continue;
      const n = Number(value);
      if (Number.isFinite(n)) return n;
    }
    return undefined;
  };
  const str = (...values: unknown[]): string | undefined => {
    for (const value of values) {
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return undefined;
  };
  const cents = (dollars: unknown, c: unknown): number | undefined => {
    const cVal = num(c);
    if (cVal !== undefined) return Math.round(cVal);
    const dVal = num(dollars);
    return dVal === undefined ? undefined : Math.round(dVal * 100);
  };

  if (body.action === "vendor" && !body.vendor) {
    body.vendor = {
      id: num(body.id),
      name: str(body.name) ?? "",
      contact_name: str(body.contactName, body.contact_name) ?? null,
      phone: str(body.phone) ?? null,
      email: str(body.email) ?? null,
      abn: str(body.abn) ?? null,
      address: str(body.address) ?? null,
      suburb: str(body.suburb) ?? null,
      postcode: str(body.postcode) ?? null,
      payment_terms: str(body.paymentTerms, body.payment_terms) ?? null,
      bank_name: str(body.bankName, body.bank_name) ?? null,
      bank_bsb: str(body.bankBsb, body.bank_bsb) ?? null,
      bank_account: str(body.bankAccount, body.bank_account) ?? null,
      pay_id: str(body.payId, body.pay_id) ?? null,
      notes: str(body.notes) ?? null,
      active: body.active !== false,
    } as Body["vendor"];
  }
  if (body.action === "link-vendor-item" && !body.vendorItem) {
    body.vendorItem = {
      vendorId: num(body.vendorId) ?? 0,
      materialId: num(body.materialId) ?? 0,
      vendorPlu: str(body.vendorPlu) ?? null,
      vendorBarcode: str(body.vendorBarcode) ?? null,
      vendorDescription: str(body.vendorDescription) ?? null,
      packQty: num(body.packQty) ?? 1,
      packCostCents: cents(body.packCost, body.packCostCents) ?? 0,
      moq: num(body.moq) ?? 1,
      isPrimary: body.isPrimary === true,
      leadDays: num(body.leadDays) ?? null,
    } as Body["vendorItem"];
  }
  if (body.action === "material" && !body.material) {
    body.material = {
      name: str(body.name) ?? "",
      sku: str(body.sku) ?? null,
      restaurantPlu: str(body.restaurantPlu) ?? null,
      restaurantDescription: str(body.restaurantDescription) ?? null,
      category: str(body.category) ?? null,
      unit: str(body.unit) ?? "kg",
      packUnit: str(body.packUnit) ?? null,
      packQty: num(body.packQty) ?? 1,
      packCostCents: cents(body.packCost, body.packCostCents) ?? 0,
      stockQty: num(body.stockQty) ?? 0,
      reorderLevel: num(body.reorderLevel) ?? 0,
      supplier: str(body.supplier) ?? null,
      primaryVendorId: num(body.primaryVendorId) ?? null,
    } as Body["material"];
  }
  if (body.action === "vendor-payment" && !body.payment) {
    body.payment = {
      vendorId: num(body.vendorId) ?? 0,
      purchaseOrderId: num(body.purchaseOrderId) ?? null,
      amountCents: cents(body.paymentAmount, body.amountCents) ?? 0,
      method: str(body.method) ?? "bank",
      reference: str(body.reference) ?? null,
      note: str(body.note) ?? null,
    } as Body["payment"];
  }
  return body;
}

async function post(request: Request) {
  const session = await getApiSession([...PROCUREMENT_ROLES]);
  if (!session) return NextResponse.json({ error: "Not authorised" }, { status: 401 });

  let body: Body;
  try {
    body = normalise((await request.json()) as Body & Record<string, unknown>);
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const db = await getDb();

  try {
    switch (body.action) {
      case "count": {
        if (!body.materialId) throw new ProcurementError("Choose the material");
        const result = await recordStockCount(db, {
          materialId: Number(body.materialId),
          countedQty: Number(body.countedQty ?? 0),
          actor: session.name,
          note: body.note,
        });
        return NextResponse.json({ ok: true, ...result });
      }
      case "receive-stock": {
        if (!body.materialId) throw new ProcurementError("Choose the material");
        const result = await receiveStock(db, {
          materialId: Number(body.materialId),
          qty: Number(body.qty ?? 0),
          actor: session.name,
          note: body.note,
        });
        return NextResponse.json({ ok: true, ...result });
      }
      case "material": {
        const id = await createMaterial(db, body.material!);
        return NextResponse.json({ ok: true, id }, { status: 201 });
      }
      case "update-material": {
        if (!body.materialId) throw new ProcurementError("Choose the material");
        await updateMaterial(db, Number(body.materialId), body.update ?? {});
        return NextResponse.json({ ok: true });
      }
      case "vendor": {
        const vendor = await upsertVendor(db, body.vendor!);
        return NextResponse.json({ ok: true, vendor }, { status: body.vendor?.id ? 200 : 201 });
      }
      case "link-vendor-item": {
        const item = await linkVendorItem(db, body.vendorItem!);
        return NextResponse.json({ ok: true, item }, { status: 201 });
      }
      case "purchase-order": {
        if (!(await canRaisePurchaseOrder(db, session.role))) {
          return NextResponse.json(
            { error: "Purchase orders are set to administrators only in procurement settings." },
            { status: 403 },
          );
        }
        if (!body.order?.vendorId) throw new ProcurementError("Choose the vendor");
        const result = await createPurchaseOrder(db, {
          vendorId: Number(body.order.vendorId),
          actor: session.name,
          notes: body.order.notes ?? null,
          expectedDays: body.order.expectedDays ?? null,
          deliveryCents: body.order.deliveryCents ?? 0,
          lines: body.order.lines ?? [],
        });
        return NextResponse.json({ ok: true, ...result }, { status: 201 });
      }
      case "order-status": {
        if (!body.purchaseOrderId || !body.status) throw new ProcurementError("Missing order or status");
        await setPurchaseOrderStatus(db, Number(body.purchaseOrderId), body.status);
        return NextResponse.json({ ok: true });
      }
      case "receive-order": {
        if (!body.purchaseOrderId) throw new ProcurementError("Missing purchase order");
        const result = await receivePurchaseOrder(db, {
          orderId: Number(body.purchaseOrderId),
          actor: session.name,
          factor: body.factor,
        });
        return NextResponse.json({ ok: true, ...result });
      }
      case "vendor-payment": {
        if (!body.payment?.vendorId) throw new ProcurementError("Choose the vendor");
        const payment = await recordVendorPayment(db, {
          ...body.payment,
          vendorId: Number(body.payment.vendorId),
          actor: session.name,
        });
        return NextResponse.json({ ok: true, payment }, { status: 201 });
      }
      case "suggestions": {
        return NextResponse.json({ ok: true, suggestions: await purchaseSuggestions(db) });
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof ProcurementError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Procurement action failed" },
      { status: 400 },
    );
  }
}

export const POST = withActionLog("procurement", post);
