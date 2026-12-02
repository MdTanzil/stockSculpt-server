// Group a shop's orders by customer, using the name and phone recorded
// on each order. A phone number is the steadier identity (the same
// person may write their name differently), so orders group by phone
// when one is present and by name otherwise. Orders with neither are
// counted separately as anonymous — the page says so instead of
// hiding them. "Total spent" follows the reports rule: completed
// orders only.

const clean = (value) => String(value ?? "").trim();

const groupOrdersByCustomer = (orders) => {
  const groups = new Map();
  const anonymous = { orderCount: 0, totalSpent: 0 };

  // Oldest first, so "most recent" values simply overwrite as we go.
  const sorted = [...(orders || [])].sort(
    (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
  );

  for (const order of sorted) {
    const name = clean(order.customerName);
    const phone = clean(order.customerPhone);
    const spent = order.orderStatus === "completed" ? Number(order.totalPrice) || 0 : 0;

    if (!name && !phone) {
      anonymous.orderCount += 1;
      anonymous.totalSpent += spent;
      continue;
    }

    const key = phone ? `phone:${phone}` : `name:${name.toLowerCase()}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        name: "",
        phone: "",
        orderCount: 0,
        totalSpent: 0,
        lastOrderAt: null,
        orderIds: [],
      };
      groups.set(key, group);
    }
    if (name) group.name = name;
    if (phone) group.phone = phone;
    group.orderCount += 1;
    group.totalSpent += spent;
    group.lastOrderAt = order.createdAt;
    group.orderIds.push(order._id);
  }

  const customers = [...groups.values()]
    .map((group) => ({
      ...group,
      totalSpent: Math.round(group.totalSpent * 100) / 100,
    }))
    .sort(
      (a, b) =>
        b.totalSpent - a.totalSpent ||
        b.orderCount - a.orderCount ||
        a.name.localeCompare(b.name)
    );

  anonymous.totalSpent = Math.round(anonymous.totalSpent * 100) / 100;
  return { customers, anonymous };
};

module.exports = { groupOrdersByCustomer };
