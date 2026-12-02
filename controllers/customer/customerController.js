const Order = require("../../model/Order");
const { groupOrdersByCustomer } = require("../../utils/customerGroups");

// The shop's customers, grouped from the name and phone recorded on
// its orders. Read-only; the route guard (requireShopRole "viewer")
// decides who may see it — every team member, like the audit log.
const getShopCustomers = async (req, res) => {
  try {
    const orders = await Order.find({ shop: req.params.id }).select(
      "customerName customerPhone orderStatus totalPrice createdAt"
    );
    res.json(groupOrdersByCustomer(orders));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = { getShopCustomers };
