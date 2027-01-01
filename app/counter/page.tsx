import Link from "next/link";
import { requireRole } from "@/lib/auth/guard";
import { getDb } from "@/lib/db";
import {
  getOrderItems,
  listOrders,
  orderStats,
  type OrderRow,
} from "@/lib/orders";
import { CHANNEL_LABELS } from "@/lib/pricing";
import { minutesSince } from "@/lib/time";
import { money } from "@/lib/money";
import { PortalNav } from "@/components/portal/PortalNav";
import { PurchaseSuggestionsPanel } from "@/components/portal/PurchaseSuggestionsPanel";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { ConfirmOrderButton } from "@/components/portal/ConfirmOrderButton";
import { ClaimLinkButton } from "@/components/portal/ClaimLinkButton";
import { OpsButton } from "@/components/portal/OpsButton";
import { Icon } from "@/components/Icon";
import { StatusBadge } from "@/components/ui";
import {
  dineInStats,
  parkedOrders,
  paidAwaitingAcceptance,
  tableBillsDue,
} from "@/lib/dine-in";
import { buildLabel } from "@/lib/build";

export const dynamic = "force-dynamic";

async function itemsFor(orderId: number) {
  return getOrderItems(await getDb(), orderId);
}

const FOCUS_STYLE = {
  borderColor: "rgba(243,171,63,0.75)",
  boxShadow: "0 0 0 2px rgba(243,171,63,0.22)",
} as const;

/**
 * One tile in the counter's metric row. When there is an order behind the
 * number the tile is a link that carries the staff straight to that order —
 * the counter asked for exactly that: click a metric, land on the ticket.
 */
function MetricCard({
  label,
  value,
  hint,
  colour,
  code,
  raw = false,
}: {
  label: string;
  value: number | string;
  hint: string;
  colour?: string;
  code: string | null;
  raw?: boolean;
}) {
  const body = (
    <>
      <span>{label}</span>
      <b style={{ color: colour }}>
        {raw ? value : value}
      </b>
      <small>{hint}</small>
      {code ? (
        <small style={{ color: "var(--blue)" }}>
          Open {code} <Icon name="arrow" size={11} />
        </small>
      ) : null}
    </>
  );
  if (!code) return <div className="stat-card">{body}</div>;
  return (
    <Link
      href={`/counter?focus=${code}#order-${code}`}
      className="stat-card stat-card-link"
      title={`Open order ${code}`}
    >
      {body}
    </Link>
  );
}

export default async function CounterPage({
  searchParams,
}: {
  searchParams: Promise<{ focus?: string }>;
}) {
  const session = await requireRole(["admin", "manager", "counter"]);
  const { focus } = await searchParams;
  const db = await getDb();
  const [
    pending,
    kitchen,
    ready,
    stats,
    paidToday,
    parked,
    paidReady,
    dineIn,
    musicPending,
    chatPending,
  ] = await Promise.all([
    listOrders(db, { status: ["pending_confirm"], limit: 20 }),
    listOrders(db, { status: ["confirmed", "preparing"], limit: 16 }),
    listOrders(db, { status: ["ready", "awaiting_collection"], limit: 16 }),
    orderStats(db),
    db.one<{ total: number; code: string | null }>(
      `SELECT COALESCE(SUM(total_cents), 0) AS total,
              (SELECT code FROM orders WHERE payment_status = 'paid' AND created_at::date = CURRENT_DATE ORDER BY updated_at DESC LIMIT 1) AS code
         FROM orders WHERE payment_status = 'paid' AND created_at::date = CURRENT_DATE`,
    ),
    parkedOrders(db),
    paidAwaitingAcceptance(db),
    dineInStats(db),
    db.one<{ c: number }>("SELECT COUNT(*) AS c FROM music_requests WHERE status = 'pending'"),
    db.one<{ c: number }>("SELECT COUNT(*) AS c FROM chat_conversations WHERE status = 'waiting' AND updated_at >= now() - interval '7 days'"),
  ]);
  const tableDue = await tableBillsDue(db);

  return (
    <div className="portal">
      <PortalNav name={session.name} role={session.role} build={buildLabel()} />
      <AutoRefresh intervalMs={7000} />
      <main className="container portal-main">
        <div className="page-head">
          <div>
            <h1>Counter</h1>
            <p>
              Accept orders, take payment and route the ticket to the kitchen.
              Everything here updates live.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link href="/kitchen" className="btn btn-outline btn-sm">
              Kitchen display <Icon name="arrow" size={14} />
            </Link>
            <Link href="/counter/chat" className="btn btn-ghost btn-sm">Guest chat {chatPending.c > 0 ? <span className="badge badge-amber">{chatPending.c}</span> : null}</Link>
            <Link href="/counter/customers" className="btn btn-ghost btn-sm">
              <Icon name="user" size={14} /> Customers
            </Link>
            <Link href="/counter/music" className="btn btn-ghost btn-sm">
              <Icon name="play" size={14} /> Music
              {musicPending.c > 0 ? <span className="badge badge-amber" style={{ marginLeft: 6 }}>{musicPending.c}</span> : null}
            </Link>
            <Link href="/delivery" className="btn btn-ghost btn-sm">
              Delivery desk
            </Link>
          </div>
        </div>

        {/* Each number is the way in to the order it counts: click a metric and
            the page jumps to that ticket (?focus= highlights and scrolls). */}
        <div className="stat-grid">
          <MetricCard
            label="Paid — accept now"
            value={paidReady.length}
            colour={paidReady.length > 0 ? "var(--green)" : undefined}
            hint="Payment cleared, kitchen waiting"
            code={paidReady[0]?.code ?? null}
          />
          <MetricCard
            label="Table bills parked"
            value={parked.length}
            colour={parked.length > 0 ? "var(--accent)" : undefined}
            hint={`${money(dineIn.dueCents)} due at the counter`}
            code={parked[0]?.code ?? null}
          />
          <MetricCard
            label="Awaiting confirmation"
            value={stats.pending}
            colour={stats.pending > 0 ? "var(--accent)" : undefined}
            hint="Accept to release to kitchen"
            code={pending[0]?.code ?? null}
          />
          <MetricCard
            label="In the kitchen"
            value={stats.kitchen}
            hint="Confirmed or cooking"
            code={kitchen[0]?.code ?? null}
          />
          <MetricCard
            label="Ready / collection"
            value={ready.length}
            hint="Hand to customer or courier"
            code={ready[0]?.code ?? null}
          />
          <MetricCard
            label="Collected today"
            value={money(paidToday.total)}
            hint={`${stats.unpaid} unpaid tickets`}
            code={paidToday.code ?? null}
            raw
          />
        </div>

        <section style={{ marginBottom: 30 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 12,
            }}
          >
            <h2 style={{ fontSize: "1.25rem" }}>Awaiting confirmation</h2>
            <span className="tiny muted">{pending.length} ticket(s)</span>
          </div>

          {pending.length === 0 ? (
            <div className="card empty" style={{ padding: 30 }}>
              <div className="icon">
                <Icon name="check" size={24} />
              </div>
              <b>All caught up</b>
              <p className="small">
                New orders will appear here the moment they are placed.
              </p>
            </div>
          ) : (
            <div className="grid grid-2">
              {await Promise.all(
                pending.map(async (order: OrderRow) => {
                  const items = await itemsFor(order.id);
                  return (
                    <article
                      key={order.id}
                      id={`order-${order.code}`}
                      data-order-id={order.id}
                      className="panel"
                      style={
                        order.code === focus
                          ? FOCUS_STYLE
                          : {
                              borderColor:
                                order.status === "pending_confirm"
                                  ? "rgba(243,171,63,0.28)"
                                  : undefined,
                            }
                      }
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 10,
                          flexWrap: "wrap",
                        }}
                      >
                        <div>
                          <div
                            style={{
                              display: "flex",
                              gap: 8,
                              alignItems: "center",
                              flexWrap: "wrap",
                            }}
                          >
                            <b>{order.code}</b>
                            <span className="badge">
                              {CHANNEL_LABELS[order.channel]}
                            </span>
                            <StatusBadge
                              status={order.payment_status}
                              label={
                                order.payment_status === "paid"
                                  ? "Paid"
                                  : "Unpaid"
                              }
                            />
                            {order.source === "whatsapp" ? (
                              <span className="badge badge-green">WhatsApp</span>
                            ) : null}
                            {order.parked ? <span className="badge badge-amber">Parked</span> : null}
                          </div>
                          <div className="tiny muted" style={{ marginTop: 6 }}>
                            {order.customer_name}
                            {order.table_id ? ` · Table order` : ""} ·{" "}
                            {minutesSince(order.created_at)} min ago
                            {order.priority ? " · PRIORITY" : ""}
                          </div>
                        </div>
                        <div style={{ textAlign: "right" }}>
                          <div className="strong">
                            {money(order.total_cents)}
                          </div>
                          <div className="tiny muted">
                            {order.payment_method === "online"
                              ? "Online"
                              : "At counter"}
                          </div>
                        </div>
                      </div>

                      <div className="ticket-items" style={{ marginTop: 12 }}>
                        {items.map((item) => (
                          <div key={item.id} className="ticket-item">
                            <span className="qty">{item.qty}×</span>
                            <span className="nm">{item.name}</span>
                            <span className="sz">
                              {item.variant_label}
                              {item.spice_level
                                ? ` · ${item.spice_level.replace("_", " ")}`
                                : ""}
                            </span>
                          </div>
                        ))}
                      </div>

                      {order.notes ? (
                        <div
                          className="notice tiny"
                          style={{ marginBottom: 10 }}
                        >
                          {order.notes}
                        </div>
                      ) : null}

                      <div
                        style={{
                          display: "flex",
                          gap: 8,
                          flexWrap: "wrap",
                          alignItems: "center",
                        }}
                      >
                        <ConfirmOrderButton
                          orderId={order.id}
                          code={order.code}
                        />
                        <ClaimLinkButton
                          orderId={order.id}
                          hasEmail={Boolean(order.email)}
                        />
                        {order.payment_status !== "paid" ? (
                          <OpsButton
                            endpoint={`/api/ops/orders/${order.id}`}
                            payload={{ action: "payment-link" }}
                            className="btn btn-outline btn-sm"
                            successMessage="Payment link sent on WhatsApp"
                          >
                            Send pay link
                          </OpsButton>
                        ) : null}
                        {order.payment_status !== "paid" ? (
                          <>
                            <OpsButton
                              endpoint={`/api/ops/orders/${order.id}`}
                              payload={{ action: "paid", method: "cash" }}
                              className="btn btn-green btn-sm"
                            >
                              Mark cash paid
                            </OpsButton>
                            <OpsButton
                              endpoint={`/api/ops/orders/${order.id}`}
                              payload={{ action: "paid", method: "card" }}
                              className="btn btn-outline btn-sm"
                            >
                              Card paid
                            </OpsButton>
                          </>
                        ) : null}
                        <OpsButton
                          endpoint={`/api/ops/orders/${order.id}`}
                          payload={{
                            action: "cancel",
                            reason: "Cancelled at the counter",
                          }}
                          className="btn btn-ghost btn-sm"
                          confirmMessage={`Cancel ${order.code}?`}
                        >
                          Cancel
                        </OpsButton>
                      </div>
                    </article>
                  );
                }),
              )}
            </div>
          )}
        </section>

        {paidReady.length > 0 ? (
          <section style={{ marginBottom: 30 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 12,
              }}
            >
              <h2 style={{ fontSize: "1.25rem" }}>Paid — accept and send to kitchen</h2>
              <span className="tiny muted">
                WhatsApp orders whose payment landed. Accepting is what releases the ticket.
              </span>
            </div>
            <div className="grid grid-2">
              {paidReady.map((order) => (
                <article
                  key={order.id}
                  id={`order-${order.code}`}
                  className="panel"
                  style={
                    order.code === focus
                      ? FOCUS_STYLE
                      : { borderColor: "rgba(95,211,154,0.3)" }
                  }
                >
                  <div className="row" style={{ justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                    <div>
                      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                        <b>{order.code}</b>
                        <span className="badge">{CHANNEL_LABELS[order.channel]}</span>
                        <StatusBadge status="paid" label="Paid" />
                        {order.source === "whatsapp" ? <span className="badge badge-green">WhatsApp</span> : null}
                      </div>
                      <div className="tiny muted" style={{ marginTop: 6 }}>
                        {order.customer_name} · {money(order.total_cents)} · {minutesSince(order.created_at)} min ago
                      </div>
                    </div>
                    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                      <ConfirmOrderButton orderId={order.id} code={order.code} />
                      <OpsButton
                        endpoint={`/api/ops/orders/${order.id}`}
                        payload={{ action: "feedback-invite", channel: "link" }}
                        className="btn btn-ghost btn-sm"
                        successMessage="Feedback link ready"
                      >
                        Feedback link
                      </OpsButton>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}

        {(parked.length > 0 || tableDue.length > 0) ? (
          <section style={{ marginBottom: 30 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 12,
              }}
            >
              <h2 style={{ fontSize: "1.25rem" }}>Table &amp; dine-in bills</h2>
              <span className="tiny muted">
                Payment is taken at the counter after the meal. Parking keeps the bill open.
              </span>
            </div>
            <div className="grid grid-2">
              {[...parked, ...tableDue.filter((order) => !parked.some((held) => held.id === order.id))].map((order) => (
                <article
                  key={order.id}
                  id={`order-${order.code}`}
                  className="panel"
                  style={
                    order.code === focus
                      ? FOCUS_STYLE
                      : {
                          borderColor: order.parked
                            ? "rgba(243,171,63,0.3)"
                            : undefined,
                        }
                  }
                >
                  <div className="row" style={{ justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                    <div>
                      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                        <b>{order.code}</b>
                        <span className="badge">{CHANNEL_LABELS[order.channel]}</span>
                        <StatusBadge status={order.status} />
                        {order.parked ? (
                          <span className="badge badge-amber">Parked</span>
                        ) : (
                          <StatusBadge status={order.payment_status} label={order.payment_status === "paid" ? "Paid" : "Payment due"} />
                        )}
                      </div>
                      <div className="tiny muted" style={{ marginTop: 6 }}>
                        {order.customer_name}
                        {order.table_id ? " · at the table" : ""} · {money(order.total_cents)}
                        {order.party_size ? ` · ${order.party_size} guest(s)` : ""}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                      {!order.parked ? (
                        <OpsButton
                          endpoint={`/api/ops/orders/${order.id}`}
                          payload={{ action: "park", reason: "Guest finishing the meal" }}
                          className="btn btn-outline btn-sm"
                          successMessage="Parked"
                        >
                          Park bill
                        </OpsButton>
                      ) : null}
                      {order.payment_status !== "paid" ? (
                        <>
                          <OpsButton
                            endpoint={`/api/ops/orders/${order.id}`}
                            payload={{ action: "payment-link" }}
                            className="btn btn-outline btn-sm"
                            successMessage="Payment link sent"
                          >
                            Pay link
                          </OpsButton>
                          <OpsButton
                            endpoint={`/api/ops/orders/${order.id}`}
                            payload={{ action: "settle-table", method: "cash" }}
                            className="btn btn-green btn-sm"
                            confirmMessage={`Settle ${order.code} for ${money(order.total_cents)} cash and close the table?`}
                            successMessage="Settled"
                          >
                            Cash &amp; close
                          </OpsButton>
                          <OpsButton
                            endpoint={`/api/ops/orders/${order.id}`}
                            payload={{ action: "settle-table", method: "card" }}
                            className="btn btn-primary btn-sm"
                            confirmMessage={`Settle ${order.code} for ${money(order.total_cents)} by card and close the table?`}
                            successMessage="Settled"
                          >
                            Card &amp; close
                          </OpsButton>
                        </>
                      ) : (
                        <OpsButton
                          endpoint={`/api/ops/orders/${order.id}`}
                          payload={{ action: "feedback-invite", channel: "whatsapp" }}
                          className="btn btn-green btn-sm"
                          successMessage="Feedback link sent"
                        >
                          Feedback
                        </OpsButton>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}

        <section style={{ marginBottom: 30 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 12,
            }}
          >
            <h2 style={{ fontSize: "1.25rem" }}>In the kitchen</h2>
            <span className="tiny muted">Live from the kitchen display</span>
          </div>
          {kitchen.length === 0 ? (
            <p className="small muted">Nothing cooking right now.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Channel</th>
                    <th>Items</th>
                    <th>Progress</th>
                    <th>Elapsed</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {await Promise.all(
                    kitchen.map(async (order) => {
                      const items = await itemsFor(order.id);
                      const readyItems = items.filter(
                        (item) => item.prep_state === "ready",
                      ).length;
                      return (
                        <tr key={order.id}>
                          <td>
                            <b>{order.code}</b>
                            <div className="tiny muted">
                              {order.customer_name}
                            </div>
                          </td>
                          <td>
                            <span className="tag">
                              {CHANNEL_LABELS[order.channel]}
                            </span>
                            {order.priority ? (
                              <div
                                className="badge badge-amber"
                                style={{ marginTop: 4 }}
                              >
                                Priority
                              </div>
                            ) : null}
                          </td>
                          <td>
                            {readyItems}/{items.length} ready
                          </td>
                          <td style={{ minWidth: 110 }}>
                            <div className="bar-mini">
                              <i style={{ width: `${order.progress}%` }} />
                            </div>
                            <div className="tiny muted">{order.progress}%</div>
                          </td>
                          <td>
                            {minutesSince(
                              order.kitchen_started_at ?? order.created_at,
                            )}{" "}
                            min
                          </td>
                          <td>
                            <OpsButton
                              endpoint={`/api/ops/orders/${order.id}`}
                              payload={{ action: "ready" }}
                              className="btn btn-outline btn-sm"
                            >
                              Bump ready
                            </OpsButton>
                          </td>
                        </tr>
                      );
                    }),
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 12,
            }}
          >
            <h2 style={{ fontSize: "1.25rem" }}>Ready &amp; collection</h2>
            <Link
              href="/delivery"
              className="tiny"
              style={{ color: "var(--accent)" }}
            >
              Delivery desk →
            </Link>
          </div>
          {ready.length === 0 ? (
            <p className="small muted">No packed orders waiting.</p>
          ) : (
            <div className="grid grid-2">
              {await Promise.all(
                ready.map(async (order) => {
                  const items = await itemsFor(order.id);
                  return (
                    <article
                      key={order.id}
                      id={`order-${order.code}`}
                      className="panel"
                      style={order.code === focus ? FOCUS_STYLE : undefined}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 10,
                          flexWrap: "wrap",
                        }}
                      >
                        <div>
                          <div
                            style={{
                              display: "flex",
                              gap: 8,
                              alignItems: "center",
                              flexWrap: "wrap",
                            }}
                          >
                            <b>{order.code}</b>
                            <span className="badge">
                              {CHANNEL_LABELS[order.channel]}
                            </span>
                            <StatusBadge status={order.status} />
                          </div>
                          <div className="tiny muted" style={{ marginTop: 6 }}>
                            {order.customer_name} · {items.length} item(s) ·{" "}
                            {money(order.total_cents)} ·{" "}
                            {order.payment_status === "paid"
                              ? "paid"
                              : "PAYMENT DUE"}
                          </div>
                        </div>
                        <div>
                          {order.channel === "delivery" ? (
                            <Link
                              href="/delivery"
                              className="btn btn-outline btn-sm"
                            >
                              Courier desk
                            </Link>
                          ) : order.channel === "pickup" ? (
                            <OpsButton
                              endpoint={`/api/ops/orders/${order.id}`}
                              payload={{ action: "collected" }}
                              className="btn btn-green btn-sm"
                              successMessage="Collection confirmed"
                            >
                              Mark collected
                            </OpsButton>
                          ) : (
                            <OpsButton
                              endpoint={`/api/ops/orders/${order.id}`}
                              payload={{ action: "served" }}
                              className="btn btn-green btn-sm"
                              successMessage="Marked served"
                            >
                              Mark served
                            </OpsButton>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                }),
              )}
            </div>
          )}
        </section>

        <PurchaseSuggestionsPanel role={session.role} />
      </main>
    </div>
  );
}
