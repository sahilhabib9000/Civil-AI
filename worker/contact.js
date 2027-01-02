const CONTACT_RECIPIENT = "sahilrockhabib@gmail.com";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

export async function handleContactRequest(request, env, { jsonResponse, origin }) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/contact") return null;
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, origin);
  }

  // Reject obviously oversized requests before rate-limit work or body parsing.
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null) {
    if (!/^\d+$/.test(declaredLength)) {
      return jsonResponse({ error: "Invalid request size." }, 400, origin);
    }
    if (Number(declaredLength) > 8192) {
      return jsonResponse({ error: "Enquiry is too large." }, 413, origin);
    }
  }

  const limiter = env?.CONTACT_FORM_LIMITER;
  if (!limiter || typeof limiter.limit !== "function") {
    return jsonResponse({ error: "Enquiry protection is not configured." }, 503, origin);
  }
  let rate;
  try {
    rate = await limiter.limit({
      key: request.headers.get("CF-Connecting-IP") || "unknown-client"
    });
  } catch {
    return jsonResponse({ error: "Enquiry protection is temporarily unavailable." }, 503, origin);
  }
  if (!rate?.success) {
    return jsonResponse({ error: "Too many enquiries. Please wait and try again later." }, 429, origin);
  }

  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonResponse({ error: "Content-Type must be application/json." }, 415, origin);
  }

  let raw;
  try {
    raw = await request.text();
  } catch {
    return jsonResponse({ error: "Could not read enquiry." }, 400, origin);
  }
  if (new TextEncoder().encode(raw).byteLength > 8192) {
    return jsonResponse({ error: "Enquiry is too large." }, 413, origin);
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return jsonResponse({ error: "Invalid enquiry request." }, 400, origin);
  }

  // Quietly discard automated submissions caught by the hidden honeypot.
  if (typeof body?.website === "string" && body.website.trim()) {
    return jsonResponse({ ok: true }, 200, origin);
  }

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const projectType = typeof body?.projectType === "string"
    ? body.projectType.trim().replace(/[\r\n]+/g, " ").slice(0, 120)
    : "";
  const message = typeof body?.message === "string" ? body.message.trim() : "";

  if (name.length < 2 || name.length > 100 ||
      !EMAIL_RE.test(email) || email.length > 254 ||
      message.length < 10 || message.length > 5000) {
    return jsonResponse({
      error: "Enter a valid name, email address and project brief (10–5000 characters)."
    }, 400, origin);
  }
  const safeName = escapeHtml(name);
  const safeEmail = escapeHtml(email);
  const safeProject = escapeHtml(projectType || "Not specified");
  const safeMessage = escapeHtml(message).replace(/\n/g, "<br>");
  const subjectProject = (projectType || "General").replace(/[\r\n]/g, " ").slice(0, 80);
  const subject = `CIVIL AI Project Enquiry — ${subjectProject}`;
  const textBody = [
    "New CIVIL AI project enquiry",
    `Name: ${name}`,
    `Email: ${email}`,
    `Project type: ${projectType || "Not specified"}`,
    "",
    message
  ].join("\n");
  const htmlBody = `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>New CIVIL AI project enquiry</h2><p><strong>Name:</strong> ${safeName}</p><p><strong>Email:</strong> ${safeEmail}</p><p><strong>Project type:</strong> ${safeProject}</p><p><strong>Project brief:</strong><br>${safeMessage}</p></div>`;

  // Prefer the existing Google Apps Script Gmail service. Keep Resend as a
  // compatibility fallback only when the Apps Script settings are absent.
  if (env?.GOOGLE_APPS_SCRIPT_URL && env?.GOOGLE_APPS_SCRIPT_SHARED_SECRET) {
    let scriptUrl;
    try {
      scriptUrl = new URL(env.GOOGLE_APPS_SCRIPT_URL);
    } catch {
      return jsonResponse({ error: "The enquiry email service is not configured correctly." }, 503, origin);
    }
    if (scriptUrl.protocol !== "https:" || scriptUrl.hostname !== "script.google.com" ||
        !/^\/macros\/s\/[^/]+\/exec$/.test(scriptUrl.pathname)) {
      return jsonResponse({ error: "The enquiry email service is not configured correctly." }, 503, origin);
    }

    let scriptResponse;
    try {
      scriptResponse = await fetch(scriptUrl.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: env.GOOGLE_APPS_SCRIPT_SHARED_SECRET,
          to: CONTACT_RECIPIENT,
          subject,
          textBody,
          htmlBody
        })
      });
    } catch (error) {
      console.error("CIVIL AI Google Apps Script request failed:", {
        name: error instanceof Error ? error.name : "UnknownError"
      });
      return jsonResponse({ error: "Could not send your enquiry. Please try again later." }, 502, origin);
    }

    let scriptResult;
    try {
      scriptResult = await scriptResponse.json();
    } catch {
      scriptResult = null;
    }
    if (!scriptResponse.ok || !scriptResult?.ok) {
      console.error("CIVIL AI Google Apps Script rejected enquiry:", {
        status: scriptResponse.status,
        reason: typeof scriptResult?.error === "string" ? scriptResult.error : "Invalid response"
      });
      return jsonResponse({ error: "Could not send your enquiry. Please try again later." }, 502, origin);
    }
    return jsonResponse({ ok: true, message: "Your enquiry was sent successfully." }, 200, origin);
  }

  // Legacy Resend path remains available until the Gmail service is configured.
  if (!env?.RESEND_API_KEY || !env?.EMAIL_FROM) {
    return jsonResponse({ error: "The enquiry email service is not configured." }, 503, origin);
  }
  let providerResponse;
  try {
    providerResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [CONTACT_RECIPIENT],
        reply_to: email,
        subject,
        text: textBody,
        html: htmlBody
      })
    });
  } catch (error) {
    console.error("CIVIL AI contact email request failed:", {
      name: error instanceof Error ? error.name : "UnknownError"
    });
    return jsonResponse({ error: "Could not send your enquiry. Please try again later." }, 502, origin);
  }

  if (!providerResponse.ok) {
    console.error("CIVIL AI contact email provider rejected request:", {
      status: providerResponse.status
    });
    return jsonResponse({ error: "Could not send your enquiry. Please try again later." }, 502, origin);
  }

  return jsonResponse({ ok: true, message: "Your enquiry was sent successfully." }, 200, origin);
}
