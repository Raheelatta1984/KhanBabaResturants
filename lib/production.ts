import { randomUUID } from "node:crypto";
import type { Db } from "./db";

export type Material = {
  id: number;
  name: string;
  sku: string | null;
  unit: string;
  pack_qty: number;
  pack_cost_cents: number;
  stock_qty: number;
  reorder_level: number;
  supplier: string | null;
  active: boolean;
};

export type Recipe = {
  id: number;
  name: string;
  output_kind: "menu_item" | "batch";
  menu_item_id: number | null;
  output_qty: number;
  output_unit: string;
  prep_minutes: number;
  notes: string | null;
  active: boolean;
};

export type RecipeLine = {
  id: number;
  recipe_id: number;
  material_id: number;
  qty: number;
  unit: string | null;
  material_name?: string;
};

/** Cost of one purchase pack spread across the pack quantity, in cents per base unit. */
export function materialUnitCostCents(
  material: Pick<Material, "pack_qty" | "pack_cost_cents">,
): number {
  const packQty = material.pack_qty || 1;
  return material.pack_cost_cents / packQty;
}

export type RecipeCost = {
  recipe: Recipe;
  lines: (RecipeLine & {
    material_name: string;
    unit_cost_cents: number;
    cost_cents: number;
  })[];
  totalCostCents: number;
  costPerUnitCents: number;
};

export async function getRecipeCost(
  db: Db,
  recipeId: number,
): Promise<RecipeCost> {
  const recipe = await db.maybeOne<Recipe>(
    "SELECT * FROM recipes WHERE id = $1",
    [recipeId],
  );
  if (!recipe) throw new Error("Recipe not found");
  const rows = await db.query<
    RecipeLine & {
      material_unit: string;
      pack_qty: number;
      pack_cost_cents: number;
    }
  >(
    `SELECT rl.*, m.name AS material_name, m.unit AS material_unit, m.pack_qty, m.pack_cost_cents
     FROM recipe_lines rl JOIN materials m ON m.id = rl.material_id
     WHERE rl.recipe_id = $1 ORDER BY rl.id`,
    [recipeId],
  );

  const lines = rows.map((row) => {
    const unitCost = materialUnitCostCents({
      pack_qty: row.pack_qty,
      pack_cost_cents: row.pack_cost_cents,
    });
    return {
      ...row,
      unit: row.unit ?? row.material_unit,
      unit_cost_cents: Math.round(unitCost),
      cost_cents: Math.round(unitCost * row.qty),
      material_name: row.material_name ?? "Material",
    };
  });
  const totalCostCents = lines.reduce((sum, line) => sum + line.cost_cents, 0);

  return {
    recipe,
    lines,
    totalCostCents,
    costPerUnitCents: Math.round(totalCostCents / (recipe.output_qty || 1)),
  };
}

async function nextBatchRef(db: Db): Promise<string> {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const row = await db.one<{ c: number }>(
    "SELECT COUNT(*) AS c FROM production_batches",
  );
  return `BATCH-${stamp}-${String(Number(row.c) + 1).padStart(3, "0")}`;
}

export type BatchSummary = {
  id: number;
  ref: string;
  recipe_id: number;
  recipe_name: string;
  planned_qty: number;
  status: string;
  total_cost_cents: number;
  created_by: string | null;
  started_at: string;
  completed_at: string | null;
  notes: string | null;
  /** 'production' = a standing prep run; 'dish' = one ticket's cooking batch. */
  kind: string;
  order_id: number | null;
  order_item_id: number | null;
  order_code: string | null;
  item_name: string | null;
};

/** One dish cooking under a ticket's batch (a row of production_batch_items). */
export type DishBatchItem = {
  id: number;
  batch_id: number;
  order_item_id: number | null;
  item_name: string;
  qty: number;
  recipe_id: number | null;
  status: "preparing" | "ready";
  started_at: string;
  completed_at: string | null;
};

/** A batch together with the ticket lines cooking under it. */
export type TicketBatch = BatchSummary & { items: DishBatchItem[] };

/**
 * Attach the ticket lines each dish batch is cooking.
 *
 * A batch opened before lines were tracked carries its one dish as a row on the
 * batch itself (`order_item_id` / `item_name`); batches opened since keep one
 * row per started dish in `production_batch_items`. Both read the same way.
 */
async function withDishItems<T extends BatchSummary>(
  db: Db,
  batches: T[],
): Promise<(T & { items: DishBatchItem[] })[]> {
  const ids = [...new Set(batches.map((batch) => batch.id))];
  const byBatch = new Map<number, DishBatchItem[]>();
  if (ids.length > 0) {
    const rows = await db.query<DishBatchItem>(
      "SELECT * FROM production_batch_items WHERE batch_id = ANY($1::int[]) ORDER BY id",
      [ids],
    );
    for (const row of rows) {
      const list = byBatch.get(row.batch_id) ?? [];
      list.push(row);
      byBatch.set(row.batch_id, list);
    }
  }
  return batches.map((batch) => {
    let items = byBatch.get(batch.id) ?? [];
    if (items.length === 0 && batch.kind === "dish" && batch.item_name) {
      items = [
        {
          id: 0,
          batch_id: batch.id,
          order_item_id: batch.order_item_id,
          item_name: batch.item_name,
          qty: Number(batch.planned_qty) || 1,
          recipe_id: batch.recipe_id,
          status: batch.status === "in_progress" ? "preparing" : "ready",
          started_at: batch.started_at,
          completed_at: batch.completed_at,
        },
      ];
    }
    return { ...batch, items };
  });
}

/** Start a production run (naan, roti, curry base…) without consuming stock yet. */
export async function startBatch(
  db: Db,
  input: {
    recipeId: number;
    plannedQty: number;
    actor: string;
    notes?: string;
  },
): Promise<BatchSummary> {
  const recipe = await db.maybeOne<Recipe>(
    "SELECT * FROM recipes WHERE id = $1",
    [input.recipeId],
  );
  if (!recipe) throw new Error("Recipe not found");
  if (!Number.isFinite(input.plannedQty) || input.plannedQty <= 0)
    throw new Error("Planned quantity must be positive");
  const ref = await nextBatchRef(db);
  const id = await db.insert(
    `INSERT INTO production_batches (ref, recipe_id, planned_qty, status, created_by, notes)
     VALUES ($1, $2, $3, 'in_progress', $4, $5) RETURNING id`,
    [ref, input.recipeId, input.plannedQty, input.actor, input.notes ?? null],
  );
  return (await getBatch(db, id))!;
}

export async function getBatch(
  db: Db,
  id: number,
): Promise<TicketBatch | null> {
  const batch = await db.maybeOne<BatchSummary>(
    `SELECT b.*, r.name AS recipe_name FROM production_batches b
     JOIN recipes r ON r.id = b.recipe_id WHERE b.id = $1`,
    [id],
  );
  if (!batch) return null;
  return (await withDishItems(db, [batch]))[0];
}

/**
 * Complete a production run: lodge the material cost against every line used in
 * the run and draw the quantities down from stock. This is the manufacturing
 * ledger — every gram consumed is traceable to a batch and a cost posting.
 */
export async function completeBatch(
  db: Db,
  batchId: number,
  actor: string,
): Promise<{ batch: TicketBatch; postings: number; totalCostCents: number }> {
  const batch = await db.maybeOne<{
    id: number;
    recipe_id: number;
    planned_qty: number;
    status: string;
    kind: string;
    total_cost_cents: number;
  }>(
    "SELECT id, recipe_id, planned_qty, status, kind, total_cost_cents FROM production_batches WHERE id = $1",
    [batchId],
  );
  if (!batch) throw new Error("Batch not found");
  if (batch.status !== "in_progress")
    throw new Error("Batch has already been closed");
  void actor;

  if (batch.kind === "dish") {
    // A ticket's batch drew each dish's materials the moment the kitchen
    // started it, costed as it went. Closing it here only ends the run —
    // costing the recipe again would bill the same plates twice.
    await db.query(
      `UPDATE production_batches SET status = 'completed', completed_at = now(), notes = COALESCE(notes, $2)
        WHERE id = $1 AND status = 'in_progress'`,
      [batchId, `Completed by ${actor}`],
    );
    return {
      batch: (await getBatch(db, batchId))!,
      postings: 0,
      totalCostCents: Number(batch.total_cost_cents),
    };
  }

  const cost = await getRecipeCost(db, batch.recipe_id);
  const scale = batch.planned_qty / (cost.recipe.output_qty || 1);

  const total = await db.transaction(async (tx) => {
    let running = 0;
    for (const line of cost.lines) {
      const qty = Number((line.qty * scale).toFixed(4));
      const amount = Math.round(line.unit_cost_cents * qty);
      running += amount;
      await tx.query(
        `INSERT INTO cost_postings (batch_id, material_id, material_name, qty, unit, unit_cost_cents, amount_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          batchId,
          line.material_id,
          line.material_name,
          qty,
          line.unit,
          line.unit_cost_cents,
          amount,
        ],
      );
      await tx.query(
        "UPDATE materials SET stock_qty = GREATEST(0, stock_qty - $1) WHERE id = $2",
        [qty, line.material_id],
      );
    }
    await tx.query(
      "UPDATE production_batches SET status = 'completed', completed_at = now(), total_cost_cents = $1 WHERE id = $2",
      [running, batchId],
    );
    return running;
  });

  return {
    batch: (await getBatch(db, batchId))!,
    postings: cost.lines.length,
    totalCostCents: total,
  };
}

export async function cancelBatch(db: Db, batchId: number): Promise<void> {
  await db.query(
    "UPDATE production_batches SET status = 'cancelled', completed_at = now() WHERE id = $1 AND status = 'in_progress'",
    [batchId],
  );
}

export async function lowStockMaterials(
  db: Db,
  limit = 8,
): Promise<Material[]> {
  return db.query<Material>(
    `SELECT * FROM materials WHERE active AND stock_qty <= reorder_level
     ORDER BY (stock_qty - reorder_level) ASC LIMIT $1`,
    [limit],
  );
}

export async function materialUsage(db: Db, days = 30) {
  return db.query<{
    material_name: string;
    unit: string;
    qty: number;
    cost_cents: number;
    postings: number;
  }>(
    `SELECT material_name, unit, SUM(qty) AS qty, SUM(amount_cents) AS cost_cents, COUNT(*) AS postings
     FROM cost_postings WHERE posted_at >= now() - $1::interval
     GROUP BY material_id, material_name, unit ORDER BY cost_cents DESC`,
    [`${days} days`],
  );
}

export async function cogsTotals(db: Db, days = 1) {
  return db.one<{ cost_cents: number; batches: number }>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS cost_cents, COUNT(DISTINCT batch_id) AS batches
     FROM cost_postings WHERE posted_at >= now() - $1::interval`,
    [`${days} days`],
  );
}

/** The recipe that makes a given menu dish, if the dish has one. */
export async function recipeForMenuItem(
  db: Db,
  menuItemId: number,
): Promise<Recipe | null> {
  return db.maybeOne<Recipe>(
    `SELECT r.* FROM recipes r
      WHERE r.active AND r.menu_item_id = $1
        AND EXISTS (SELECT 1 FROM recipe_lines rl WHERE rl.recipe_id = r.id)
      ORDER BY r.id LIMIT 1`,
    [menuItemId],
  );
}

/**
 * Open — or join — the ticket's production run.
 *
 * Called the moment the chief taps Start on a ticket item. The FIRST item of an
 * order opens the ticket's batch: the dish's recipe becomes the batch, the
 * materials are drawn down and costed, and the run appears in the production
 * section without anybody having to key it in. Every later item of the SAME
 * order joins the SAME batch as another line, drawing its own recipe's
 * materials into it — so the production/preparation section reads one batch per
 * ticket with all of the ticket's dishes under it, and the batch closes when
 * the last of them is plated.
 *
 * Idempotent per order line — an item already cooking on the batch is returned
 * untouched, so a double tap cannot double-count the ingredients.
 */
export async function startDishBatch(
  db: Db,
  input: {
    orderId: number;
    orderItemId: number;
    orderCode?: string | null;
    itemName: string;
    menuItemId?: number | null;
    qty?: number;
    actor: string;
    notes?: string | null;
  },
): Promise<{ batch: TicketBatch; consumed: DishConsumption[] } | null> {
  // Is this item already cooking on an open batch — as its tracked line, or as
  // the batch's own first row from before lines were tracked?
  const cooking = await db.maybeOne<{ batch_id: number; line_status: string }>(
    `SELECT b.id AS batch_id, COALESCE(bi.status, 'preparing') AS line_status
       FROM production_batches b
       LEFT JOIN production_batch_items bi ON bi.batch_id = b.id AND bi.order_item_id = $1
      WHERE b.kind = 'dish' AND b.status = 'in_progress'
        AND (b.order_item_id = $1 OR bi.order_item_id = $1)
      ORDER BY bi.id DESC NULLS LAST, b.id DESC
      LIMIT 1`,
    [input.orderItemId],
  );
  if (cooking && cooking.line_status === "preparing") {
    return { batch: (await getBatch(db, cooking.batch_id))!, consumed: [] };
  }

  let recipe: Recipe | null = null;
  if (input.menuItemId) recipe = await recipeForMenuItem(db, input.menuItemId);
  if (!recipe) {
    // Fall back to a recipe named after the dish — some kitchens name the
    // recipe exactly as the dish, without linking the menu row.
    recipe = await db.maybeOne<Recipe>(
      `SELECT r.* FROM recipes r
        WHERE r.active AND lower(r.name) LIKE '%' || lower($1) || '%'
          AND EXISTS (SELECT 1 FROM recipe_lines rl WHERE rl.recipe_id = r.id)
        ORDER BY r.id LIMIT 1`,
      [input.itemName],
    );
  }
  if (!recipe) return null;

  const qty = Number(input.qty ?? 1) > 0 ? Number(input.qty) : 1;

  // The batch this item joins: the one it was already cooking on, or the
  // ticket's open batch. Only when neither exists does a new batch open.
  const batch = cooking
    ? await db.maybeOne<BatchSummary>(
        `SELECT b.*, r.name AS recipe_name FROM production_batches b
           JOIN recipes r ON r.id = b.recipe_id WHERE b.id = $1`,
        [cooking.batch_id],
      )
    : await db.maybeOne<BatchSummary>(
        `SELECT b.*, r.name AS recipe_name FROM production_batches b
           JOIN recipes r ON r.id = b.recipe_id
          WHERE b.order_id = $1 AND b.kind = 'dish' AND b.status = 'in_progress'
          ORDER BY b.id DESC LIMIT 1`,
        [input.orderId],
      );

  if (batch) {
    if (cooking) {
      // The item cooked once and the ticket kept cooking: re-open its line for
      // this cook and draw the recipe again.
      await db.query(
        `UPDATE production_batch_items SET status = 'preparing', started_at = now(), completed_at = NULL
          WHERE id = (
            SELECT id FROM production_batch_items
             WHERE batch_id = $1 AND order_item_id = $2
             ORDER BY id DESC LIMIT 1
          )`,
        [batch.id, input.orderItemId],
      );
    } else {
      // Batches opened before lines were tracked carry the first dish as their
      // own row — give it its line, so the batch completes only when every dish
      // on the ticket is done.
      if (batch.order_item_id) {
        const first = await db.maybeOne<{ id: number }>(
          "SELECT id FROM production_batch_items WHERE batch_id = $1 AND order_item_id = $2 LIMIT 1",
          [batch.id, batch.order_item_id],
        );
        if (!first) {
          await db.query(
            `INSERT INTO production_batch_items (batch_id, order_item_id, item_name, qty, recipe_id)
             VALUES ($1, $2, $3, $4, $5)`,
            [
              batch.id,
              batch.order_item_id,
              batch.item_name ?? input.itemName,
              Number(batch.planned_qty) || 1,
              batch.recipe_id,
            ],
          );
        }
      }
      await db.query(
        `INSERT INTO production_batch_items (batch_id, order_item_id, item_name, qty, recipe_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [batch.id, input.orderItemId, input.itemName, qty, recipe.id],
      );
    }
    await db.query(
      "UPDATE production_batches SET planned_qty = planned_qty + $1 WHERE id = $2",
      [qty, batch.id],
    );
    const consumed = await drawMaterials(db, batch.id, recipe.id, qty, input.actor, {
      orderId: input.orderId,
      note: `Kitchen — ${input.itemName}${input.orderCode ? ` (${input.orderCode})` : ""}`,
    });
    return { batch: (await getBatch(db, batch.id))!, consumed };
  }

  // First dish of the ticket: open the batch and its first line together.
  const ref = await nextBatchRef(db);
  const id = await db.insert(
    `INSERT INTO production_batches
       (ref, recipe_id, planned_qty, status, created_by, notes, kind, order_id, order_item_id, order_code, item_name)
     VALUES ($1, $2, $3, 'in_progress', $4, $5, 'dish', $6, $7, $8, $9) RETURNING id`,
    [
      ref,
      recipe.id,
      qty,
      input.actor,
      input.notes ?? null,
      input.orderId,
      input.orderItemId,
      input.orderCode ?? null,
      input.itemName,
    ],
  );
  await db.query(
    `INSERT INTO production_batch_items (batch_id, order_item_id, item_name, qty, recipe_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, input.orderItemId, input.itemName, qty, recipe.id],
  );
  const consumed = await drawMaterials(db, id, recipe.id, qty, input.actor, {
    orderId: input.orderId,
    note: `Kitchen — ${input.itemName}${input.orderCode ? ` (${input.orderCode})` : ""}`,
  });
  return { batch: (await getBatch(db, id))!, consumed };
}

export type DishConsumption = {
  material_id: number;
  material_name: string;
  qty: number;
  unit: string;
  stock_after: number;
  short: number;
};

/**
 * Draw a batch's materials down from stock and write the movement ledger.
 *
 * Stock is never allowed to go negative: if the kitchen does not have it, the
 * draw is capped at what is on hand, the shortfall is reported (so the counter
 * and admin see it as a purchase suggestion) and the costing still values the
 * full recipe qty — the dish was made either way.
 */
export async function drawMaterials(
  db: Db,
  batchId: number,
  recipeId: number,
  portions: number,
  actor: string,
  context: { orderId?: number | null; note?: string } = {},
): Promise<DishConsumption[]> {
  const cost = await getRecipeCost(db, recipeId);
  const scale = portions / (cost.recipe.output_qty || 1);
  const consumed: DishConsumption[] = [];
  await db.transaction(async (tx) => {
    let running = 0;
    for (const line of cost.lines) {
      const qty = Number((line.qty * scale).toFixed(4));
      if (qty <= 0) continue;
      const amount = Math.round(line.unit_cost_cents * qty);
      running += amount;
      const material = await tx.maybeOne<{ stock_qty: number; unit: string }>(
        "SELECT stock_qty, unit FROM materials WHERE id = $1 FOR UPDATE",
        [line.material_id],
      );
      const onHand = Number(material?.stock_qty ?? 0);
      const short = Math.max(0, Number((qty - onHand).toFixed(4)));
      const taken = Number(Math.min(onHand, qty).toFixed(4));
      const after = Number((onHand - taken).toFixed(4));
      await tx.query(
        "UPDATE materials SET stock_qty = $1 WHERE id = $2",
        [after, line.material_id],
      );
      await tx.query(
        `INSERT INTO cost_postings (batch_id, material_id, material_name, qty, unit, unit_cost_cents, amount_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [batchId, line.material_id, line.material_name, qty, line.unit, line.unit_cost_cents, amount],
      );
      await tx.query(
        `INSERT INTO material_movements
           (material_id, delta, stock_after, unit, reason, batch_id, order_id, actor, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          line.material_id,
          -taken,
          after,
          material?.unit ?? line.unit,
          context.orderId ? "order" : "recipe",
          batchId,
          context.orderId ?? null,
          actor,
          context.note ?? null,
        ],
      );
      consumed.push({
        material_id: line.material_id,
        material_name: line.material_name,
        qty,
        unit: material?.unit ?? line.unit ?? "unit",
        stock_after: after,
        short,
      });
    }
    await tx.query(
      "UPDATE production_batches SET total_cost_cents = total_cost_cents + $1 WHERE id = $2",
      [running, batchId],
    );
  });
  return consumed;
}

/**
 * The chief tapped Done on a ticket item: its line on the ticket's batch is
 * plated. The batch stays open while any other dish of the ticket is still
 * cooking, and closes itself when the last line goes out — one batch per
 * ticket, out once, not dish by dish.
 *
 * Idempotent — a line with no open batch (a dish without a recipe) simply does
 * nothing, and a batch already completed is left alone.
 */
export async function completeDishBatch(
  db: Db,
  orderItemId: number,
  actor: string,
): Promise<TicketBatch | null> {
  const line = await db.maybeOne<{ id: number; batch_id: number }>(
    `SELECT id, batch_id FROM production_batch_items
      WHERE order_item_id = $1 AND status = 'preparing'
      ORDER BY id DESC LIMIT 1`,
    [orderItemId],
  );
  if (line) {
    await db.query(
      `UPDATE production_batch_items SET status = 'ready', completed_at = now()
        WHERE id = $1 AND status = 'preparing'`,
      [line.id],
    );
    await closeBatchWhenLinesAreOut(db, line.batch_id, actor);
    return getBatch(db, line.batch_id);
  }
  // Batches opened before lines were tracked carry the item as their own row.
  // One with tracked lines is left alone: its lines already say what is out.
  const batch = await db.maybeOne<{ id: number }>(
    `SELECT b.id FROM production_batches b
      WHERE b.order_item_id = $1 AND b.kind = 'dish' AND b.status = 'in_progress'
        AND NOT EXISTS (SELECT 1 FROM production_batch_items bi WHERE bi.batch_id = b.id)
      ORDER BY b.id DESC LIMIT 1`,
    [orderItemId],
  );
  if (!batch) return null;
  await db.query(
    `UPDATE production_batches SET status = 'completed', completed_at = now(), notes = COALESCE(notes, $2)
      WHERE id = $1 AND status = 'in_progress'`,
    [batch.id, `Completed by ${actor}`],
  );
  return getBatch(db, batch.id);
}

/** A batch closes itself once none of its ticket lines are still cooking. */
async function closeBatchWhenLinesAreOut(
  db: Db,
  batchId: number,
  actor: string,
): Promise<void> {
  const open = await db.maybeOne<{ c: string | number }>(
    "SELECT COUNT(*) AS c FROM production_batch_items WHERE batch_id = $1 AND status = 'preparing'",
    [batchId],
  );
  if (Number(open?.c ?? 0) > 0) return;
  await db.query(
    `UPDATE production_batches SET status = 'completed', completed_at = now(), notes = COALESCE(notes, $2)
      WHERE id = $1 AND status = 'in_progress'`,
    [batchId, `Completed by ${actor}`],
  );
}

/** What a ticket's items have already consumed (for the kitchen's own display). */
export async function dishBatchesForOrder(
  db: Db,
  orderId: number,
): Promise<TicketBatch[]> {
  const batches = await db.query<BatchSummary>(
    `SELECT b.*, r.name AS recipe_name FROM production_batches b
       JOIN recipes r ON r.id = b.recipe_id
      WHERE b.order_id = $1 AND b.kind = 'dish'
      ORDER BY b.id ASC`,
    [orderId],
  );
  return withDishItems(db, batches);
}

/** Open production runs for the kitchen's "production" section (dish + prep). */
export async function openProductionRuns(
  db: Db,
  limit = 20,
): Promise<TicketBatch[]> {
  const batches = await db.query<BatchSummary>(
    `SELECT b.*, r.name AS recipe_name FROM production_batches b
       JOIN recipes r ON r.id = b.recipe_id
      WHERE b.status = 'in_progress'
      ORDER BY CASE WHEN b.kind = 'dish' THEN 0 ELSE 1 END, b.id DESC
      LIMIT $1`,
    [limit],
  );
  return withDishItems(db, batches);
}

export function newMaterialSku(): string {
  return `MAT-${randomUUID().slice(0, 6).toUpperCase()}`;
}
