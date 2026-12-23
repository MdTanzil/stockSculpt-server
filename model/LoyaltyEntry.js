const mongoose = require("mongoose");

// One loyalty-points ledger entry for a customer (identified by phone
// number within a shop). Earn entries carry `remaining` — the points
// from that earn that are still unspent — and an expiry date one year
// after earning. Redeeming deducts from earn entries oldest-expiry
// first (FEFO, like stock batches) and records the allocations on the
// redeem entry so cancelling the sale can put the points back.
const loyaltyEntrySchema = new mongoose.Schema({
  shop: { type: mongoose.Schema.Types.ObjectId, ref: "Shop", required: true },
  // Normalized phone (digits, BD numbers as 01XXXXXXXXX) — see
  // normalizePhone in utils/loyalty.js.
  phone: { type: String, required: true, trim: true },
  type: {
    type: String,
    enum: ["earn", "redeem", "reverse"],
    required: true,
  },
  // Earn: points earned. Redeem/reverse: points taken or clawed back.
  points: { type: Number, required: true },
  // Earn entries only: unspent remainder of this earn.
  remaining: { type: Number, default: 0 },
  // Earn entries only: when the remaining points expire.
  expiresAt: { type: Date },
  // The order that earned / redeemed / was reversed.
  order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
  // Redeem entries only: which earn entries funded the redemption,
  // so a cancelled sale can restore them exactly.
  allocations: [
    {
      entry: { type: mongoose.Schema.Types.ObjectId, ref: "LoyaltyEntry" },
      points: { type: Number, required: true },
    },
  ],
  createdAt: { type: Date, default: Date.now },
});

loyaltyEntrySchema.index({ shop: 1, phone: 1, type: 1, expiresAt: 1 });

module.exports = mongoose.model("LoyaltyEntry", loyaltyEntrySchema);
