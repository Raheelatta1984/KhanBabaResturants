/**
 * What a staff screen says out loud — the pure vocabulary for the spoken
 * alert (see StaffAlertWatcher in the browser).
 *
 * The sound the administrator chose gets attention. The spoken line is what
 * lets a counter or kitchen screen tell somebody who is NOT standing in front
 * of it what has just happened, to whom, and what they need to do next:
 *
 *   "Attention counter, Ayesha from Mount Druitt. We have received a new
 *    order for click and collect, order K B dash 1 0 4 2. One chicken biryani,
 *    hot, one garlic naan. Total eighty-four dollars. Payment due at the
 *    counter."
 *
 * Every fact in that sentence is real: the order's own channel, address,
 * items, total and payment status. Nothing is invented and nothing is
 * truncated silently — a long order is spoken in full because a kitchen needs
 * to hear all of it, and the banner underneath is the short version.
 *
 * This module is deliberately pure (no database, no React, no browser APIs) so
 * the exact same text can be unit-tested against a real order row.
 */
import type { AlertEventType } from "./alerts";

/**
 * The channel as it is spoken. Kept here rather than imported from lib/pricing
 * because this module is bundled into the browser (the staff screen speaks
 * from it) and lib/pricing pulls the database driver in with it.
 */
const SPOKEN_CHANNEL: Record<string, string> = {
  delivery: "delivery",
  pickup: "click and collect",
  dine_in: "dine in",
  table: "table order",
};

/** One item on the order being announced. */
export type SpokenItem = {
  name: string;
  variantLabel?: string | null;
  qty: number;
  spiceLevel?: string | null;
  notes?: string | null;
};

/** Everything the spoken line may mention, already read from the order. */
export type SpokenOrderFacts = {
  code: string;
  channel: string;
  customerName: string;
  /** Street address and/or suburb, when the order has one. */
  location?: string | null;
  tableName?: string | null;
  subtotalCents: number;
  totalCents: number;
  paymentStatus: string;
  paymentMethod: string;
  items: SpokenItem[];
  notes?: string | null;
};

/** Turn one fact into words a voice can read cleanly. */
function words(value: string | null | undefined): string {
  return (value ?? "").replace(/[—–]/g, " - ").replace(/\s+/g, " ").trim();
}

/** "K B dash 1 0 4 2" — an order code, read so it is not swallowed as a word. */
export function speakOrderCode(code: string): string {
  const clean = words(code).toUpperCase();
  const letters = clean.replace(/[^A-Z]/g, "");
  const digits = clean.replace(/[^0-9]/g, "");
  const head = letters.split("").join(" ");
  const tail = digits.split("").join(" ");
  return [head, tail].filter(Boolean).join(" dash ");
}

/** "80 dollars and 50 cents" / "eighty four dollars" — currency, spoken. */
export function speakMoney(cents: number | null | undefined): string {
  const whole = Math.round((cents ?? 0) / 100);
  const remainder = Math.abs(Math.round(cents ?? 0) % 100);
  const dollars = `${whole} ${whole === 1 ? "dollar" : "dollars"}`;
  if (remainder === 0) return dollars;
  const c = `${remainder} ${remainder === 1 ? "cent" : "cents"}`;
  return `${dollars} and ${c}`;
}

/** "1 chicken biryani" / "3 garlic naan" — one line per item, in full. */
export function speakItem(item: SpokenItem): string {
  const parts = [`${item.qty}`];
  parts.push(words(item.name) || "item");
  const variant = words(item.variantLabel);
  if (variant) parts.push(variant);
  const spice = words(item.spiceLevel).replace(/_/g, " ");
  if (spice) parts.push(spice);
  let line = parts.join(" ");
  const note = words(item.notes);
  if (note) line += `, note: ${note}`;
  return line;
}

/** "click and collect" — the channel as it is said, not as it is stored. */
export function speakChannel(channel: string): string {
  return SPOKEN_CHANNEL[channel] ?? "order";
}

/** Is this order already paid, or is the money taken at the counter? */
export function speakPayment(facts: SpokenOrderFacts): string {
  if (facts.paymentStatus === "paid") {
    return "Paid online, already settled, do not ask for payment.";
  }
  if (facts.paymentStatus === "refunded") {
    return "This order has been refunded.";
  }
  if (facts.channel === "table" || facts.channel === "dine_in") {
    return "Payment due at the counter after the meal.";
  }
  return "Payment due at the counter, collect the money before handover.";
}

/**
 * The full spoken announcement for an alert.
 *
 * `staffName` is the login the device is signed in as — addressing the person
 * by name is what makes this a personal instruction rather than a beep.
 * Returns null for an alert type that has nothing to say (never the case for
 * the five order alerts, but the signature stays total).
 */
export function speakStaffAlert(
  eventType: AlertEventType,
  facts: SpokenOrderFacts,
  staffName?: string | null,
): string | null {
  const who = words(staffName);
  const greeting = who ? `${who}, ` : "";
  const customer = words(facts.customerName) || "a customer";
  const where = words(facts.location);
  const place = where ? ` from ${where}` : "";
  const code = speakOrderCode(facts.code);
  const channel = speakChannel(facts.channel);
  const items = facts.items.map(speakItem);
  const itemsLine = items.length > 0 ? items.join(". ") + "." : "";
  const orderNote = words(facts.notes);

  switch (eventType) {
    case "counter_new_order": {
      const parts = [
        `${greeting}attention counter. We have received a new order for ${channel}.`,
        `Customer ${customer}${place}.`,
        `Order ${code}.`,
        itemsLine,
        orderNote ? `Customer note: ${orderNote}.` : "",
        `Total ${speakMoney(facts.totalCents)}.`,
        speakPayment(facts),
        "Please accept the order so the kitchen can start.",
      ];
      return parts.filter(Boolean).join(" ");
    }
    case "kitchen_new_ticket": {
      const parts = [
        `${greeting}attention kitchen. We have received a new order request for preparation.`,
        `Order ${code}, ${channel}, for ${customer}.`,
        `Please prepare ${itemsLine}`,
        orderNote ? `Customer note: ${orderNote}.` : "",
        "Start each item as you put it on, and mark it ready when it is plated.",
      ];
      return parts.filter(Boolean).join(" ");
    }
    case "delivery_ready": {
      const parts = [
        `${greeting}attention delivery desk.`,
        `Order ${code} for ${customer} is packed and ready for a courier.`,
        place ? `Deliver to${place}.` : "",
        "Request a courier for this order.",
      ];
      return parts.filter(Boolean).join(" ");
    }
    case "collection_ready": {
      const parts = [
        `${greeting}attention click and collect.`,
        `Order ${code} for ${customer} is packed and ready for collection at the counter.`,
        speakPayment(facts),
      ];
      return parts.filter(Boolean).join(" ");
    }
    case "ready_to_serve": {
      const parts = [
        `${greeting}attention counter.`,
        `Order ${code} for ${customer}${facts.tableName ? ` at ${words(facts.tableName)}` : ""} is ready to serve.`,
        "Take it to the table now.",
      ];
      return parts.filter(Boolean).join(" ");
    }
    default:
      return null;
  }
}

/** Voice rate for a busy room: a touch slower than default so names read clearly. */
export const STAFF_SPEECH_RATE = 0.95;
/** Slightly louder than default; the browser's own volume still applies. */
export const STAFF_SPEECH_PITCH = 1;

/** Parse the `speech` blob stored on an alert row, defensively. */
export function parseSpokenFacts(json: string | null | undefined): SpokenOrderFacts | null {
  if (!json) return null;
  try {
    const raw = JSON.parse(json) as Partial<SpokenOrderFacts>;
    if (!raw || typeof raw !== "object") return null;
    return {
      code: String(raw.code ?? ""),
      channel: String(raw.channel ?? ""),
      customerName: String(raw.customerName ?? ""),
      location: raw.location ?? null,
      tableName: raw.tableName ?? null,
      subtotalCents: Number(raw.subtotalCents ?? 0),
      totalCents: Number(raw.totalCents ?? 0),
      paymentStatus: String(raw.paymentStatus ?? "unpaid"),
      paymentMethod: String(raw.paymentMethod ?? "counter"),
      items: Array.isArray(raw.items)
        ? raw.items.map((item) => ({
            name: String(item?.name ?? ""),
            variantLabel: item?.variantLabel ?? null,
            qty: Number(item?.qty ?? 1),
            spiceLevel: item?.spiceLevel ?? null,
            notes: item?.notes ?? null,
          }))
        : [],
      notes: raw.notes ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * The two things the banner must shout, whatever else it says: where the
 * customer is (or which table) and whether the money has already been paid.
 */
export function alertHighlight(facts: SpokenOrderFacts | null): {
  place: string | null;
  payment: string;
  paymentTone: "paid" | "due" | "refunded";
} {
  if (!facts) return { place: null, payment: "", paymentTone: "due" };
  const place =
    words(facts.location) ||
    words(facts.tableName) ||
    (facts.channel === "pickup" ? "Click & collect at the counter" : null);
  if (facts.paymentStatus === "paid") {
    return { place, payment: "Paid online — don't ask for payment", paymentTone: "paid" };
  }
  if (facts.paymentStatus === "refunded") {
    return { place, payment: "Refunded", paymentTone: "refunded" };
  }
  if (facts.channel === "table" || facts.channel === "dine_in") {
    return { place, payment: "Pay at the counter after the meal", paymentTone: "due" };
  }
  return { place, payment: "PAY AT COUNTER — collect before handover", paymentTone: "due" };
}
