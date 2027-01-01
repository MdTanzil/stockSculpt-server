const mongoose = require("mongoose");

const purchaseOrderSchema = new mongoose.Schema({
  shop: { type: mongoose.Schema.Types.ObjectId, ref: "Shop", required: true },
  supplier: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Supplier",
    required: true,
  },
  items: [
    {
      product: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Product",
        required: true,
      },
      quantity: { type: Number, required: true, min: 1 },
      unitCost: { type: Number, required: true, min: 0 },
      // Optional expiry date of this carton/lot. On receive it
      // becomes a dated stock batch on the product (see
      // utils/batches.js); without one the received stock lands in
      // the product's undated batch when the product is
      // batch-tracked.
      expiryDate: { type: Date },
    },
  ],
  totalCost: { type: Number, required: true },
  // Amount paid to the supplier so far; due = totalCost - paidAmount.
  paidAmount: { type: Number, min: 0, default: 0 },
  status: {
    type: String,
    enum: ["draft", "ordered", "received", "canceled"],
    default: "draft",
  },
  orderDate: { type: Date },
  receivedDate: { type: Date },
  notes: { type: String },
  createdAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model("PurchaseOrder", purchaseOrderSchema);
