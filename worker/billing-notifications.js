function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

/**
 * Best-effort transactional email. Payment/subscription webhook processing
 * must not fail or roll back because an email provider is unavailable.
 */
export async function sendBillingEmail(env, { to, subject, text }) {
  const apiKey = typeof env?.RESEND_API_KEY === "string" ? env.RESEND_API_KEY.trim() : "";
  const from = typeof env?.EMAIL_FROM === "string" ? env.EMAIL_FROM.trim() : "";
  const recipient = typeof to === "string" ? to.trim() : "";
  if (!apiKey || !from || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return { sent: false, reason: "email_not_configured" };
  }
  const safeSubject = typeof subject === "string"
    ? subject.replace(/[\r\n]/g, " ").slice(0, 180)
    : "CIVIL AI billing update";
  const safeText = typeof text === "string" ? text.slice(0, 12000) : "";
  if (!safeText) return { sent: false, reason: "email_content_missing" };
  const html = "<div style=\"font-family:Arial,sans-serif;line-height:1.6;white-space:pre-wrap\">" +
    escapeHtml(safeText) + "</div>";
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from,
        to: [recipient],
        subject: safeSubject,
        text: safeText,
        html
      })
    });
    if (!response.ok) {
      console.error("CIVIL AI billing email provider rejected request", { status: response.status });
      return { sent: false, reason: "email_provider_rejected" };
    }
    const payload = await response.json().catch(() => ({}));
    return {
      sent: true,
      provider_message_id: typeof payload?.id === "string" ? payload.id : null
    };
  } catch (error) {
    console.error("CIVIL AI billing email request failed", {
      name: error instanceof Error ? error.name : "UnknownError"
    });
    return { sent: false, reason: "email_provider_unavailable" };
  }
}
