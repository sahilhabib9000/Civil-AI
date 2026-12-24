function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

export async function enqueueBillingEmail(db, { eventKey, userId, recipient, subject, text, attachments = null, now = Math.floor(Date.now() / 1000) }) {
  if (!db || typeof eventKey !== "string" || !eventKey || eventKey.length > 180 ||
      typeof userId !== "string" || !userId ||
      typeof recipient !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) ||
      typeof subject !== "string" || !subject.trim() || typeof text !== "string" || !text.trim() ||\n      (attachments !== null && (!Array.isArray(attachments) || attachments.length > 3 || attachments.some(file => !file || typeof file.filename !== "string" || typeof file.content !== "string" || file.content.length > 1500000)))) {
    return { queued: false, reason: "notification_input_invalid" };
  }
  const result = await db.prepare(
    "INSERT OR IGNORE INTO billing_email_outbox (id, event_key, user_id, recipient, subject, text_body, attachments_json, status, attempts, next_attempt_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)"
  ).bind(crypto.randomUUID(), eventKey, userId, recipient, subject.replace(/[\r\n]/g, " ").slice(0, 180), text.slice(0, 12000), attachments ? JSON.stringify(attachments) : null, now, now).run();
  return { queued: Number(result?.meta?.changes || 0) > 0, duplicate: Number(result?.meta?.changes || 0) === 0 };
}

export async function processBillingEmailOutbox(env, { limit = 10, now = Math.floor(Date.now() / 1000) } = {}) {
  if (!env?.DB || !env.RESEND_API_KEY || !env.EMAIL_FROM) return { processed: 0, skipped: "email_not_configured" };
  const result = await env.DB.prepare(
    "SELECT id, recipient, subject, text_body, attachments_json, attempts FROM billing_email_outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at ASC LIMIT ?"
  ).bind(now, Math.max(1, Math.min(25, Number(limit) || 10))).all();
  let processed = 0;
  for (const item of result?.results || []) {
    const html = "<div style=\"font-family:Arial,sans-serif;line-height:1.6;white-space:pre-wrap\">" + escapeHtml(item.text_body) + "</div>";
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + env.RESEND_API_KEY,
          "Content-Type": "application/json",
          "Idempotency-Key": "civil-ai-billing-" + item.id
        },
        body: JSON.stringify({
          from: env.EMAIL_FROM, to: [item.recipient], subject: item.subject, text: item.text_body, html,
          ...(item.attachments_json ? { attachments: JSON.parse(item.attachments_json) } : {})
        })
      });
      if (response.ok) {
        await env.DB.prepare(
          "UPDATE billing_email_outbox SET status = 'sent', sent_at = ?, last_error = NULL WHERE id = ? AND status = 'pending'"
        ).bind(now, item.id).run();
      } else {
        const attempts = Number(item.attempts || 0) + 1;
        const terminal = attempts >= 8;
        const delay = Math.min(86400, 60 * (2 ** Math.min(attempts, 10)));
        await env.DB.prepare(
          "UPDATE billing_email_outbox SET attempts = ?, status = ?, next_attempt_at = ?, last_error = ? WHERE id = ? AND status = 'pending'"
        ).bind(attempts, terminal ? "failed" : "pending", now + delay, "provider_http_" + response.status, item.id).run();
      }
    } catch {
      const attempts = Number(item.attempts || 0) + 1;
      const terminal = attempts >= 8;
      const delay = Math.min(86400, 60 * (2 ** Math.min(attempts, 10)));
      await env.DB.prepare(
        "UPDATE billing_email_outbox SET attempts = ?, status = ?, next_attempt_at = ?, last_error = 'provider_unavailable' WHERE id = ? AND status = 'pending'"
      ).bind(attempts, terminal ? "failed" : "pending", now + delay, item.id).run();
    }
    processed++;
  }
  return { processed };
}
