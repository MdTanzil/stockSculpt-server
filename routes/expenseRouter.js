const router = require("express").Router();
const { authenticateUser } = require("../middlewares/authMiddleware");
const { listExpenses, createExpense, updateExpense, deleteExpense } =
  require("../controllers/expense/expenseController");
router.use(authenticateUser);
router.get("/", listExpenses);
router.post("/", createExpense);
router.put("/:id", updateExpense);
router.delete("/:id", deleteExpense);
module.exports = router;
