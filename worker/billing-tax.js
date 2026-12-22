const COUNTRY_CODE = /^[A-Z]{2}$/;
const INDIAN_STATE_CODE = /^\d{2}$/;
const GSTIN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function integerAmount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function cleanCountry(value) {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

function configuredBasisPoints(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 10000 ? parsed : null;
}

export function validateGstin(value, expectedStateCode) {
  if (typeof value !== "string") return false;
  const gstin = value.trim().toUpperCase();
  return GSTIN_PATTERN.test(gstin) &&
    (!expectedStateCode || gstin.slice(0, 2) === expectedStateCode);
}

function unavailable(reason, extra = {}) {
  return { status: "needs_configuration", reason, ...extra };
}

function calculateIndianGst({ taxableAmountMinor, currency, buyer, seller, env }) {
  if (currency !== "INR") return unavailable("india_gst_requires_inr_pricing");
  const sellerGstin = typeof env.CIVIL_AI_GSTIN === "string" ? env.CIVIL_AI_GSTIN.trim().toUpperCase() : "";
  const sellerState = typeof env.CIVIL_AI_GST_STATE_CODE === "string" ? env.CIVIL_AI_GST_STATE_CODE.trim() : "";
  const rateBps = configuredBasisPoints(env.CIVIL_AI_GST_RATE_BPS);
  if (env.CIVIL_AI_GST_REGISTERED !== "true" || !validateGstin(sellerGstin, sellerState) ||
      !INDIAN_STATE_CODE.test(sellerState) || rateBps === null) {
    return unavailable("indian_seller_gst_configuration_incomplete");
  }
  const buyerState = typeof buyer?.address?.state_code === "string" ? buyer.address.state_code.trim() : "";
  if (!INDIAN_STATE_CODE.test(buyerState)) return unavailable("buyer_indian_state_code_required");
  if (buyer?.tax_id && !validateGstin(buyer.tax_id, buyerState)) {
    return { status: "invalid", reason: "buyer_gstin_invalid_or_state_mismatch" };
  }

  const sameState = sellerState === buyerState;
  const totalTax = Math.round(taxableAmountMinor * rateBps / 10000);
  const cgst = sameState ? Math.floor(totalTax / 2) : 0;
  const sgst = sameState ? totalTax - cgst : 0;
  const igst = sameState ? 0 : totalTax;
  return {
    status: "calculated",
    jurisdiction: "IN",
    supply_type: sameState ? "intra_state" : "inter_state",
    currency,
    taxable_amount_minor: taxableAmountMinor,
    tax_rate_bps: rateBps,
    cgst_minor: cgst,
    sgst_minor: sgst,
    igst_minor: igst,
    total_tax_minor: totalTax,
    total_amount_minor: taxableAmountMinor + totalTax,
    buyer_tax_id_type: buyer?.tax_id ? "GSTIN" : "unregistered_or_not_provided",
    seller_gstin: sellerGstin
  };
}

async function calculateForeignTax({ taxableAmountMinor, currency, buyer, env, planId }) {
  const endpoint = typeof env.CIVIL_AI_GLOBAL_TAX_URL === "string" ? env.CIVIL_AI_GLOBAL_TAX_URL.trim() : "";
  const token = typeof env.CIVIL_AI_GLOBAL_TAX_TOKEN === "string" ? env.CIVIL_AI_GLOBAL_TAX_TOKEN : "";
  if (!endpoint || !token) return unavailable("international_tax_provider_not_configured");
  let parsed;
  try {
    parsed = new URL(endpoint);
    if (parsed.protocol !== "https:") return unavailable("international_tax_provider_must_use_https");
  } catch {
    return unavailable("international_tax_provider_url_invalid");
  }

  const response = await fetch(parsed.toString(), {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + token,
      "Content-Type": "application/json",
      "Accept": "application/json"
    },
    body: JSON.stringify({
      customer: {
        country: buyer.country,
        address: buyer.address,
        tax_id: buyer.tax_id || null,
        customer_type: buyer.customer_type || "individual"
      },
      currency,
      line_items: [{ reference: planId, amount_minor: taxableAmountMinor, quantity: 1, product_type: "saas_subscription" }]
    })
  });
  if (!response.ok) return unavailable("international_tax_provider_request_failed", { provider_status: response.status });
  const result = await response.json().catch(() => null);
  if (!result || !integerAmount(result.tax_amount_minor) || !integerAmount(result.total_amount_minor) ||
      result.total_amount_minor !== taxableAmountMinor + result.tax_amount_minor ||
      result.currency !== currency || typeof result.tax_type !== "string" ||
      !Array.isArray(result.breakdown)) {
    return unavailable("international_tax_provider_response_invalid");
  }
  return {
    status: "calculated",
    jurisdiction: buyer.country,
    currency,
    taxable_amount_minor: taxableAmountMinor,
    tax_amount_minor: result.tax_amount_minor,
    total_amount_minor: result.total_amount_minor,
    tax_type: result.tax_type,
    breakdown: result.breakdown,
    provider_reference: typeof result.reference === "string" ? result.reference.slice(0, 160) : null,
    tax_id_validation: result.tax_id_validation === "valid" || result.tax_id_validation === "invalid"
      ? result.tax_id_validation : "not_confirmed"
  };
}

export async function calculateBillingTax({ taxableAmountMinor, currency, buyer, env, planId }) {
  if (!integerAmount(taxableAmountMinor) || taxableAmountMinor <= 0) {
    return { status: "invalid", reason: "taxable_amount_must_be_positive_integer_minor_units" };
  }
  const country = cleanCountry(buyer?.country);
  if (!COUNTRY_CODE.test(country)) return { status: "invalid", reason: "valid_customer_country_required" };
  if (!buyer?.address || cleanCountry(buyer.address.country || country) !== country) {
    return { status: "invalid", reason: "billing_address_country_must_match_customer_country" };
  }
  const normalizedBuyer = { ...buyer, country };
  if (country === "IN") {
    return calculateIndianGst({
      taxableAmountMinor, currency, buyer: normalizedBuyer,
      seller: null, env: env || {}
    });
  }
  return calculateForeignTax({
    taxableAmountMinor, currency, buyer: normalizedBuyer, env: env || {}, planId
  });
}
