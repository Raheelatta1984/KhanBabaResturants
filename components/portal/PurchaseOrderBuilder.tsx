"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { money } from "@/lib/money";

export type BuilderSuggestion = {
  materialId: number;
  name: string;
  unit: string;
  packQty: number;
  packCostCents: number;
  suggestedPacks: number;
  vendorId: number | null;
  vendorName: string | null;
  vendorPlu: string | null;
  vendorBarcode: string | null;
  description: string;
  reason: string;
  onHand: number;
};

/**
 * The purchase suggestion list, with a tick and a pack count per line.
 *
 * A purchase order goes to one vendor, because that is who it is sent to, so
 * the list is grouped by the primary vendor and each group raises its own
 * order. Lines with no vendor are shown but cannot be ordered until the
 * material has a primary vendor — which is the point of vendor management.
 */
export function PurchaseOrderBuilder({
  suggestions,
  vendors,
}: {
  suggestions: BuilderSuggestion[];
  vendors: { value: string; label: string }[];
}) {
  const router = useRouter();
  const [packs, setPacks] = useState<Record<number, number>>(() =>
    Object.fromEntries(suggestions.map((s) => [s.materialId, s.suggestedPacks])),
  );
  const [selected, setSelected] = useState<Record<number, boolean>>(() =>
    Object.fromEntries(suggestions.map((s) => [s.materialId, Boolean(s.vendorId)])),
  );
  const [vendorOverride, setVendorOverride] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const groups = useMemo(() => {
    const map = new Map<number, { vendorId: number; vendorName: string; lines: BuilderSuggestion[] }>();
    for (const suggestion of suggestions) {
      const vendorId = Number(vendorOverride[suggestion.materialId] ?? suggestion.vendorId ?? 0);
      if (!vendorId) continue;
      const existing = map.get(vendorId);
      const line = { ...suggestion, vendorId };
      if (existing) existing.lines.push(line);
      else
        map.set(vendorId, {
          vendorId,
          vendorName:
            vendors.find((v) => Number(v.value) === vendorId)?.label ?? suggestion.vendorName ?? `Vendor ${vendorId}`,
          lines: [line],
        });
    }
    return [...map.values()];
  }, [suggestions, vendorOverride, vendors]);

  const total = suggestions.reduce(
    (sum, s) => (selected[s.materialId] ? sum + (packs[s.materialId] ?? 0) * s.packCostCents : sum),
    0,
  );

  async function raiseOrder(group: { vendorId: number; vendorName: string; lines: BuilderSuggestion[] }) {
    const chosen = group.lines.filter((line) => selected[line.materialId]);
    if (chosen.length === 0) {
      setMessage({ kind: "err", text: "Tick at least one line for this vendor." });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/ops/procurement", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "purchase-order",
          order: {
            vendorId: group.vendorId,
            lines: chosen.map((line) => ({
              materialId: line.materialId,
              packs: packs[line.materialId] ?? line.suggestedPacks,
              packQty: line.packQty,
              packCostCents: line.packCostCents,
              description: line.description,
              vendorPlu: line.vendorPlu,
              vendorBarcode: line.vendorBarcode,
            })),
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not raise the order");
      setMessage({ kind: "ok", text: `Purchase order raised for ${group.vendorName}.` });
      router.refresh();
    } catch (error) {
      setMessage({ kind: "err", text: error instanceof Error ? error.message : "Could not raise the order" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th />
              <th>Material</th>
              <th>Why</th>
              <th>On hand</th>
              <th>Order packs</th>
              <th>Pack cost</th>
              <th>Vendor</th>
              <th>Line total</th>
            </tr>
          </thead>
          <tbody>
            {suggestions.map((suggestion) => {
              const count = packs[suggestion.materialId] ?? suggestion.suggestedPacks;
              const vendorId = vendorOverride[suggestion.materialId] ?? String(suggestion.vendorId ?? "");
              return (
                <tr key={suggestion.materialId}>
                  <td>
                    <input
                      type="checkbox"
                      checked={Boolean(selected[suggestion.materialId])}
                      onChange={(event) =>
                        setSelected((prev) => ({
                          ...prev,
                          [suggestion.materialId]: event.target.checked,
                        }))
                      }
                    />
                  </td>
                  <td>
                    <b className="small">{suggestion.name}</b>
                    <div className="tiny muted">
                      {suggestion.vendorPlu ? `PLU ${suggestion.vendorPlu}` : ""}
                      {suggestion.vendorBarcode ? ` · ${suggestion.vendorBarcode}` : ""}
                    </div>
                  </td>
                  <td className="tiny">{suggestion.reason}</td>
                  <td className="tiny">
                    {suggestion.onHand} {suggestion.unit}
                  </td>
                  <td>
                    <input
                      className="input"
                      style={{ width: 70, padding: "3px 6px" }}
                      type="number"
                      min={1}
                      step="1"
                      value={count}
                      onChange={(event) =>
                        setPacks((prev) => ({
                          ...prev,
                          [suggestion.materialId]: Math.max(1, Number(event.target.value) || 0),
                        }))
                      }
                    />
                    <span className="tiny muted">
                      {" "}
                      × {suggestion.packQty} {suggestion.unit}
                    </span>
                  </td>
                  <td className="tiny">{money(suggestion.packCostCents)}</td>
                  <td>
                    <select
                      className="select"
                      style={{ minWidth: 140, padding: "3px 6px" }}
                      value={vendorId}
                      onChange={(event) =>
                        setVendorOverride((prev) => ({
                          ...prev,
                          [suggestion.materialId]: event.target.value,
                        }))
                      }
                    >
                      <option value="">— choose —</option>
                      {vendors.map((vendor) => (
                        <option key={vendor.value} value={vendor.value}>
                          {vendor.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="small">{money(count * suggestion.packCostCents)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div
        style={{
          display: "flex",
          gap: 8,
          marginTop: 12,
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <b className="small">Selected total {money(total)}</b>
        {groups.map((group) => (
          <button
            key={group.vendorId}
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => raiseOrder(group)}
          >
            Raise order to {group.vendorName} (
            {group.lines.filter((line) => selected[line.materialId]).length})
          </button>
        ))}
        {message ? (
          <span
            className="tiny"
            style={{ color: message.kind === "ok" ? "var(--green)" : "var(--red)" }}
          >
            {message.text}
          </span>
        ) : null}
      </div>
    </div>
  );
}
