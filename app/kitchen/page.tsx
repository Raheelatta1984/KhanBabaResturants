import Link from "next/link";
import { requireRole } from "@/lib/auth/guard";
import { getDb } from "@/lib/db";
import {
  getOrderItems,
  listOrders,
  type OrderItemRow,
  type OrderRow,
} from "@/lib/orders";
import { CHANNEL_LABELS } from "@/lib/pricing";
import { cogsTotals, lowStockMaterials } from "@/lib/production";
import { minutesSince } from "@/lib/time";
import { money } from "@/lib/money";
import { PortalNav } from "@/components/portal/PortalNav";
import { openProductionRuns } from "@/lib/production";
import { PurchaseSuggestionsPanel } from "@/components/portal/PurchaseSuggestionsPanel";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { OpsButton } from "@/components/portal/OpsButton";
import { StartBatchForm } from "@/components/portal/StartBatchForm";
import { Icon } from "@/components/Icon";
import { StatusBadge } from "@/components/ui";
import { buildLabel } from "@/lib/build";

export const dynamic = "force-dynamic";

type TicketRecipe = {
  menu_item_id: number | null;
  recipe_name: string;
  prep_minutes: number;
  notes: string | null;
  lines: { id: number; qty: number; unit: string | null; material_name: string }[];
};

function Ticket({
  order,
  items,
  focus,
  recipes,
}: {
  order: OrderRow;
  items: OrderItemRow[];
  focus: string;
  recipes: Map<number, TicketRecipe>;
}) {
  const readyCount = items.filter((item) => item.prep_state === "ready").length;
  const elapsed = minutesSince(
    order.kitchen_started_at ?? order.confirmed_at ?? order.created_at,
  );
  const isLate = elapsed > 25;
  const allReady = readyCount === items.length;

  return (
    <article
      className={`ticket ${order.channel}`}
      style={{
        borderColor: order.code === focus ? "rgba(243,171,63,0.65)" : undefined,
        boxShadow:
          order.code === focus ? "0 0 0 2px rgba(243,171,63,0.18)" : undefined,
      }}
    >
      <div className="ticket-head">
        <div>
          <div className="ticket-code">{order.code}</div>
          <div className="ticket-meta">
            <span>{CHANNEL_LABELS[order.channel]}</span>
            {order.table_id ? <span>Table</span> : null}
            <span style={{ color: isLate ? "var(--red)" : undefined }}>
              {elapsed} min
            </span>
            {order.priority ? (
              <span
                className="badge badge-amber"
                style={{ padding: "1px 6px" }}
              >
                Priority
              </span>
            ) : null}
          </div>
        </div>
        <span className="badge badge-muted">
          {readyCount}/{items.length}
        </span>
      </div>

      <div className="ticket-items">
        {items.map((item) => (
          <div
            key={item.id}
            style={{ borderTop: "1px solid var(--line)", paddingTop: 6 }}
          >
            <div className="ticket-item">
              <span className="qty">{item.qty}×</span>
              <span className="nm">{item.name}</span>
              <span className="sz">{item.variant_label}</span>
            </div>
            <div
              style={{
                display: "flex",
                gap: 6,
                alignItems: "center",
                marginTop: 4,
                paddingLeft: 26,
              }}
            >
              <span className="sz" style={{ minWidth: 64 }}>
                {item.spice_level ? item.spice_level.replace("_", " ") : "—"}
              </span>
              <div className="prep-toggle">
                <OpsButton
                  endpoint={`/api/ops/orders/${order.id}`}
                  payload={{
                    action: "item",
                    itemId: item.id,
                    state: "preparing",
                  }}
                  className="btn btn-ghost"
                  title="Start this item"
                >
                  Start
                </OpsButton>
                <OpsButton
                  endpoint={`/api/ops/orders/${order.id}`}
                  payload={{ action: "item", itemId: item.id, state: "ready" }}
                  className="btn btn-ghost"
                  title="Mark this item ready"
                >
                  Done
                </OpsButton>
              </div>
              <span
                className={`badge ${item.prep_state === "ready" ? "badge-green" : item.prep_state === "preparing" ? "badge-amber" : "badge-muted"}`}
                style={{ marginLeft: "auto" }}
              >
                {item.prep_state}
              </span>
            </div>
            {item.notes ? (
              <div
                className="tiny"
                style={{
                  color: "var(--accent)",
                  paddingLeft: 26,
                  marginTop: 3,
                }}
              >
                {item.notes}
              </div>
            ) : null}
            {item.item_id && recipes.get(item.item_id) ? (
              <details
                className="recipe-steps"
                style={{ paddingLeft: 26, marginTop: 4 }}
              >
                <summary
                  className="tiny"
                  style={{ cursor: "pointer", color: "var(--muted)" }}
                >
                  Recipe steps ·{" "}
                  {recipes.get(item.item_id)!.prep_minutes} min ·{" "}
                  {recipes.get(item.item_id)!.lines.length} material(s)
                </summary>
                <div className="tiny" style={{ marginTop: 4 }}>
                  <b>{recipes.get(item.item_id)!.recipe_name}</b>
                  <ol style={{ margin: "4px 0 0 16px", paddingLeft: 12 }}>
                    {recipes.get(item.item_id)!.lines.map((line) => (
                      <li key={line.id}>
                        {line.qty} {line.unit ?? ""} {line.material_name}
                      </li>
                    ))}
                  </ol>
                  {recipes.get(item.item_id)!.notes ? (
                    <div className="muted" style={{ marginTop: 4 }}>
                      {recipes.get(item.item_id)!.notes}
                    </div>
                  ) : null}
                </div>
              </details>
            ) : null}
          </div>
        ))}
      </div>

      {order.notes ? (
        <div className="tiny muted" style={{ marginBottom: 8 }}>
          Note: {order.notes}
        </div>
      ) : null}

      <div className="ticket-actions">
        <OpsButton
          endpoint={`/api/ops/orders/${order.id}`}
          payload={{ action: "ready" }}
          className={`btn ${allReady ? "btn-primary" : "btn-outline"} btn-sm`}
          successMessage="Packed — sent to the next station"
        >
          <Icon name="check" size={13} /> Bump ticket
        </OpsButton>
        <Link
          href={`/kitchen?focus=${order.code}`}
          className="btn btn-ghost btn-sm"
          title="Highlight this ticket on the kitchen display"
        >
          Open ticket
        </Link>
        <Link
          href={`/order/${order.code}`}
          className="btn btn-ghost btn-sm"
          target="_blank"
          rel="noreferrer"
        >
          Customer view
        </Link>
      </div>
    </article>
  );
}

export default async function KitchenPage({
  searchParams,
}: {
  searchParams: Promise<{ focus?: string }>;
}) {
  const session = await requireRole(["admin", "manager", "kitchen"]);
  const { focus } = await searchParams;
  const db = await getDb();

  const [queued, cooking, packed, recipes, batches, cogs, lowStock, dishRecipes, runs] =
    await Promise.all([
      listOrders(db, { status: ["confirmed"], limit: 30 }),
      listOrders(db, { status: ["preparing"], limit: 30 }),
      listOrders(db, { status: ["ready", "awaiting_collection"], limit: 20 }),
      db.query<{
        id: number;
        name: string;
        output_unit: string;
        prep_minutes: number;
      }>(
        "SELECT id, name, output_unit, prep_minutes FROM recipes WHERE active ORDER BY name",
      ),
      db.query<{
        id: number;
        ref: string;
        planned_qty: number;
        started_at: string;
        notes: string | null;
        recipe_name: string;
        output_unit: string;
      }>(
        `SELECT b.id, b.ref, b.planned_qty, b.started_at, b.notes, r.name AS recipe_name, r.output_unit
       FROM production_batches b JOIN recipes r ON r.id = b.recipe_id
       WHERE b.status = 'in_progress' ORDER BY b.id DESC LIMIT 8`,
      ),
      cogsTotals(db, 1),
      lowStockMaterials(db, 4),
      db.query<{
        id: number;
        recipe_id: number;
        menu_item_id: number | null;
        name: string;
        prep_minutes: number;
        notes: string | null;
      }>(
        `SELECT r.id, r.id AS recipe_id, r.menu_item_id, r.name, r.prep_minutes, r.notes
           FROM recipes r
          WHERE r.active AND r.menu_item_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM recipe_lines rl WHERE rl.recipe_id = r.id)
          ORDER BY r.id`,
      ),
      openProductionRuns(db, 30),
    ]);

  // Recipe lines for every dish on the kitchen display — the steps the chief
  // reads, and the same lines the production section draws from stock.
  const recipeLines = await db.query<{
    id: number;
    recipe_id: number;
    qty: number;
    unit: string | null;
    material_name: string;
  }>(
    `SELECT rl.id, rl.recipe_id, rl.qty, rl.unit, m.name AS material_name
       FROM recipe_lines rl JOIN materials m ON m.id = rl.material_id
      ORDER BY rl.id`,
  );
  const linesByRecipe = new Map<number, typeof recipeLines>();
  for (const line of recipeLines) {
    const list = linesByRecipe.get(line.recipe_id) ?? [];
    list.push(line);
    linesByRecipe.set(line.recipe_id, list);
  }
  const recipesByMenuItem = new Map<number, TicketRecipe>();
  for (const recipe of dishRecipes) {
    if (!recipe.menu_item_id || recipesByMenuItem.has(recipe.menu_item_id)) continue;
    recipesByMenuItem.set(recipe.menu_item_id, {
      menu_item_id: recipe.menu_item_id,
      recipe_name: recipe.name,
      prep_minutes: recipe.prep_minutes,
      notes: recipe.notes,
      lines: linesByRecipe.get(recipe.id) ?? [],
    });
  }

  const columns = [
    {
      key: "queued",
      title: "Queue",
      orders: queued,
      hint: "Accepted at counter",
    },
    {
      key: "cooking",
      title: "On the fire",
      orders: cooking,
      hint: "In preparation",
    },
    {
      key: "packed",
      title: "Packed / ready",
      orders: packed,
      hint: "Awaiting pickup or courier",
    },
  ];

  // One batch fetch for every ticket's items (one round trip per order, in parallel).
  const ticketItems = new Map<number, OrderItemRow[]>();
  await Promise.all(
    columns.flatMap((column) =>
      column.orders.map(async (order) => {
        ticketItems.set(order.id, await getOrderItems(db, order.id));
      }),
    ),
  );

  return (
    <div className="portal">
      <PortalNav name={session.name} role={session.role} build={buildLabel()} />
      <AutoRefresh intervalMs={8000} />
      <main className="container portal-main">
        <div className="page-head">
          <div>
            <h1>Kitchen display</h1>
            <p>
              Orders auto-route here once the counter accepts. Tick items as
              they are prepared — customers see the same percentage.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <span className="badge badge-amber">
              {queued.length + cooking.length} open tickets
            </span>
            <Link href="/counter" className="btn btn-ghost btn-sm">
              Counter
            </Link>
          </div>
        </div>

        <div className="queue-grid">
          {columns.map((column) => (
            <section key={column.key} className="queue-col">
              <header>
                <div>
                  <h3>{column.title}</h3>
                  <div className="tiny" style={{ color: "var(--muted-2)" }}>
                    {column.hint}
                  </div>
                </div>
                <span className="queue-count">{column.orders.length}</span>
              </header>
              {column.orders.length === 0 ? (
                <div
                  className="tiny"
                  style={{ color: "var(--muted-2)", padding: "20px 4px" }}
                >
                  Nothing here.
                </div>
              ) : (
                column.orders.map((order) => (
                  <Ticket
                    key={order.id}
                    order={order}
                    items={ticketItems.get(order.id) ?? []}
                    focus={focus ?? ""}
                    recipes={recipesByMenuItem}
                  />
                ))
              )}
            </section>
          ))}
        </div>

        <div className="panel" style={{ marginTop: 24 }}>
          <div className="panel-head">
            <div>
              <h3>
                <Icon name="flame" size={16} /> In production now
              </h3>
              <span className="tiny muted">
                One batch per ticket: the first item the chief starts opens it,
                every other item of the same order joins the same batch, and it
                closes itself when the ticket's last dish is done. Materials are
                drawn from stock as each dish starts.
              </span>
            </div>
            <span className="badge badge-amber">{runs.length} open</span>
          </div>
          {runs.length === 0 ? (
            <p className="small muted">
              Nothing in production. Start an item on a ticket and it appears here.
            </p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Batch</th>
                    <th>Dishes on the ticket</th>
                    <th>For</th>
                    <th>Qty</th>
                    <th>Started</th>
                    <th>Cost so far</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => {
                    const portions = run.items.reduce(
                      (sum, dish) => sum + Number(dish.qty),
                      0,
                    );
                    return (
                      <tr key={run.id}>
                        <td>
                          <b className="small">{run.ref}</b>
                          <div className="tiny muted">
                            {run.kind === "dish" ? "Ticket batch" : "Prep run"}
                          </div>
                        </td>
                        <td className="small">
                          {run.items.length > 0 ? (
                            <div style={{ display: "grid", gap: 3 }}>
                              {run.items.map((dish) => (
                                <div
                                  key={dish.id}
                                  style={{
                                    display: "flex",
                                    gap: 6,
                                    alignItems: "center",
                                  }}
                                >
                                  <span className="qty">{dish.qty}×</span>
                                  <span>{dish.item_name}</span>
                                  {dish.status === "ready" ? (
                                    <span
                                      className="badge badge-green"
                                      style={{ padding: "1px 6px" }}
                                    >
                                      plated
                                    </span>
                                  ) : null}
                                </div>
                              ))}
                            </div>
                          ) : (
                            <>
                              {run.item_name ?? run.recipe_name}
                              {run.item_name && run.item_name !== run.recipe_name ? (
                                <div className="tiny muted">{run.recipe_name}</div>
                              ) : null}
                            </>
                          )}
                        </td>
                        <td className="tiny">
                          {run.order_code ? (
                            <Link
                              href={`/kitchen?focus=${run.order_code}`}
                              style={{ color: "var(--accent)" }}
                            >
                              {run.order_code}
                            </Link>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="tiny">
                          {run.items.length > 1
                            ? `${portions} · ${run.items.length} dish(es)`
                            : run.planned_qty}
                        </td>
                        <td className="tiny">{minutesSince(run.started_at)} min ago</td>
                        <td className="tiny">{money(run.total_cost_cents)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="panel" style={{ marginTop: 24 }}>
          <div className="panel-head">
            <h3>
              <Icon name="box" size={16} /> Production — naan, roti &amp; prep
            </h3>
            <span className="tiny muted">
              Material costs are lodged as each batch is completed
            </span>
          </div>

          <StartBatchForm recipes={recipes} />

          <div style={{ marginTop: 18 }}>
            {batches.length === 0 ? (
              <p className="small muted">No open production runs.</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Batch</th>
                      <th>Recipe</th>
                      <th>Qty</th>
                      <th>Started</th>
                      <th>Notes</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {batches.map((batch) => (
                      <tr key={batch.id}>
                        <td>
                          <b>{batch.ref}</b>
                        </td>
                        <td>{batch.recipe_name}</td>
                        <td>
                          {batch.planned_qty} {batch.output_unit}
                        </td>
                        <td>{minutesSince(batch.started_at)} min ago</td>
                        <td className="tiny muted">{batch.notes}</td>
                        <td>
                          <div style={{ display: "flex", gap: 6 }}>
                            <OpsButton
                              endpoint="/api/ops/production"
                              payload={{
                                action: "complete",
                                batchId: batch.id,
                              }}
                              className="btn btn-green btn-sm"
                              confirmMessage="Complete this batch and post material costs?"
                              successMessage="Batch completed — costs posted"
                            >
                              Complete
                            </OpsButton>
                            <OpsButton
                              endpoint="/api/ops/production"
                              payload={{ action: "cancel", batchId: batch.id }}
                              className="btn btn-ghost btn-sm"
                              confirmMessage="Cancel this batch?"
                            >
                              Cancel
                            </OpsButton>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="grid grid-3" style={{ marginTop: 18, gap: 12 }}>
            <div className="stat-card">
              <span>COGS posted today</span>
              <b>{money(cogs.cost_cents)}</b>
              <small>{cogs.batches} batch(es)</small>
            </div>
            <div className="stat-card" style={{ gridColumn: "span 2" }}>
              <span>Low stock</span>
              <div
                style={{
                  display: "flex",
                  gap: 8,
                  flexWrap: "wrap",
                  marginTop: 6,
                }}
              >
                {lowStock.length === 0 ? (
                  <small>Everything above reorder level.</small>
                ) : null}
                {lowStock.map((material) => (
                  <span key={material.id} className="badge badge-red">
                    {material.name}: {material.stock_qty}
                    {material.unit}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="notice" style={{ marginTop: 18 }}>
          <Icon name="sparkle" size={15} />
          <span>
            Kitchen screen tip: mark individual items as you plate them. The
            customer progress bar moves from 20% to 78% as items are ticked,
            then hits 85% when the ticket is bumped.
          </span>
        </div>

        <PurchaseSuggestionsPanel role={session.role} />
      </main>
    </div>
  );
}
