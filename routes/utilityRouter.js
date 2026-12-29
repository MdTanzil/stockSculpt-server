const router = require("express").Router();
const { authenticateUser } = require("../middlewares/authMiddleware");
const { authorizeRoles } = require("../middlewares/roleMiddleware");
const { sendEmail } = require("../utils/mailer");

// Admin notice/promotional email. Honest 503 until RESEND_API_KEY is set.
router.post(
  "/send-email",
  authenticateUser,
  authorizeRoles(["admin"]),
  async (req, res) => {
    const { to, subject, text } = req.body || {};
    if (!to || !text) return res.status(400).json({ error: "Recipient and message are required." });
    try {
      const result = await sendEmail({ to, subject: subject || "Notice from StockSculpt", text });
      if (!result.configured) {
        return res.status(503).json({
          error: "Email is not configured yet. Add RESEND_API_KEY in Vercel to enable sending.",
        });
      }
      res.json({ success: true });
    } catch (error) {
      res.status(502).json({ error: error.message });
    }
  }
);

// Image upload proxy: the imgbb key lives server-side (IMGBB_API_KEY),
// never in the browser bundle. Body: { image: "<base64>" }.
router.post("/upload/image", authenticateUser, async (req, res) => {
  const key = process.env.IMGBB_API_KEY;
  if (!key) {
    return res.status(503).json({
      error: "Image upload is not configured yet. Add IMGBB_API_KEY in Vercel, or paste an image URL instead.",
    });
  }
  const image = req.body?.image;
  if (!image || typeof image !== "string") {
    return res.status(400).json({ error: "An image is required." });
  }
  try {
    const form = new URLSearchParams();
    form.append("image", image.replace(/^data:[^;]+;base64,/, ""));
    const upstream = await fetch(`https://api.imgbb.com/1/upload?key=${key}`, {
      method: "POST",
      body: form,
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok || !data?.data?.display_url) {
      return res.status(502).json({ error: "Image host rejected the upload." });
    }
    res.json({ url: data.data.display_url });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

module.exports = router;
