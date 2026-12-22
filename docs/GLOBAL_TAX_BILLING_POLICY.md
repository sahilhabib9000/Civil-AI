# CIVIL AI Global Tax & Billing Policy

Status: implementation specification only — NOT tax advice, NOT an activated tax configuration.

This document defines the safe architecture for India-based CIVIL AI subscriptions sold to Indian and international customers. It deliberately does not invent tax registrations, rates, tax classifications, or country thresholds. Those values must be approved by a qualified Indian CA/tax adviser and, where required, a local adviser in the customer's jurisdiction before live billing is enabled.

## 1. Non-negotiable safety rules

- Never assume that a customer is outside India solely from IP address, browser locale, phone number, or selected currency.
- Never assume that every foreign sale is automatically an export of services or zero-rated.
- Never apply a universal 18% rate to every CIVIL AI plan without a CA-approved SAC/service classification and effective-date review.
- Never treat the `USD` display option in the public plan catalogue as proof that USD checkout, foreign tax collection, or foreign settlement is implemented.
- Never enable live payments or change production payment credentials as part of tax-policy work without explicit owner approval.
- If a required tax rule, registration, customer-location evidence, or tax-provider decision is missing, fail closed for that jurisdiction or route the transaction to manual review. Do not silently charge zero tax.
- Store the tax decision used at checkout as an immutable invoice snapshot. Later rule changes must not rewrite prior invoices.

## 2. Customer location and evidence

At checkout, collect and validate:
- Country of residence / business establishment.
- Billing address, including state/province and postal code where relevant.
- Customer type: individual (B2C) or business (B2B).
- Business legal name and tax registration number when supplied and relevant.
- Evidence needed to determine customer location under the applicable law.

Use multiple consistent evidence sources where the law requires them. IP geolocation is supporting evidence only and must not be the sole source of tax jurisdiction.

## 3. India domestic supplies

The Indian tax decision must use the supplier's legally registered location, the legally determined place of supply, the customer details, the service classification (including CA-approved SAC), the applicable registration status, and the law effective on the invoice date.

For a taxable domestic supply:
- Same-State supply: calculate CGST and SGST/UTGST as applicable.
- Inter-State supply: calculate IGST as applicable.
- Rates and tax components must come from a versioned, approved tax configuration, never from a frontend constant.
- Invoice must show supplier identity/GSTIN when registered, customer details as required, invoice number/date, service description/SAC, taxable value, tax rate and component amounts, currency, and other legally required particulars.
- If GST registration is not yet active or a mandatory registration trigger is reached, do not represent the business as GST-registered and do not issue a GST tax invoice. Escalate for registration/compliance review.

The service classification and rate for CIVIL AI SaaS / AI engineering tools must be confirmed by an Indian CA. Do not assume that every feature has the same classification without review.

## 4. Export of services from India

A foreign billing address alone does not establish an export of services.

Before applying India's zero-rated export treatment, the server-side decision must verify and retain evidence for every condition applicable under the IGST Act on the transaction date, including:
- Supplier located in India.
- Recipient located outside India.
- Place of supply outside India under the correct statutory rule.
- Payment condition satisfied using a permitted receipt/settlement route.
- Supplier and recipient are not merely establishments of the same person, where that statutory condition applies.

When registered and eligible to export without payment of IGST, use a valid LUT/Bond route and the legally required invoice declaration. Track LUT reference, financial-year validity, export invoice, payment realisation and supporting bank/payment-provider evidence. If the LUT is absent/expired or eligibility is uncertain, do not silently mark the invoice zero-rated; use the CA-approved alternative route or block/manual-review the transaction.

The applicable law and amendments must be checked as of the invoice date. A proposed amendment or a future effective date must not be applied early.

## 5. International indirect taxes

For customers outside India, determine the relevant country/territory and B2B/B2C status. Countries can impose VAT, GST, consumption tax, or sales tax on remotely supplied digital services. Their place-of-supply rules, registration thresholds, simplified schemes, tax-ID validation, invoice requirements, tax-inclusive pricing rules and filing duties differ.

CIVIL AI must not hardcode one worldwide rate. Before accepting taxable sales in a jurisdiction, choose and configure one of:
1. A vetted tax-calculation/merchant-of-record provider whose contract and coverage include the actual SaaS supply and target countries; or
2. A reviewed country-by-country tax configuration maintained by an accountable tax professional, including registration numbers, effective dates, thresholds, product tax codes, B2B reverse-charge treatment, and invoice wording.

Until the required registration and rule are configured, the jurisdiction must be marked `review_required` and checkout must not claim that tax is zero or that CIVIL AI is compliant there. A manual allowlist may be used only after professional approval.

## 6. Pricing, currency and checkout

- Keep plan base prices separate from tax.
- Decide and clearly disclose whether displayed prices are tax-exclusive or tax-inclusive in each market.
- Currency selection is not a tax-location signal.
- Currency conversion, foreign card acceptance, settlement currency, recurring mandates and tax calculation are separate capabilities.
- Existing Razorpay subscription integration is explicitly Test Mode and its current subscription-plan creation uses INR. Do not advertise USD or global recurring checkout as operational until a separate provider/currency capability review and end-to-end test passes.
- A payment provider's own tax support must not be assumed. Confirm its coverage, merchant obligations, refund support and invoice data before integration.

## 7. Invoice, credit note and audit records

For every successful charge retain:
- Customer and supplier identity snapshot.
- Billing country/state/postal code and B2B/B2C classification.
- Tax evidence and tax-ID validation result where applicable.
- Product/plan, billing period, base amount, currency, exchange-rate source/time if used.
- Tax jurisdiction, tax type, rate, taxable amount, tax amount and legal basis/config version.
- Export classification, LUT/Bond reference and payment-realisation reference when applicable.
- Provider order/payment/subscription IDs, timestamps and invoice/credit-note identifiers.
- Refund, cancellation, chargeback and tax-adjustment linkage.

Protect tax and invoice records with least-privilege access, tamper-evident audit history, retention controls and export capability for accounting.

## 8. Required rollout gates

Do not enable live tax collection or live recurring billing until all gates pass:

1. Indian CA confirms the legal entity/registration path, GST registration requirement and effective date, supplier location, SAC/service classification, rate, invoice format, place-of-supply treatment, LUT/export eligibility and payment receipt route.
2. International market list is explicitly selected. For each target jurisdiction, document B2B/B2C treatment, registration threshold/obligation, local tax registration, tax rate/product code, invoice requirements, and filing responsibility.
3. Select and contract a tax calculation / merchant-of-record solution if required; confirm that it supports CIVIL AI's SaaS model, recurring subscriptions, refunds and selected countries.
4. Implement server-side tax calculation and immutable invoice/credit-note records; never trust frontend-supplied tax values.
5. Add automated tests for intra-State, inter-State, export with valid LUT, export without valid LUT, missing/contradictory location evidence, B2B tax ID, B2C, foreign VAT/GST, unconfigured country, refunds, renewals and effective-date changes.
6. Complete independent accounting/legal review and a separate live-payment approval. Until then, keep the existing Test Mode-only payment restriction and do not run real charges.

## 9. Current repository observations

- One-time Razorpay payment code validates INR orders and is Test Mode only.
- Razorpay recurring subscription code is also Test Mode only and creates monthly plans in INR.
- The public `/api/plans` response lists `INR` and `USD` currency options, but that alone does not implement USD pricing or foreign tax handling.
- Existing plan prices are INR-denominated. The current checkout copy says applicable taxes are not included.
- Therefore, this document is the approved design baseline, not evidence that global tax calculation or international checkout is already implemented.

## 10. Official references for implementation review

- CBIC GST sectoral FAQs: https://cbic-gst.gov.in/hindi/sectoral-faq.html
- IGST Act, 2017 (official CBIC tax information portal): https://taxinformation.cbic.gov.in/content-page/explore-act/1000622/1000001
- GST Council FAQ / export competitiveness recommendations: https://www.gstcouncil.gov.in/sites/default/files/2026-10/faqs_on_recommendations_made_in_57th_gst_council_meeting_0.pdf
- OECD Consumption Tax Trends / cross-border digital services: https://www.oecd.org/en/publications/consumption-tax-trends-2024_dcd4dd36-en/full-report/component-6.html

These references are starting points, not a substitute for checking the latest consolidated Acts, rules, notifications and local-country guidance at the date of each supply.
