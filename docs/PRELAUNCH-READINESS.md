# CIVIL AI prelaunch readiness
This is a checklist, not evidence that checks passed. No production changes are made by this document.

## Before launch
- Confirm landing page, app navigation, mobile layout and contact enquiry delivery.
- Test signup, email verification, login/logout, free calculators and AI assistant using test accounts.
- In isolated test environment, verify premium entitlements, quota reservation, output persistence and retry idempotency for each tool; do not consume production quotas.
- Verify mix design lab trial workflow, drawing takeoff page limits/OCR, report print and CSV exports, project management and team isolation using separate test accounts.
- Complete mode-aware Razorpay billing implementation: test/live plan mappings, subscriptions, payments, refunds, receipts and webhook event handling. Keep live checkout disabled.
- Run automated tests and read-only checks; investigate failing or pending checks before merge.
- Review terms, privacy, support, pricing, tax/invoice requirements and applicable registration obligations before accepting payments. Do not assume turnover alone resolves all obligations.
- Review D1 migration history and backup before any separately approved production migration. Never edit applied migrations.

## After launch / explicit approval
- Configure live credentials and live webhook secret separately; never commit secrets.
- Confirm applicable tax and invoice setup before enabling sales.
- Perform an explicitly approved live payment validation; enable live checkout only after approval.
- No live renewal tests or real charges without explicit approval.

## Previously reported (recheck before release)
- Contact email and email verification worked.
- Synthetic CSV and report print preview worked.
- Team cross-account testing, lab validation, billing mode separation and remaining audit failures require confirmation.
