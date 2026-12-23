const Order = require("../../model/Order");
const { groupOrdersByCustomer } = require("../../utils/customerGroups");
const { getBalancesByPhone, normalizePhone } = require("../../utils/loyalty");

// The shop's customers, grouped from the name and phone recorded on
// its orders, each with their loyalty points balance when they have
// a phone number. Read-only; the route guard (requireShopRole
// "viewer") decides who may see it — every team member, like the
// audit log.
const getShopCustomers = async (req, res) => {
  try {
    const orders = await Order.find({ shop: req.params.id }).select(
      "customerName customerPhone orderStatus totalPrice createdAt"
    );
    const result = groupOrdersByCustomer(orders);
    const balances = await getBalancesByPhone(req.params.id);
    result.customers = result.customers.map((customer) => {
      const row = balances[normalizePhone(customer.phone)];
      return {
        ...customer,
        loyaltyPoints: row ? row.balance : 0,
        pointsExpiringSoon: row ? row.expiringSoon : 0,
        pointsNextExpiry: row ? row.nextExpiry : null,
      };
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = { getShopCustomers };
