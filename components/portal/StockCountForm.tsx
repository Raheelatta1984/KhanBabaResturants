"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * A physical stock count, right in the stock-on-hand row.
 *
 * The kitchen counts what is actually on the shelf and types it in — the
 * difference is written to the movement ledger as a `count`, so a miscount is
 * always visible after the fact.
 */
export function StockCountForm({
  materialId,
  unit,
  current,
}: {
  materialId: number;
  unit: string;
  current: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(String(current));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/ops/procurement", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "count",
          materialId,
          countedQty: Number(value),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not record the count");
      setOpen(false);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not record the count");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>
        Count
      </button>
    );
  }

  return (
    <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
      <input
        className="input"
        style={{ width: 84, padding: "4px 6px" }}
        type="number"
        step="0.001"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <span className="tiny muted">{unit}</span>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={save}>
        {busy ? "…" : "Save"}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
        ×
      </button>
      {message ? <span className="tiny" style={{ color: "var(--red)" }}>{message}</span> : null}
    </div>
  );
}
