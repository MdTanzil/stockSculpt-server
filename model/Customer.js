const mongoose = require("mongoose");

// A customer registered at the counter (name + phone) before or
// without a purchase — e.g. staff create the customer from the POS so
// loyalty points have an identity from the first sale. Customers who
// only appear on orders are still grouped from those orders; the
// Customers page merges both, keyed by normalized phone.
const customerSchema = new mongoose.Schema(
  {
    shop: { type: mongoose.Schema.Types.ObjectId, ref: "Shop", required: true },
    name: { type: String, required: true, trim: true },
    // Normalized phone (BD numbers as 01XXXXXXXXX) — see
    // normalizePhone in utils/loyalty.js.
    phone: { type: String, required: true, trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

customerSchema.index({ shop: 1, phone: 1 }, { unique: true });

module.exports = mongoose.model("Customer", customerSchema);
