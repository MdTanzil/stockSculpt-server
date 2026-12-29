// Email via Resend when RESEND_API_KEY is configured; otherwise reports
// not-configured so callers can answer honestly instead of faking success.
const sendEmail = async ({ to, subject, text }) => {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { configured: false };
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: process.env.MAIL_FROM || "StockSculpt <onboarding@resend.dev>",
      to: [to],
      subject,
      text,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Email provider error (${res.status}): ${detail.slice(0, 200)}`);
  }
  return { configured: true, sent: true };
};
module.exports = { sendEmail };
