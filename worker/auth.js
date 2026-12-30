const PBKDF2_ITERATIONS = 100000;
const SESSION_SECONDS = 60 * 60 * 24 * 7;
const SESSION_COOKIE = "__Host-civilai_session";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERIFICATION_SECONDS = 86400;

function hasConfiguredEmailProvider(env) {
  return Boolean(
    (env?.GOOGLE_APPS_SCRIPT_URL && env?.GOOGLE_APPS_SCRIPT_SHARED_SECRET) ||
    (env?.RESEND_API_KEY && env?.EMAIL_FROM)
  );
}

async function sendViaAppsScript(env, email, token) {
  const verifyUrl = `https://civil-ai.pages.dev/verify-email.html?token=${encodeURIComponent(token)}`;
  try {
    const result = await fetch(env.GOOGLE_APPS_SCRIPT_URL, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        secret: env.GOOGLE_APPS_SCRIPT_SHARED_SECRET,
        to: email,
        subject: "Verify your CIVIL AI account",
        textBody: `Welcome to CIVIL AI. Verify your email address using this one-time link (expires in 24 hours): ${verifyUrl} If you did not create this account, ignore this email.`,
        htmlBody: `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>Welcome to CIVIL AI</h2><p>Verify your email address. This one-time link expires in 24 hours.</p><p><a href="${verifyUrl}">Verify my email</a></p><p>If you did not create this account, ignore this email.</p></div>`
      })
    });
    let payload = null;
    try { payload = await result.json(); } catch {}
    const emailSent = result.ok && payload?.ok === true;
    console.log("CIVIL AI Google Apps Script provider response", {
      status: result.status,
      ok: emailSent
    });
    return {
      emailSent,
      provider: "google_apps_script",
      providerStatus: result.status,
      providerError: emailSent ? null : { code: payload?.error === "Unauthorized" ? "authentication_failed" : "provider_rejected" }
    };
  } catch (error) {
    const safeErrorText = (value) => typeof value === "string"
      ? value.replace(/https?:\\/\\/[^\\s"'<>]+/gi, "[redacted-url]").slice(0, 180)
      : null;
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : null;
    console.error("CIVIL AI Google Apps Script request failed", {
      name: error instanceof Error ? error.name : "UnknownError",
      message: safeErrorText(error instanceof Error ? error.message : null),
      causeName: cause?.name || null,
      causeMessage: safeErrorText(cause?.message || null)
    });
    return {
      emailSent: false,
      provider: "google_apps_script",
      providerStatus: null,
      providerError: { code: "request_failed", name: error instanceof Error ? error.name : "UnknownError" }
    };
  }
}

async function sendViaResend(env, email, token) {
  const verifyUrl = `https://civil-ai.pages.dev/verify-email.html?token=${encodeURIComponent(token)}`;
  let result;
  try {
    result = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [email],
        subject: "Verify your CIVIL AI account",
        html: `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>Welcome to CIVIL AI</h2><p>Verify your email address. This one-time link expires in 24 hours.</p><p><a href="${verifyUrl}">Verify my email</a></p><p>If you did not create this account, ignore this email.</p></div>`
      })
    });
  } catch (error) {
    console.error("CIVIL AI Resend request failed", {
      name: error instanceof Error ? error.name : "UnknownError"
    });
    return { emailSent: false, provider: "resend", providerStatus: null, providerError: { code: "request_failed", name: error instanceof Error ? error.name : "UnknownError" } };
  }
  let providerError = null;
  if (!result.ok) {
    try {
      const payload = await result.clone().json();
      providerError = {
        name: typeof payload?.name === "string" ? payload.name.slice(0, 80) : null,
        statusCode: Number.isFinite(Number(payload?.statusCode)) ? Number(payload.statusCode) : null,
        message: typeof payload?.message === "string"
          ? payload.message.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/gi, "[redacted-email]").slice(0, 240)
          : null
      };
    } catch {
      providerError = { parseError: true };
    }
  }
  console.log("CIVIL AI Resend provider response", {
    status: result.status,
    ok: result.ok,
    ...(providerError ? { providerError } : {})
  });
  return { emailSent: result.ok, provider: "resend", providerStatus: result.status, providerError };
}

async function sendVerificationEmail(env, email, token) {
  const appsScriptConfigured = Boolean(env?.GOOGLE_APPS_SCRIPT_URL && env?.GOOGLE_APPS_SCRIPT_SHARED_SECRET);
  const resendConfigured = Boolean(env?.RESEND_API_KEY && env?.EMAIL_FROM);

  if (appsScriptConfigured) {
    const appsScriptResult = await sendViaAppsScript(env, email, token);
    if (appsScriptResult.emailSent) return appsScriptResult;

    console.warn("CIVIL AI Google Apps Script delivery failed; checking Resend fallback", {
      providerStatus: appsScriptResult.providerStatus,
      errorCode: appsScriptResult.providerError?.code || "unknown"
    });
    if (!resendConfigured) return appsScriptResult;
  }

  if (resendConfigured) return await sendViaResend(env, email, token);

  console.warn("CIVIL AI verification email skipped: no email provider is configured");
  return {
    emailSent: false,
    provider: null,
    providerStatus: null,
    providerError: { code: "configuration_missing" }
  };
}
async function issueVerification(db, env, userId, email) {
  const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await digestHex(token);
  const now = Math.floor(Date.now() / 1000);

  // Persist the candidate token before delivery, but keep the previous token
  // valid until the provider confirms that the new email was accepted.
  await db.prepare("INSERT INTO email_verification_tokens (token_hash, user_id, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)")
    .bind(tokenHash, userId, now, now + VERIFICATION_SECONDS).run();

  let emailResult;
  try {
    emailResult = await sendVerificationEmail(env, email, token);
  } catch (error) {
    emailResult = {
      emailSent: false,
      providerStatus: null,
      providerError: { code: "delivery_exception", name: error instanceof Error ? error.name : "UnknownError" }
    };
  }

  if (!emailResult?.emailSent) {
    // A failed delivery must not invalidate the user's last working link.
    await db.prepare("UPDATE email_verification_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
      .bind(now, tokenHash).run();
    return emailResult || { emailSent: false, providerStatus: null, providerError: { code: "delivery_failed" } };
  }

  // Only retire older links after the provider has accepted the new message.
  await db.prepare("UPDATE email_verification_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL AND token_hash != ?")
    .bind(now, userId, tokenHash).run();
  return emailResult;
}


function response(payload, status, origin, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Origin",
    ...extraHeaders
  });
  if (origin === "https://civil-ai.pages.dev") {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const value of new Uint8Array(bytes)) binary += String.fromCharCode(value);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function digestHex(value) {
  return bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function derivePasswordHash(password, saltHex, iterations = PBKDF2_ITERATIONS) {
  const salt = Uint8Array.from(saltHex.match(/.{2}/g) || [], part => parseInt(part, 16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return bytesToHex(bits);
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

function cookieValue(request, name) {
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}

function sessionCookie(token, maxAge = SESSION_SECONDS) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${maxAge}`;
}

function clearSessionCookie() {
  return sessionCookie("", 0);
}

function hasDatabase(env) {
  return Boolean(env?.DB && typeof env.DB.prepare === "function");
}

async function rateLimit(env, bindingName, request) {
  const limiter = env?.[bindingName];
  if (!limiter || typeof limiter.limit !== "function") return false;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown-client";
  try {
    const result = await limiter.limit({ key: ip });
    return Boolean(result?.success);
  } catch {
    return false;
  }
}

async function createSession(db, userId) {
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = bytesToBase64Url(tokenBytes);
  const tokenHash = await digestHex(token);
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + SESSION_SECONDS;
  await db.prepare(
    "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(tokenHash, userId, now, expiresAt).run();
  return token;
}

export async function getSessionUser(request, env) {
  if (!hasDatabase(env)) return null;
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || token.length > 128) return null;
  const tokenHash = await digestHex(token);
  const now = Math.floor(Date.now() / 1000);
  return await env.DB.prepare(
    "SELECT u.id, u.email, u.email_verified, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active' LIMIT 1"
  ).bind(tokenHash, now).first();
}

async function hasActivePremiumEntitlement(db, userId) {
  const now = Math.floor(Date.now() / 1000);
  const entitlement = await db.prepare(
    "SELECT id FROM premium_entitlements WHERE user_id = ? AND status = 'active' AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) LIMIT 1"
  ).bind(userId, now, now).first();
  return Boolean(entitlement);
}

export async function resolveTeamPremiumContext(db, memberUserId, nowSeconds = Math.floor(Date.now() / 1000)) {
  const row = await db.prepare(
    "SELECT tm.owner_user_id, pe.plan_id FROM team_members tm JOIN premium_entitlements pe ON pe.user_id = tm.owner_user_id WHERE tm.member_user_id = ? AND tm.status = 'active' AND pe.status = 'active' AND pe.plan_id = 'team' AND pe.starts_at <= ? AND (pe.expires_at IS NULL OR pe.expires_at > ?) ORDER BY pe.starts_at DESC LIMIT 1"
  ).bind(memberUserId, nowSeconds, nowSeconds).first();
  return row?.owner_user_id ? { owner_user_id: row.owner_user_id, plan_id: row.plan_id } : null;
}

export async function requirePremium(request, env) {
  if (!hasDatabase(env)) return { allowed: false, status: 503, user: null };
  const user = await getSessionUser(request, env);
  if (!user || Number(user.email_verified) !== 1) return { allowed: false, status: 401, user: null };
  const now = Math.floor(Date.now() / 1000);
  const direct = await env.DB.prepare("SELECT plan_id FROM premium_entitlements WHERE user_id = ? AND status = 'active' AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY starts_at DESC LIMIT 1").bind(user.id, now, now).first();
  if (direct?.plan_id) return { allowed: true, status: 200, user: { ...user, quota_owner_id: user.id, team_role: 'owner' } };
  const team = await resolveTeamPremiumContext(env.DB, user.id, now);
  return team ? { allowed: true, status: 200, user: { ...user, quota_owner_id: team.owner_user_id, team_owner_id: team.owner_user_id, team_role: 'member', plan_id: team.plan_id } } : { allowed: false, status: 403, user };
}

async function readJson(request) {
  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) return { error: 415 };
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 8192) return { error: 413 };
  try { return { body: JSON.parse(raw) }; } catch { return { error: 400 }; }
}

export async function handleAuthRequest(request, env, origin) {
  const url = new URL(request.url);
  const route = url.pathname;
  const method = request.method;
  if (!route.startsWith("/api/auth/")) return null;

  if (route === "/api/auth/register" && method === "POST") {
    if (!await rateLimit(env, "AUTH_REGISTER_LIMITER", request)) {
      return response({ error: "Registration protection is not configured or temporarily unavailable." }, 503, origin);
    }
    if (!hasDatabase(env)) return response({ error: "Account storage is not configured yet." }, 503, origin);
    if (!hasConfiguredEmailProvider(env)) return response({ error: "Email verification service is not configured." }, 503, origin);
    const parsed = await readJson(request);
    if (parsed.error) return response({ error: "Invalid registration request." }, parsed.error, origin);
    const email = typeof parsed.body?.email === "string" ? parsed.body.email.trim().toLowerCase() : "";
    const password = typeof parsed.body?.password === "string" ? parsed.body.password : "";
    if (!EMAIL_RE.test(email) || email.length > 254 || password.length < 12 || password.length > 128) {
      return response({ error: "Enter a valid email and a password of 12–128 characters." }, 400, origin);
    }
    const existing = await env.DB.prepare("SELECT id, email_verified FROM users WHERE email = ? LIMIT 1").bind(email).first();
    if (existing) {
      // A previous registration may have created the account but the user may
      // have missed the verification email. Never replace its password or data.
      if (Number(existing.email_verified) !== 1) {
        try {
          const emailResult = await issueVerification(env.DB, env, existing.id, email);
          console.log("CIVIL AI existing-account verification retry", {
            emailSent: Boolean(emailResult?.emailSent),
            providerStatus: emailResult?.providerStatus ?? null,
            ...(emailResult?.providerError ? { providerError: emailResult.providerError } : {})
          });
        } catch (error) {
          console.error("CIVIL AI existing-account verification retry failed:", {
            name: error instanceof Error ? error.name : "UnknownError"
          });
        }
      }
      return response({
        message: "If an unverified account exists, check your inbox for a verification email. If it does not arrive, use Resend verification. If your email is already verified, sign in instead."
      }, 200, origin);
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const saltHex = bytesToHex(salt);
    const passwordHash = await derivePasswordHash(password, saltHex);
    const userId = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    try {
      await env.DB.prepare(
        "INSERT INTO users (id, email, password_salt, password_hash, email_verified, status, created_at) VALUES (?, ?, ?, ?, 0, 'active', ?)"
      ).bind(userId, email, saltHex, passwordHash, now).run();
      const emailResult = await issueVerification(env.DB, env, userId, email);
      if (!emailResult.emailSent) return response({ error: "Account created but verification email could not be sent. Use resend verification after service is restored." }, 503, origin);
      const token = await createSession(env.DB, userId);
      return response({
        user: { id: userId, email, email_verified: false },
        premium_access: false,
        verification_required: true,
        message: "Account created. Check your email to verify your account."
      }, 201, origin, { "Set-Cookie": sessionCookie(token) });
    } catch (error) {
      // Keep failed registrations from leaving an unusable account behind.
      // Never log request bodies, passwords, email addresses, or verification tokens.
      console.error("CIVIL AI registration failed:", {
        name: error instanceof Error ? error.name : "UnknownError",
        message: error instanceof Error ? error.message : "Unknown registration error"
      });
      try {
        await env.DB.batch([
          env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
          env.DB.prepare("DELETE FROM email_verification_tokens WHERE user_id = ?").bind(userId),
          env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId)
        ]);
      } catch (cleanupError) {
        console.error("CIVIL AI registration cleanup failed:", {
          name: cleanupError instanceof Error ? cleanupError.name : "UnknownError",
          message: cleanupError instanceof Error ? cleanupError.message : "Unknown cleanup error"
        });
      }
      return response({ error: "Unable to create account. Please try again." }, 500, origin);
    }
  }


  if (route === "/api/auth/verify-email" && method === "POST") {
    if (!await rateLimit(env, "AUTH_VERIFY_LIMITER", request)) {
      return response({ error: "Email verification protection is unavailable." }, 503, origin);
    }
    if (!hasDatabase(env)) return response({ error: "Account storage is not configured yet." }, 503, origin);
    const parsed = await readJson(request);
    if (parsed.error) return response({ error: "Invalid verification request." }, parsed.error, origin);
    const token = typeof parsed.body?.token === "string" ? parsed.body.token : "";
    if (token.length < 32 || token.length > 128) return response({ error: "Verification link is invalid or expired." }, 400, origin);
    const tokenHash = await digestHex(token);
    const now = Math.floor(Date.now() / 1000);
    const record = await env.DB.prepare("SELECT t.user_id FROM email_verification_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.used_at IS NULL AND t.expires_at > ? AND u.status = 'active' LIMIT 1").bind(tokenHash, now).first();
    if (!record) return response({ error: "Verification link is invalid or expired." }, 400, origin);
    const consumed = await env.DB.prepare("UPDATE email_verification_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?").bind(now, tokenHash, now).run();
    if (!consumed?.meta?.changes) return response({ error: "Verification link is invalid or expired." }, 400, origin);
    await env.DB.prepare("UPDATE users SET email_verified = 1 WHERE id = ? AND status = 'active'").bind(record.user_id).run();
    return response({ verified: true, message: "Email address verified successfully." }, 200, origin);
  }

  if (route === "/api/auth/resend-verification" && method === "POST") {
    if (!await rateLimit(env, "AUTH_VERIFY_LIMITER", request)) {
      return response({ error: "Email verification protection is unavailable." }, 503, origin);
    }
    if (!hasDatabase(env)) return response({ error: "Account storage is not configured yet." }, 503, origin);
    const parsed = await readJson(request);
    if (parsed.error) return response({ error: "Invalid request." }, parsed.error, origin);
    const email = typeof parsed.body?.email === "string" ? parsed.body.email.trim().toLowerCase() : "";
    if (!EMAIL_RE.test(email) || email.length > 254) return response({ error: "If the account exists and needs verification, an email will be sent." }, 200, origin);
    const user = await env.DB.prepare("SELECT id, email_verified FROM users WHERE email = ? AND status = 'active' LIMIT 1").bind(email).first();
    if (user && Number(user.email_verified) !== 1) {
      try {
        const emailResult = await issueVerification(env.DB, env, user.id, email);
        console.log("CIVIL AI verification resend result", {
          userFound: true,
          emailVerified: false,
          emailSent: Boolean(emailResult?.emailSent),
          providerStatus: emailResult?.providerStatus ?? null,
          ...(emailResult?.providerError ? { providerError: emailResult.providerError } : {})
        });
        if (!emailResult?.emailSent) {
          // Keep the public response generic to avoid revealing whether an email
          // address belongs to an account. Only the matching signed-in user gets
          // a precise delivery failure so the account UI can explain the retry.
          const sessionUser = await getSessionUser(request, env);
          if (sessionUser?.id === user.id) {
            return response({ error: "Verification email could not be sent right now. Please try again later." }, 503, origin);
          }
        }
      } catch (error) {
        console.error("CIVIL AI verification resend failed:", {
          name: error instanceof Error ? error.name : "UnknownError"
        });
        return response({ error: "Verification email could not be sent right now. Please try again later." }, 503, origin);
      }
    } else {
      console.log("CIVIL AI verification resend skipped", {
        userFound: Boolean(user),
        emailVerified: user ? Number(user.email_verified) === 1 : null,
        hasApiKey: Boolean(env?.RESEND_API_KEY),
        hasEmailFrom: Boolean(env?.EMAIL_FROM)
      });
    }
    return response({ message: "If the account exists and needs verification, an email will be sent." }, 200, origin);
  }

  if (route === "/api/auth/login" && method === "POST") {
    if (!await rateLimit(env, "AUTH_LOGIN_LIMITER", request)) {
      return response({ error: "Login protection is not configured or temporarily unavailable." }, 503, origin);
    }
    if (!hasDatabase(env)) return response({ error: "Account storage is not configured yet." }, 503, origin);
    const parsed = await readJson(request);
    if (parsed.error) return response({ error: "Invalid login request." }, parsed.error, origin);
    const email = typeof parsed.body?.email === "string" ? parsed.body.email.trim().toLowerCase() : "";
    const password = typeof parsed.body?.password === "string" ? parsed.body.password : "";
    if (!EMAIL_RE.test(email) || password.length > 128 || !password) {
      return response({ error: "Email or password is incorrect." }, 401, origin);
    }
    const user = await env.DB.prepare(
      "SELECT id, email, password_salt, password_hash, email_verified FROM users WHERE email = ? AND status = 'active' LIMIT 1"
    ).bind(email).first();
    const salt = user?.password_salt || "00000000000000000000000000000000";
    const expected = user?.password_hash || "0".repeat(64);
    const actual = await derivePasswordHash(password, salt);
    if (!user || !constantTimeEqual(actual, expected)) {
      return response({ error: "Email or password is incorrect." }, 401, origin);
    }
    const token = await createSession(env.DB, user.id);
    const emailVerified = Number(user.email_verified) === 1;
    const premiumAccess = emailVerified
      ? await hasActivePremiumEntitlement(env.DB, user.id)
      : false;
    return response({
      user: { id: user.id, email: user.email, email_verified: emailVerified },
      premium_access: premiumAccess
    }, 200, origin, { "Set-Cookie": sessionCookie(token) });
  }

  if (route === "/api/auth/logout" && method === "POST") {
    if (hasDatabase(env)) {
      const token = cookieValue(request, SESSION_COOKIE);
      if (token && token.length <= 128) {
        const tokenHash = await digestHex(token);
        await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
      }
    }
    return response({ logged_out: true }, 200, origin, { "Set-Cookie": clearSessionCookie() });
  }

  if (route === "/api/auth/me" && method === "GET") {
    if (!hasDatabase(env)) return response({ error: "Account storage is not configured yet." }, 503, origin);
    const user = await getSessionUser(request, env);
    if (!user) return response({ user: null, premium_access: false }, 200, origin);
    const emailVerified = Number(user.email_verified) === 1;
    const premiumAccess = emailVerified
      ? await hasActivePremiumEntitlement(env.DB, user.id)
      : false;
    return response({
      user: { id: user.id, email: user.email, email_verified: emailVerified },
      premium_access: premiumAccess
    }, 200, origin);
  }

  return response({ error: "Method not allowed or auth route not found." }, 405, origin);
}
