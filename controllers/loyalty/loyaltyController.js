const LoyaltyEntry = require("../../model/LoyaltyEntry");
const { normalizePhone, getBalance } = require("../../utils/loyalty");

// A customer's loyalty balance in this shop, looked up by phone at
// the counter: current points, how many expire within 30 days, and
// the most recent ledger entries. Read-only; the route guard
// (requireShopRole "viewer") decides who may see it.
const getCustomerLoyalty = async (req, res) => {
  try {
    const phone = normalizePhone(req.params.phone);
    if (!phone) {
      return res.status(400).json({ error: "A valid phone number is needed." });
    }
    const summary = await getBalance(req.params.id, phone);
    const entries = await LoyaltyEntry.find({ shop: req.params.id, phone })
      .sort({ createdAt: -1 })
      .limit(10)
      .select("type points remaining expiresAt createdAt");
    res.json({ ...summary, entries });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = { getCustomerLoyalty };
