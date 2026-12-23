const Order = require("../../model/Order");
const Customer = require("../../model/Customer");
const { groupOrdersByCustomer } = require("../../utils/customerGroups");
const {
  getBalancesByPhone,
  normalizePhone,
  isValidBdPhone,
} = require("../../utils/loyalty");
const { logAudit } = require("../../utils/auditLog");

// The shop's customers: grouped from the name and phone recorded on
// its orders, merged with customers registered at the counter (who
// may not have ordered yet), each with their loyalty points balance
// when they have a phone number. The route guard (requireShopRole
// "viewer") decides who may see it — every team member, like the
// audit log.
const getShopCustomers = async (req, res) => {
  try {
    const [orders, registered, balances] = await Promise.all([
      Order.find({ shop: req.params.id }).select(
        "customerName customerPhone orderStatus totalPrice createdAt"
      ),
      Customer.find({ shop: req.params.id }),
      getBalancesByPhone(req.params.id),
    ]);
    const result = groupOrdersByCustomer(orders);

    const byPhone = new Map(
      result.customers
        .filter((customer) => normalizePhone(customer.phone))
        .map((customer) => [normalizePhone(customer.phone), customer])
    );
    for (const record of registered) {
      const existing = byPhone.get(record.phone);
      if (existing) {
        if (!existing.name) existing.name = record.name;
        existing.registered = true;
      } else {
        const customer = {
          name: record.name,
          phone: record.phone,
          orderCount: 0,
          totalSpent: 0,
          lastOrderAt: null,
          orderIds: [],
          registered: true,
        };
        result.customers.push(customer);
        byPhone.set(record.phone, customer);
      }
    }

    result.customers = result.customers
      .map((customer) => {
        const row = balances[normalizePhone(customer.phone)];
        return {
          ...customer,
          registered: Boolean(customer.registered),
          loyaltyPoints: row ? row.balance : 0,
          pointsExpiringSoon: row ? row.expiringSoon : 0,
          pointsNextExpiry: row ? row.nextExpiry : null,
        };
      })
      .sort(
        (a, b) =>
          b.totalSpent - a.totalSpent ||
          b.orderCount - a.orderCount ||
          a.name.localeCompare(b.name)
      );
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Register a customer at the counter (staff+): name + a valid
// Bangladeshi mobile number. The phone is stored normalized, so the
// same customer cannot be registered twice under +880/0 spellings —
// a repeat returns the existing record instead of an error, and the
// POS can just use it.
const createShopCustomer = async (req, res) => {
  try {
    const name = String(req.body?.name || "").trim();
    const phone = normalizePhone(req.body?.phone);
    if (!name) {
      return res.status(400).json({ error: "Customer name is required." });
    }
    if (!isValidBdPhone(req.body?.phone)) {
      return res.status(400).json({
        error:
          "Enter a valid Bangladeshi mobile number (01XXXXXXXXX, e.g. 01712345678).",
      });
    }

    const existing = await Customer.findOne({ shop: req.params.id, phone });
    if (existing) {
      return res.json({ customer: existing, existed: true });
    }

    const customer = await Customer.create({
      shop: req.params.id,
      name,
      phone,
      createdBy: req.user?._id,
    });
    await logAudit({
      shop: req.params.id,
      actor: req.user._id,
      action: "customer.created",
      entityType: "customer",
      entityId: customer._id,
      entityName: name,
      details: `Registered at the counter with phone ${phone}`,
    });
    res.status(201).json({ customer, existed: false });
  } catch (error) {
    if (error.code === 11000) {
      const customer = await Customer.findOne({
        shop: req.params.id,
        phone: normalizePhone(req.body?.phone),
      });
      if (customer) return res.json({ customer, existed: true });
    }
    res.status(500).json({ error: error.message });
  }
};

// Remove a registered customer record (manager+). Orders and loyalty
// points are untouched — they belong to the phone number, and the
// customer still appears in the list from their orders.
const deleteShopCustomer = async (req, res) => {
  try {
    const deleted = await Customer.findOneAndDelete({
      _id: req.params.customerId,
      shop: req.params.id,
    });
    if (!deleted) {
      return res.status(404).json({ error: "Customer not found." });
    }
    await logAudit({
      shop: req.params.id,
      actor: req.user._id,
      action: "customer.deleted",
      entityType: "customer",
      entityId: deleted._id,
      entityName: deleted.name,
      details: `Registered customer ${deleted.name} (${deleted.phone}) removed`,
    });
    res.json({ message: "Customer removed." });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = { getShopCustomers, createShopCustomer, deleteShopCustomer };
