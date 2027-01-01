const Expense = require("../../model/Expense");
const { findCallerShop, hasRole } = require("../../utils/shopAccess");
const { logAudit } = require("../../utils/auditLog");

const clean = (body) => {
  const category = String(body.category || "").trim();
  const amount = Number(body.amount);
  if (!category) return { error: "A category is required." };
  if (!Number.isFinite(amount) || amount < 0) return { error: "Amount must be 0 or more." };
  return { category, amount: Math.round(amount * 100) / 100,
    date: body.date ? new Date(body.date) : new Date(),
    note: String(body.note || "").trim() };
};

const listExpenses = async (req, res) => {
  try {
    const { shop } = await findCallerShop(req.user._id);
    if (!shop) return res.json([]);
    res.json(await Expense.find({ shop: shop._id }).sort({ date: -1, createdAt: -1 }));
  } catch (e) { res.status(500).json({ error: e.message }); }
};
const createExpense = async (req, res) => {
  try {
    const { shop, role } = await findCallerShop(req.user._id);
    if (!shop) return res.status(403).json({ message: "You don't have a shop" });
    if (!hasRole(role, "staff")) return res.status(403).json({ message: "Viewers cannot add expenses." });
    const data = clean(req.body);
    if (data.error) return res.status(400).json({ error: data.error });
    const expense = await Expense.create({ ...data, shop: shop._id, createdBy: req.user._id });
    await logAudit({ shop: shop._id, actor: req.user._id, action: "expense.created",
      entityType: "expense", entityId: expense._id, entityName: data.category,
      details: `Amount $${data.amount}` });
    res.status(201).json(expense);
  } catch (e) { res.status(400).json({ error: e.message }); }
};
const updateExpense = async (req, res) => {
  try {
    const { shop, role } = await findCallerShop(req.user._id);
    if (!shop || !hasRole(role, "staff")) return res.status(403).json({ message: "Not allowed." });
    const data = clean(req.body);
    if (data.error) return res.status(400).json({ error: data.error });
    const expense = await Expense.findOneAndUpdate(
      { _id: req.params.id, shop: shop._id }, data, { new: true });
    if (!expense) return res.status(404).json({ error: "Expense not found" });
    res.json(expense);
  } catch (e) { res.status(400).json({ error: e.message }); }
};
const deleteExpense = async (req, res) => {
  try {
    const { shop, role } = await findCallerShop(req.user._id);
    if (!shop || !hasRole(role, "manager")) return res.status(403).json({ message: "Managers only." });
    const expense = await Expense.findOneAndDelete({ _id: req.params.id, shop: shop._id });
    if (!expense) return res.status(404).json({ error: "Expense not found" });
    res.json({ message: "Expense deleted." });
  } catch (e) { res.status(500).json({ error: e.message }); }
};
module.exports = { listExpenses, createExpense, updateExpense, deleteExpense };
