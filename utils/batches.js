// Stock batches (lots) for expiry tracking. In a real shop the same
// product arrives in different cartons with different expiry dates, so
// expiry lives on batches, not on the product: a product carries an
// optional `batches` array of { quantity, expiryDate, receivedAt }.
//
// Rules that keep everything consistent:
// - Batch tracking is optional. A product with no batches behaves
//   exactly as before; `stock` is the only quantity.
// - When batches exist, their quantities sum to `stock`. Every path
//   that moves stock maintains that: editing batches sets stock to
//   the batch total, editing stock directly reconciles the batches,
//   sales deduct FEFO (earliest expiry first, undated batches last),
//   restores go back into the earliest-expiry batch, and receiving a
//   purchase order adds a batch (dated when the PO line carries an
//   expiry date, undated otherwise).
// - An expiry date is a calendar day, sent as "YYYY-MM-DD" and stored
//   at UTC noon of that day, so reading it back in any timezone
//   (UTC-12 to UTC+12) still lands on the same calendar date. A plain
//   UTC-midnight date would show as the previous day west of UTC.

const MAX_BATCHES = 100;

// Parse a "YYYY-MM-DD" calendar day (or any valid date value) into
// the stored form. Returns a Date, or null when the value is empty
// ("no expiry date") or not a real date.
const parseExpiryDate = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
  if (match) {
    const [, year, month, day] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day, 12));
    // Reject overflow dates like 2026-02-31, which Date.UTC would
    // silently roll into March.
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return date;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

// Returns an error string, or null when valid. An empty/missing value
// means "no expiry date" and is always valid. A date in the past is
// allowed on purpose: already-expired stock is exactly what the
// expired badge exists to surface.
const expiryError = (expiryDate) => {
  if (expiryDate === undefined || expiryDate === null || expiryDate === "") {
    return null;
  }
  if (!parseExpiryDate(expiryDate)) {
    return "Expiry date must be a valid date (YYYY-MM-DD).";
  }
  return null;
};

// The calendar day of a stored expiry date as "YYYY-MM-DD", or null.
const expiryDateOnly = (value) => {
  const date = parseExpiryDate(value);
  return date ? date.toISOString().slice(0, 10) : null;
};

// Validate + clean a batches array sent by the client. Returns
// { batches } with plain { quantity, expiryDate?, receivedAt? }
// objects, or { error } with a user-facing message. Zero-quantity
// rows are dropped (a batch the user emptied in the form); batches
// depleted by sales stay in the database until the next edit, so
// restores can still land in them.
const normalizeBatches = (input) => {
  if (!Array.isArray(input)) {
    return { error: "Batches must be a list of quantity and expiry date." };
  }
  if (input.length > MAX_BATCHES) {
    return { error: `A product can have at most ${MAX_BATCHES} batches.` };
  }
  const batches = [];
  for (const entry of input) {
    if (!entry || typeof entry !== "object") {
      return { error: "Each batch needs a quantity." };
    }
    const quantity = Number(entry.quantity);
    if (!Number.isInteger(quantity) || quantity < 0) {
      return {
        error: "Each batch quantity must be a whole number of 0 or more.",
      };
    }
    const badExpiry = expiryError(entry.expiryDate);
    if (badExpiry) return { error: badExpiry };
    if (quantity === 0) continue;
    const batch = { quantity };
    const expiryDate = parseExpiryDate(entry.expiryDate);
    if (expiryDate) batch.expiryDate = expiryDate;
    const receivedAt = entry.receivedAt
      ? new Date(entry.receivedAt)
      : null;
    if (receivedAt && !Number.isNaN(receivedAt.getTime())) {
      batch.receivedAt = receivedAt;
    }
    batches.push(batch);
  }
  return { batches };
};

const batchesTotal = (batches) =>
  (batches || []).reduce((sum, batch) => sum + (Number(batch.quantity) || 0), 0);

// FEFO order: earliest expiry first, batches without an expiry date
// last. Returns a new array of references into the original, so
// mutating quantities through it updates the stored batches.
const fefoOrder = (batches) =>
  [...(batches || [])].sort((a, b) => {
    const aTime = a.expiryDate ? new Date(a.expiryDate).getTime() : Infinity;
    const bTime = b.expiryDate ? new Date(b.expiryDate).getTime() : Infinity;
    return aTime - bTime;
  });

// Deduct `quantity` units FEFO-style, mutating batch quantities in
// place. Deducts only what the batches hold (untracked stock beyond
// the batch total is left alone). Returns the amount deducted.
const deductFefo = (batches, quantity) => {
  let remaining = Number(quantity) || 0;
  for (const batch of fefoOrder(batches)) {
    if (remaining <= 0) break;
    const available = Number(batch.quantity) || 0;
    const taken = Math.min(available, remaining);
    if (taken > 0) {
      batch.quantity = available - taken;
      remaining -= taken;
    }
  }
  return (Number(quantity) || 0) - remaining;
};

// Add `quantity` units as stock: merges into an existing batch with
// the same expiry day (or the undated batch when no date is given),
// otherwise pushes a new batch. No-op for an empty batches array is
// NOT assumed — callers decide whether batch tracking applies.
const addToBatches = (batches, quantity, expiryDate) => {
  const qty = Number(quantity) || 0;
  if (qty <= 0) return;
  const date = parseExpiryDate(expiryDate);
  const day = date ? date.toISOString().slice(0, 10) : null;
  const existing = (batches || []).find(
    (batch) => expiryDateOnly(batch.expiryDate) === day
  );
  if (existing) {
    existing.quantity = (Number(existing.quantity) || 0) + qty;
    return;
  }
  const batch = { quantity: qty, receivedAt: new Date() };
  if (date) batch.expiryDate = date;
  batches.push(batch);
};

// Give units back (order cancelled/deleted, edit removed items):
// they return to the earliest-expiry batch — the one FEFO would have
// taken them from — even if that batch is currently empty. Products
// without batches are untouched.
const restoreToBatches = (batches, quantity) => {
  if (!batches || batches.length === 0) return;
  const qty = Number(quantity) || 0;
  if (qty <= 0) return;
  const [earliest] = fefoOrder(batches);
  earliest.quantity = (Number(earliest.quantity) || 0) + qty;
};

// Make the batch total match a directly-edited stock figure: extra
// stock lands in the undated batch, missing stock is deducted FEFO.
const reconcileBatches = (batches, newTotal) => {
  if (!batches || batches.length === 0) return;
  const diff = (Number(newTotal) || 0) - batchesTotal(batches);
  if (diff > 0) addToBatches(batches, diff, null);
  else if (diff < 0) deductFefo(batches, -diff);
};

module.exports = {
  MAX_BATCHES,
  parseExpiryDate,
  expiryError,
  expiryDateOnly,
  normalizeBatches,
  batchesTotal,
  fefoOrder,
  deductFefo,
  addToBatches,
  restoreToBatches,
  reconcileBatches,
};
