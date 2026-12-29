const Order = require("../../model/Order");
const { effectivePrice } = require("../../utils/effectivePrice");
const {
  validateOrderLines,
  decrementStock,
  restoreStock,
} = require("../../utils/orderStock");
const { findCallerShop, hasRole } = require("../../utils/shopAccess");
const { logAudit, describeChanges, orderNumber } = require("../../utils/auditLog");
const {
  normalizePhone,
  redeemPlan,
  getBalance,
  earnForOrder,
  redeemForOrder,
  reverseOrderLoyalty,
} = require("../../utils/loyalty");

// Loyalty fields are server-computed — never trust them from a client.
const stripLoyaltyFields = (body) => {
  const clean = { ...body };
  delete clean.loyaltyDiscount;
  delete clean.pointsRedeemed;
  delete clean.pointsEarned;
  delete clean.loyaltyCredited;
  delete clean.pointsToRedeem;
  return clean;
};

// Credit a completed order's earned points once.
const creditLoyalty = async (order) => {
  if (order.loyaltyCredited) return;
  const earned = await earnForOrder(order);
  order.pointsEarned = earned;
  order.loyaltyCredited = true;
  await order.save();
};

// An order holds stock while it is not cancelled: creating one
// decrements stock, cancelling restores it, deleting restores it, and
// editing adjusts it by the difference. (POS sales work the same way;
// they just always create completed orders.)
const holdsStock = (orderStatus) => orderStatus !== "canceled";

// Aggregate quantities per product id (an order's lines may repeat a
// product). Items may carry a populated product doc or a bare id.
const aggregateQuantities = (items) => {
  const map = new Map();
  for (const item of items || []) {
    const id = (item.product?._id || item.product)?.toString();
    if (!id) continue;
    map.set(id, (map.get(id) || 0) + Number(item.quantity || 0));
  }
  return map;
};

// Create a new order — validates every line against current stock and
// decrements it, like a POS sale. A cancelled order holds no stock.
const createOrder = async (req, res) => {
  try {
    // The caller's shop (owned or staff). Viewers are read-only.
    const { shop, role } = await findCallerShop(req.user._id);

    if (!shop) {
      return res.status(403).json({ message: "You don't have a shop" });
    }
    if (!hasRole(role, "staff")) {
      return res.status(403).json({ message: "Viewers cannot add orders." });
    }
    const { lines, error } = await validateOrderLines(
      req.body.products,
      shop._id
    );
    if (error) return res.status(400).json({ error });

    // Build + validate the order BEFORE moving any stock, so a bad
    // order never leaves stock decremented with nothing to show for
    // it. createdBy is set server-side, after the spread, so a client
    // cannot claim another staff member prepared the order.
    const cleanBody = stripLoyaltyFields(req.body);
    delete cleanBody.totalPrice;
    const order = new Order({
      ...cleanBody,
      products: lines.map(({ product, quantity }) => ({
        product: product._id,
        quantity,
        unitPrice: effectivePrice(product),
      })),
      totalPrice:
        Math.round(
          lines.reduce(
            (sum, { product, quantity }) =>
              sum + effectivePrice(product) * quantity,
            0
          ) * 100
        ) / 100,
      shop: shop._id,
      createdBy: req.user._id,
    });
    await order.validate();

    if (holdsStock(order.orderStatus)) {
      const stockError = await decrementStock(lines);
      if (stockError) return res.status(400).json({ error: stockError });
    }

    await order.save();
    if (order.orderStatus === "completed") await creditLoyalty(order);
    const itemCount = order.products.reduce(
      (sum, item) => sum + Number(item.quantity || 0),
      0
    );
    const customerNote = order.customerName
      ? `; customer ${order.customerName}`
      : "";
    await logAudit({
      shop: shop._id,
      actor: req.user._id,
      action: "order.created",
      entityType: "order",
      entityId: order._id,
      entityName: orderNumber(order._id),
      details: `${itemCount} item${itemCount === 1 ? "" : "s"}; total $${order.totalPrice}${customerNote}`,
    });
    res.status(201).json(order);
  } catch (error) {
    console.log(error.message);

    res.status(400).json({ error: error.message });
  }
};

// Get all orders
const getOrders = async (req, res) => {
  try {
    let filter = {};
    if (req.user.role !== "admin") {
      const { shop } = await findCallerShop(req.user._id);
      if (!shop) return res.json([]);
      filter = { shop: shop._id };
    }
    const orders = await Order.find(filter)
      .populate("shop")
      .populate("products.product")
      .populate("createdBy", "name email");
    res.json(orders);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Get an order by ID
const getOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id)
      .populate("shop")
      .populate("products.product")
      .populate("createdBy", "name email");
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json(order);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
};
// Update an order by ID — and keep stock in step with it. Cancelling
// restores the stock, un-cancelling decrements it again (failing if
// there is not enough left), and changing the products adjusts stock
// by the difference per product. Status-only changes between pending
// and completed move no stock.
const updateOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });

    const newStatus = req.body.orderStatus ?? order.orderStatus;
    const productsChanged = req.body.products !== undefined;
    const newProducts = productsChanged ? req.body.products : order.products;

    const wasHolding = holdsStock(order.orderStatus);
    const willHold = holdsStock(newStatus);

    if (wasHolding && !willHold) {
      // Cancelling: give the stock back.
      await restoreStock(
        order.products.map((p) => ({
          product: p.product,
          quantity: p.quantity,
        }))
      );
    } else if (!wasHolding && willHold) {
      // Un-cancelling: take the stock again.
      const { lines, error } = await validateOrderLines(
        newProducts,
        order.shop
      );
      if (error) return res.status(400).json({ error });
      const stockError = await decrementStock(lines);
      if (stockError) return res.status(400).json({ error: stockError });
    } else if (wasHolding && willHold && productsChanged) {
      // Still holding stock, products changed: adjust by the delta.
      const { lines, error } = await validateOrderLines(
        newProducts,
        order.shop
      );
      if (error) return res.status(400).json({ error });
      const byId = new Map(
        lines.map((line) => [line.product._id.toString(), line.product])
      );
      const oldQty = aggregateQuantities(order.products);
      const newQty = aggregateQuantities(newProducts);
      const decrements = [];
      const restores = [];
      for (const [id, qty] of newQty) {
        const delta = qty - (oldQty.get(id) || 0);
        if (delta > 0)
          decrements.push({ product: byId.get(id), quantity: delta });
        else if (delta < 0) restores.push({ product: id, quantity: -delta });
      }
      for (const [id, qty] of oldQty) {
        if (!newQty.has(id)) restores.push({ product: id, quantity: qty });
      }
      // Decrement first (atomic, with rollback) so a failure leaves
      // stock untouched; restores cannot fail.
      const stockError = await decrementStock(decrements);
      if (stockError) return res.status(400).json({ error: stockError });
      await restoreStock(restores);
    }
    // Cancelled before and after: no stock moves.

    const updateBody = stripLoyaltyFields(req.body);
    delete updateBody.totalPrice;
    if (productsChanged && Array.isArray(updateBody.products)) {
      const snapshot = new Map(
        order.products.map((line) => [
          line.product.toString(),
          line.unitPrice,
        ])
      );
      const { lines: pricedLines } = await validateOrderLines(
        updateBody.products,
        order.shop
      );
      if (pricedLines) {
        updateBody.products = pricedLines.map(({ product, quantity }) => ({
          product: product._id,
          quantity,
          unitPrice:
            snapshot.get(product._id.toString()) ?? effectivePrice(product),
        }));
        updateBody.totalPrice =
          Math.round(
            updateBody.products.reduce(
              (sum, line) => sum + line.unitPrice * line.quantity,
              0
            ) * 100
          ) / 100;
      }
    }
    const updated = await Order.findByIdAndUpdate(req.params.id, updateBody, {
      new: true,
    });
    // Loyalty follows the completed state: completing credits the
    // earned points, cancelling a completed order reverses both the
    // earn and any redemption it made.
    if (newStatus === "completed" && order.orderStatus !== "completed") {
      await creditLoyalty(updated);
    } else if (
      newStatus === "canceled" &&
      order.orderStatus === "completed"
    ) {
      await reverseOrderLoyalty(order);
      updated.loyaltyCredited = false;
      updated.pointsEarned = 0;
      await updated.save();
    }
    // One entry per save: a status change is the most informative, then
    // an items change, then a customer change; a no-op save logs nothing.
    const customerChanged =
      (req.body.customerName !== undefined &&
        req.body.customerName !== order.customerName) ||
      (req.body.customerPhone !== undefined &&
        req.body.customerPhone !== order.customerPhone);
    if (newStatus !== order.orderStatus) {
      await logAudit({
        shop: order.shop,
        actor: req.user._id,
        action: "order.status_changed",
        entityType: "order",
        entityId: order._id,
        entityName: orderNumber(order._id),
        details: `Status ${order.orderStatus} → ${newStatus}`,
      });
    } else if (productsChanged) {
      await logAudit({
        shop: order.shop,
        actor: req.user._id,
        action: "order.updated",
        entityType: "order",
        entityId: order._id,
        entityName: orderNumber(order._id),
        details: "Items changed",
      });
    } else if (customerChanged) {
      // Compare against the stored update, not the request body —
      // a field the request did not send keeps its old value, so
      // comparing with req.body would report it as cleared.
      await logAudit({
        shop: order.shop,
        actor: req.user._id,
        action: "order.updated",
        entityType: "order",
        entityId: order._id,
        entityName: orderNumber(order._id),
        details: describeChanges(order, updated, [
          { key: "customerName", label: "Customer name" },
          { key: "customerPhone", label: "Customer phone" },
        ]),
      });
    }
    res.json(updated);
  } catch (error) {
    console.log(error.message);

    res.status(400).json({ error: error.message });
  }
};

// Delete an order by ID — a non-cancelled order gives its stock back.
const deleteOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });
    if (holdsStock(order.orderStatus)) {
      await restoreStock(
        order.products.map((p) => ({
          product: p.product,
          quantity: p.quantity,
        }))
      );
    }
    if (order.orderStatus === "completed") {
      await reverseOrderLoyalty(order);
    }
    await Order.findByIdAndDelete(req.params.id);
    const itemCount = order.products.reduce(
      (sum, item) => sum + Number(item.quantity || 0),
      0
    );
    await logAudit({
      shop: order.shop,
      actor: req.user._id,
      action: "order.deleted",
      entityType: "order",
      entityId: order._id,
      entityName: orderNumber(order._id),
      details: `${itemCount} item${itemCount === 1 ? "" : "s"}; total $${order.totalPrice}`,
    });
    res.json({ message: "Order deleted successfully" });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// A counter (POS) sale. Staff+ only. Validates every line against
// current stock, decrements stock, and creates a COMPLETED order
// recording the payment method (cash/card — recorded only, no payment
// is processed). The total is always computed server-side from current
// prices.
const createPOSSale = async (req, res) => {
  try {
    const { shop, role } = await findCallerShop(req.user._id);
    if (!shop) {
      return res.status(403).json({ message: "You don't have a shop" });
    }
    if (!hasRole(role, "staff")) {
      return res.status(403).json({ message: "Viewers cannot make sales." });
    }

    const { items, paymentMethod, customerName, customerPhone, pointsToRedeem, discountAmount } =
      req.body;
    if (!["cash", "card"].includes(paymentMethod)) {
      return res
        .status(400)
        .json({ error: "Payment method must be 'cash' or 'card'." });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "A sale needs at least one item." });
    }

    // Validate every line first (existence, shop, quantity) so a bad
    // line fails before any stock moves.
    const { lines, error } = await validateOrderLines(items, shop._id);
    if (error) return res.status(400).json({ error });

    // Discounted products sell at the discount price.
    const subtotal =
      Math.round(
        lines.reduce(
          (sum, { product, quantity }) =>
            sum + effectivePrice(product) * quantity,
          0
        ) * 100
      ) / 100;

    // Loyalty redemption: whole blocks of 100 points for 75 off,
    // validated against the customer's live balance before anything
    // moves. The payable total is what remains after the discount.
    let loyaltyDiscount = 0;
    let redeemedPoints = 0;
    if (Number(pointsToRedeem) > 0) {
      if (!normalizePhone(customerPhone)) {
        return res.status(400).json({
          error: "A customer phone number is needed to redeem points.",
        });
      }
      const { balance } = await getBalance(shop._id, customerPhone);
      const plan = redeemPlan({
        points: pointsToRedeem,
        balance,
        billTotal: subtotal,
      });
      if (plan.error) return res.status(400).json({ error: plan.error });
      redeemedPoints = plan.points;
      loyaltyDiscount = plan.discount;
    }
    const billDiscount = Math.min(
      Math.max(Number(discountAmount) || 0, 0),
      Math.max(subtotal - loyaltyDiscount, 0)
    );
    const taxRate = Math.max(Number(shop.taxRate) || 0, 0);
    const taxable = Math.max(subtotal - loyaltyDiscount - billDiscount, 0);
    const taxAmount = Math.round(taxable * (taxRate / 100) * 100) / 100;
    const totalPrice = Math.round((taxable + taxAmount) * 100) / 100;

    const order = new Order({
      shop: shop._id,
      products: lines.map(({ product, quantity }) => ({
        product: product._id,
        quantity,
        unitPrice: effectivePrice(product),
      })),
      totalPrice,
      loyaltyDiscount,
      discountAmount: Math.round(billDiscount * 100) / 100,
      taxAmount,
      taxRate,
      pointsRedeemed: redeemedPoints,
      orderStatus: "completed",
      paymentMethod,
      source: "pos",
      customerName: customerName || "",
      customerPhone: customerPhone || "",
      createdBy: req.user._id,
    });

    // Deduct the points first (the order id already exists on the
    // unsaved document); if stock then fails, put them back.
    if (redeemedPoints > 0) {
      const redeemed = await redeemForOrder({
        shop: shop._id,
        phone: customerPhone,
        points: redeemedPoints,
        orderId: order._id,
      });
      if (redeemed.error)
        return res.status(400).json({ error: redeemed.error });
    }

    const stockError = await decrementStock(lines);
    if (stockError) {
      if (redeemedPoints > 0) await reverseOrderLoyalty(order);
      return res.status(400).json({ error: stockError });
    }

    await order.save();
    await creditLoyalty(order);
    const itemCount = lines.reduce(
      (sum, { quantity }) => sum + Number(quantity || 0),
      0
    );
    const customerNote = order.customerName
      ? `; customer ${order.customerName}`
      : "";
    await logAudit({
      shop: shop._id,
      actor: req.user._id,
      action: "pos.sale",
      entityType: "order",
      entityId: order._id,
      entityName: orderNumber(order._id),
      details: `${itemCount} item${itemCount === 1 ? "" : "s"}; total $${totalPrice} (${paymentMethod})${customerNote}${
        redeemedPoints > 0
          ? `; redeemed ${redeemedPoints} points (-$${loyaltyDiscount})`
          : ""
      }${order.pointsEarned > 0 ? `; earned ${order.pointsEarned} points` : ""}`,
    });
    const populated = await Order.findById(order._id)
      .populate("shop")
      .populate("products.product")
      .populate("createdBy", "name email");
    const result = populated.toObject();
    if (normalizePhone(customerPhone)) {
      const { balance } = await getBalance(shop._id, customerPhone);
      result.loyalty = {
        earned: order.pointsEarned,
        redeemed: redeemedPoints,
        discount: loyaltyDiscount,
        balance,
      };
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  createOrder,
  createPOSSale,
  getOrders,
  updateOrder,
  deleteOrder,
  getOrder,
};
