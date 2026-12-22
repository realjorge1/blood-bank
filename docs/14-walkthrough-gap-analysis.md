# Haemos | Walkthrough gap analysis and delivery plan

21 December 2026 · Repository b4dc89a · Reference: Web APP Walkthrough.pdf, 36 pages

## Decision

Keep the existing unit ledger and staff workflows. Add a planning section using the same API. The largest missing capability is the chain from **requested quantities → daily forecasts → dated shortages → explainable replenishment → reconciled reports**. Building charts first would hide the absence of demand records. If a hospital requests ten units and receives six, counting issues alone loses four units of demand.

The PDF describes a November 2026 localhost recording with synthetic fallback. Its figures are examples. This review compares the document text with local routes, components, API services, migrations and requirements. It does not verify a deployed instance, visual parity or live database behaviour. “Missing” means no working path found in this checkout.

## Screen-by-screen findings

| PDF pages | Current coverage | Work to close the gap |
|---|---|---|
| 3–5 · Navigation | Partial. Overview, Donors, Donations, Laboratory, Inventory, Requests and Cold chain. | Keep the unit journey. Group forecasting, shortages, expiry, wastage and replenishment under Planning. Add Reports and permission-controlled administration. Provide shared reporting dates, theme switch, actionable notification bell and signed-in account menu. Sidebar colour is secondary. |
| 6–9 · Alerts | Partial. Expiry pressure and stock levels exist. | Link three counters to their filtered lists. Count low group/component pairs, urgent available units and total additional units over seven days. Distinguish units from categories. Show unavailable when a plan is missing. |
| 7–9 · Performance | Partial. Current stock, group views, expiry and recent losses exist. | Add period receipts, issues, discarded units, closing inventory, fulfilment and waste/receipts with comparison periods. Label current versus historical stock and show minimum, available and status. Add the replenishment preview. |
| 10–15 · Demand forecasting | Missing. The expiry horizon describes stock ageing. | Support all eight groups × red cells, platelets, plasma and whole blood. Show historical observations, forecast boundary, seven daily estimates, 95% prediction band, accessible values, weekly sum, run date, model/version and rerun history. |
| 16–18 · Inventory | Substantial. Search, filters, unit identity, location, expiry ordering, supplier receipt, disposal and history have implementation paths. | Verify multi-unit receipt and disposal confirmation with a real test database. Connect authorised issue from unit detail to a request. Preserve history after removal from available stock. |
| 17 · Issue | Placeholder. Migration 0007 defines groundwork. Requests pages explicitly show M6 pending. | Implement request lines, outstanding quantities, sample and crossmatch records, reservation, cancellation, partial fulfilment and final issue. Apply existing eligibility checks before earliest-expiry ordering. |
| 19–20 · Shortage assessment | Partial. Minimum holdings are configured by red-cell group. | Extend to group × component, including zero-stock rows. Show available, minimum and gap today, then dated deficits for each of seven days. Keep missing thresholds distinct from zero. |
| 21–23 · Wastage | Partial. Overview uses 30 days and combines discarded units and donations. API groups losses by category and reason. | Provide separate component and reason charts, counts, percentage shares, tooltips and underlying records for a selected period. Keep discarded donations separate from unit losses. Retain unknown reasons in totals. |
| 24–25 · Expiry | Partial. Unit badges and horizon use server time. Overview reads a limited list. | Add a complete sortable worklist with ID, group, component, location, time left and urgency. Compute totals across all pages. Review warning rules with staff. The PDF calls two days urgent for red cells while the code uses 24 hours. |
| 26–27 · Replenishment | Missing. | Show predicted demand, usable stock, additions, policy adjustments and recommended quantity per category. Generate a dated advisory plan with totals, assumptions and review status. |
| 28–29 · Reports | Missing consolidated report. Stock counts cover a different task. | Add opening balance, movements, expected and actual close, variance, active plan categories, model version and authorised JSON download. |
| 30–31 · Data management | Partial. Inventory writes audit entries. Health routes and API client exist. | Add facility-scoped audit search by time, actor, action and entity, with links to records. Display backend mode, last successful update, ledger reconciliation and failures. Never silently replace failed reads with synthetic figures. |
| 32 · Users and access | Development identity and role checks exist. Web client defaults to a development administrator. | Implement sign-in, sign-out, session expiry, user lifecycle, role assignments and server-side facility isolation. Disable development identity outside development. |
| 32 · Settings | Partial configuration in code and facility data. No dedicated screen found. | Add authorised, audited changes to stock minimums, expiry warnings and planning policy with validation, effective dates and history. Specific controls are proposals because the recording never opened Settings. |
| 33–36 · Integration | Missing shared planning run and report provenance. | Carry facility, time zone, data cutoff, forecast run and policy version through every summary, detail view and export. Show stale results after relevant changes. |

## Delivery sequence

### 1. Establish trustworthy transactions and access — highest priority

* **Product and operations** agree what counts as a receipt, demand, cancellation, return and disposal. Separate available, reserved and total physical units. Count a unit entering the ledger once, including locally produced components. Avoid counting a donation and its derived units as equivalent inventory.
* **API and web** finish M6 using the existing migration and transaction patterns. Record requested, fulfilled and unfilled quantities even when stock is zero. Protect against repeated submissions and competing reservations. Preserve an audit trail for corrections.
* **Access team** can work concurrently on real identities and permissions. Keep testing on isolated synthetic data until this passes. Require independent operational review before real use.
* **Exit test** request ten, issue six, retain four outstanding. Two concurrent attempts to issue the same unit produce one issue. A user from another facility cannot read the record or export it.

### 2. Make every descriptive screen agree

* **API** build shared period aggregates and a paginated expiry query. Use facility-local date boundaries. For a selected request cohort, divide fulfilled units by valid requested units at cutoff. Divide discarded units by received units for the same reporting window. Display an undefined rate as unavailable. Compare equal-duration periods and label the baseline.
* **Web** deliver date controls, KPI cards, current shortages, expiry and wastage drill-downs, audit viewer and basic JSON reconciliation together. Keep live stock separate from historical closing balances.
* **Exit test** opening 10 + receipts 5 − issues 3 − disposals 1 = closing 11 with no other movements. A reservation changes availability without changing physical stock. Test over 200 units, empty categories, midnight boundaries and repeated disposal submissions.

### 3. Deliver a reproducible seven-day forecast

* **Data team** build daily requested quantities by facility, group and component. Distinguish missing records from confirmed zero demand. Version corrections and record the training cutoff. For the demo, use a labelled synthetic dataset and seasonal-naive baseline while request history accumulates.
* [Current requirements](01-product-requirements.md) defer predictive forecasting pending at least 12 months of real data. Update the roadmap to distinguish demo delivery from operational validation. Assess completeness per category before enabling operational results.
* Compare seasonal naive, random forest, gradient boosting and the actual seasonal statistical implementation using successive historical cutoffs. Record mean absolute error, bias and interval coverage by category and horizon. Document any external inputs before calling the model SARIMAX. Only expose runnable models. Display the model actually used and disclose failures.
* **Exit test** the A+ plasma example 5, 6, 4, 5, 6, 4, 5 sums to 35. Verify bounds and dates, historical versus future separation, sparse history, reruns and readable chart labels at narrow widths. A 95% interval describes uncertainty, not accuracy.

### 4. Turn forecasts into decisions

* **API and operations** simulate each day using eligible opening units, expiry times, confirmed arrivals and projected demand. Consume earliest eligible stock first. Account for reservations and committed requests once. Track unmet demand separately so a missed unit is not counted again each day. Document whether outstanding requests carry forward.
* Calculate today's gap as max(0, minimum − available). Show projected unmet demand separately from a policy buffer. Derive the proposed delivery schedule by adding enough supply at each feasible arrival to meet the approved target. Flag any gap before the earliest arrival. Save each adjustment and its reason. Require human review.
* **Web** link the dashboard to category projections and the full plan. Include the saved run in reports and exports. Add notifications, profile and theme controls. Finish keyboard, mobile, loading, failure and stale-data checks.
* **Exit test** 9 available against 12 gives a current gap of 3. A sufficient category today can still run short after expiry. For 49 predicted and 25 usable, the simple gap is 24. Show 39 only when a documented rule explains the additional 15. The example plan totals 39 + 28 + 14 = 81 across three categories.

## Resolve the recording discrepancies before sign-off

1. **Disposal consistency.** Dispose a near-expiry unit in a test facility. It must disappear from available and actionable expiry lists, remain in history and write one audit event. Refresh affected summaries and mark prior plans stale. Verify from a second session.
2. **Reporting dates.** The sample disposal is dated 28 November while the report ends 31 October. An unchanged October waste total may be correct. Confirm the November window increases by one and October remains unchanged. Label live panels explicitly.
3. **Model identity.** The recording selects Gradient Boosting while reporting seasonal-naive-v1. Test selector, run response, chart, saved plan and JSON against the same run ID. Keep November 1–7 labelled as historical demo dates.
4. **Deployment.** Test startup, persistence after restart, API failure and recovery in staging. Confirm the displayed environment and database source. Check chart axes, tooltips, theme contrast and dropdowns in the browser. The recording alone cannot establish these behaviours.

## Implementation anchors

* [Navigation](../apps/web/src/components/shell/sections.ts) · [Overview and 200-row limit](../apps/web/src/app/page.tsx) · [Inventory](../apps/web/src/app/inventory/page.tsx) · [Expiry bands](../apps/web/src/lib/domain/expiry.ts)
* [Request placeholder](../apps/web/src/app/requests/m6-placeholder.tsx) · [Request schema](../apps/api/src/db/migrations/0007_requests_and_issuance.sql) · [Development identity](../apps/web/src/lib/data/api.ts)
* [API modules](../apps/api/src/modules/registry.ts) · [Minimum holdings](../apps/api/src/modules/inventory/domain.ts) · [Inventory, audit and wastage](../apps/api/src/modules/inventory/service.ts) · [Web data gateway](../apps/web/src/lib/data/gateway.ts)
