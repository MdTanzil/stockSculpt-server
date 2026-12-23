const LoyaltyEntry = require("../model/LoyaltyEntry");
const Order = require("../model/Order");

// Customer loyalty points, supershop style (rules set by the owner):
// - Earn 1 point for every full 100 of a completed order's paid total
//   (after any points discount), when the order carries a customer
//   phone number.
// - Redeem in blocks of 100 points for 75 off; at least 100 points
//   are needed to redeem at all, and the discount never exceeds the
//   bill.
// - Points expire one year after they are earned. Redeeming spends
//   the earliest-expiring points first (FEFO, like stock batches).
// - Cancelling or deleting a completed order claws back the points it
//   earned (whatever is still unspent) and restores the points it
//   redeemed to their original earn entries.
//
// Amounts are in the shop's currency units (the POS prices in $ today;
// the rule reads the same in taka: 100 spent = 1 point, 100 points =
// 75 off).

const EARN_PER = 100; // spend this much to earn 1 point
const REDEEM_BLOCK = 100; // points per redemption block
const REDEEM_VALUE = 75; // discount per block
const EXPIRY_DAYS = 365;

// Canonical phone key: digits only, Bangladeshi numbers folded to the
// local 01XXXXXXXXX form so 01712345678, +8801712345678 and
// 880 1712-345678 all land on the same loyalty account. Returns ""
// when there is nothing usable.
const normalizePhone = (phone) => {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("880") && digits.length === 13) {
    digits = `0${digits.slice(3)}`;
  }
  return digits.length >= 6 ? digits : "";
};

// A valid Bangladeshi mobile number after normalization:
// 01[3-9] followed by 8 digits (01712345678).
const isValidBdPhone = (phone) => /^01[3-9]\d{8}$/.test(normalizePhone(phone));

const pointsForAmount = (amount) =>
  Math.max(0, Math.floor((Number(amount) || 0) / EARN_PER));

// Discount for redeeming `points`, or an error string. Redemption is
// whole blocks only, at least one block, and never more than the
// bill or the customer's balance.
const redeemPlan = ({ points, balance, billTotal }) => {
  const requested = Number(points) || 0;
  if (requested === 0) return { points: 0, discount: 0 };
  if (!Number.isInteger(requested) || requested % REDEEM_BLOCK !== 0) {
    return {
      error: `Points can be redeemed in blocks of ${REDEEM_BLOCK} (minimum ${REDEEM_BLOCK}).`,
    };
  }
  if (requested > balance) {
    return {
      error: `Customer has ${balance} points — cannot redeem ${requested}.`,
    };
  }
  const discount = (requested / REDEEM_BLOCK) * REDEEM_VALUE;
  if (discount > billTotal) {
    return {
      error: `Redeeming ${requested} points (${discount} off) exceeds the bill total.`,
    };
  }
  return { points: requested, discount };
};

const expiryFrom = (date = new Date()) =>
  new Date(date.getTime() + EXPIRY_DAYS * 24 * 60 * 60 * 1000);

// Unexpired earn entries for a customer, earliest expiry first.
const liveEarnEntries = (shop, phone, now = new Date()) =>
  LoyaltyEntry.find({
    shop,
    phone,
    type: "earn",
    remaining: { $gt: 0 },
    expiresAt: { $gt: now },
  }).sort({ expiresAt: 1, createdAt: 1 });

const getBalance = async (shop, phone) => {
  const normalized = normalizePhone(phone);
  if (!normalized) return { phone: "", balance: 0, expiringSoon: 0 };
  const entries = await liveEarnEntries(shop, normalized);
  const soonLimit = Date.now() + 30 * 24 * 60 * 60 * 1000;
  return {
    phone: normalized,
    balance: entries.reduce((sum, entry) => sum + entry.remaining, 0),
    expiringSoon: entries
      .filter((entry) => entry.expiresAt.getTime() <= soonLimit)
      .reduce((sum, entry) => sum + entry.remaining, 0),
    nextExpiry: entries.length ? entries[0].expiresAt : null,
  };
};

// Balances for every phone in a shop at once (Customers page):
// { [normalizedPhone]: { balance, expiringSoon, nextExpiry } }.
const getBalancesByPhone = async (shop) => {
  const entries = await LoyaltyEntry.find({
    shop,
    type: "earn",
    remaining: { $gt: 0 },
    expiresAt: { $gt: new Date() },
  }).sort({ expiresAt: 1, createdAt: 1 });
  const soonLimit = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const byPhone = {};
  for (const entry of entries) {
    const row =
      byPhone[entry.phone] ||
      (byPhone[entry.phone] = {
        balance: 0,
        expiringSoon: 0,
        nextExpiry: entry.expiresAt,
      });
    row.balance += entry.remaining;
    if (entry.expiresAt.getTime() <= soonLimit) {
      row.expiringSoon += entry.remaining;
    }
  }
  return byPhone;
};

// Credit the points a completed order earns. No phone or under the
// earn threshold means no entry. Returns the points earned.
const earnForOrder = async (order) => {
  const phone = normalizePhone(order.customerPhone);
  const points = pointsForAmount(order.totalPrice);
  if (!phone || points === 0) return 0;
  await LoyaltyEntry.create({
    shop: order.shop,
    phone,
    type: "earn",
    points,
    remaining: points,
    expiresAt: expiryFrom(),
    order: order._id,
  });
  return points;
};

// Spend points for a sale: deduct FEFO from live earn entries and
// record the redeem entry with its allocations. The caller validates
// with redeemPlan first; this re-checks the balance while deducting
// and rolls its own deductions back if the balance fell short (two
// counters redeeming at once).
const redeemForOrder = async ({ shop, phone, points, orderId }) => {
  const normalized = normalizePhone(phone);
  const entries = await liveEarnEntries(shop, normalized);
  const allocations = [];
  let left = points;
  for (const entry of entries) {
    if (left === 0) break;
    const take = Math.min(entry.remaining, left);
    const updated = await LoyaltyEntry.findOneAndUpdate(
      { _id: entry._id, remaining: { $gte: take } },
      { $inc: { remaining: -take } },
      { new: true }
    );
    if (!updated) continue;
    allocations.push({ entry: entry._id, points: take });
    left -= take;
  }
  if (left > 0) {
    // Roll back partial deductions — the redemption did not happen.
    for (const allocation of allocations) {
      await LoyaltyEntry.updateOne(
        { _id: allocation.entry },
        { $inc: { remaining: allocation.points } }
      );
    }
    return { error: "Not enough loyalty points." };
  }
  await LoyaltyEntry.create({
    shop,
    phone: normalized,
    type: "redeem",
    points,
    order: orderId,
    allocations,
  });
  return { points };
};

// Undo an order's loyalty effects when it stops being a completed
// sale (cancelled or deleted): restore redeemed points to their
// original earn entries, and claw back whatever of its earned points
// is still unspent. Points already spent elsewhere cannot be clawed
// back — the balance never goes negative.
const reverseOrderLoyalty = async (order) => {
  const phone = normalizePhone(order.customerPhone);
  if (!phone) return;

  const redeemEntry = await LoyaltyEntry.findOne({
    order: order._id,
    type: "redeem",
  });
  if (redeemEntry) {
    for (const allocation of redeemEntry.allocations) {
      // Only restore points whose earn still stands: if the order
      // that earned them was itself cancelled/deleted, its points
      // were clawed back and must not resurrect here.
      const earnEntry = await LoyaltyEntry.findById(allocation.entry);
      if (!earnEntry) continue;
      const earnOrder = earnEntry.order
        ? await Order.findById(earnEntry.order).select("orderStatus")
        : null;
      if (!earnOrder || earnOrder.orderStatus !== "completed") continue;
      await LoyaltyEntry.updateOne(
        { _id: allocation.entry },
        { $inc: { remaining: allocation.points } }
      );
    }
    await LoyaltyEntry.deleteOne({ _id: redeemEntry._id });
  }

  const earnEntry = await LoyaltyEntry.findOne({
    order: order._id,
    type: "earn",
  });
  if (earnEntry && earnEntry.remaining > 0) {
    await LoyaltyEntry.create({
      shop: order.shop,
      phone,
      type: "reverse",
      points: earnEntry.remaining,
      order: order._id,
    });
    earnEntry.remaining = 0;
    await earnEntry.save();
  }
};

module.exports = {
  EARN_PER,
  REDEEM_BLOCK,
  REDEEM_VALUE,
  EXPIRY_DAYS,
  normalizePhone,
  isValidBdPhone,
  pointsForAmount,
  redeemPlan,
  expiryFrom,
  getBalance,
  getBalancesByPhone,
  earnForOrder,
  redeemForOrder,
  reverseOrderLoyalty,
};
