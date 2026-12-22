# Planning and reports

Open Monitoring → Planning & reports at /planning. The six dedicated views are /planning/stock, /planning/expiry, /planning/loss, /planning/forecast, /planning/plan and /planning/report. Deploy the web and API together and apply migration 0017_planning_runs to persistent databases. Browser tests use a disposable database.

## Read the shelf

The selector changes ledger reporting periods (7, 30, 90 or 365 trailing days). Shelf and expiry information are current as of the displayed cutoff. Reload for later transactions. Issuable totals exclude expired units and unresolved temperature excursions. These totals do not determine clinical eligibility.

Reconciliation compares available-status transitions with recorded available status. A unit created internally or received externally counts once. Expiry and holds can explain why usable stock differs from recorded stock. Waste counts discarded units separately from donation losses. Losses can exceed receipts when previously acquired stock is discarded. A zero denominator leaves the ratio undefined.

Expand the 32-category table to preview minimums. Users with facility:threshold:manage can save them for the facility. Red cell settings are shared with dashboard group bars. Clearing an override restores the default. Other categories without a setting remain unset. Threshold edits are audited. Notification counts reflect the last navigation snapshot. Theme selection is stored on this device.

## Supply demand

- Synthetic generates 112 days of demonstration data across 32 combinations. Inventory remains the facility snapshot.
- Daily counts accepts 84–730 anonymous integers for one category in chronological order, separated by whitespace or commas.
- CSV accepts several categories. Use the exact header below, one record per group, component and day. The last day must match the UTC cutoff date. Use contiguous dates per category with explicit zeros. Each total is for the preceding 24 hours ending at the same UTC time as the snapshot. Component keys are red_cells, platelets, plasma and whole_blood. This excerpt shows the format only.

```csv
date,group,component,units
2026-12-20,O+,red_cells,5
2026-12-21,O+,red_cells,6
```

Enter aggregate demand only. No patient or donor identifiers. Issues underestimate unmet demand. The operational validation requirement in the product requirements still applies. Request integration is deferred.

## Compare six models

Each model predicts eight successive held-out weeks. Training stops before each week. The comparison ranks mean absolute error for the selected category. Positive bias means overprediction. Bounds use the pooled 95th percentile of 56 absolute errors. Coverage is unverified, especially for sparse series. Selecting a model applies it across the current scenario.

- Seasonal naive repeats the last seven observations.
- Weekday mean averages matching weekdays.
- Linear trend fits a separate least-squares line for each weekday.
- Gradient boosting fits up to 32 regression stumps to residuals at a learning rate of 0.4.
- Random Forest averages 24 bootstrap regression trees with depth up to six. It samples three predictors per split from weekday, time, seven- and fourteen-day lags and their average. The seed is fixed for reproducibility.
- SARIMAX uses a restricted (1,0,0) × (1,0,0) seasonal specification with period seven, intercept and deterministic linear time as the exogenous regressor. It estimates residual coefficients by alternating conditional least squares. It does not fit external hospital or event variables.

## Review the plan

The forecast uses rolling 24-hour intervals labelled by UTC end date. Each day excludes stock expiring by day end, then consumes earliest-expiring stock first. Only include arrivals available at the start of that day and usable through the end of the week. Enter arrivals separately for each selected category. Unmet units count once. The optional facility minimum sets a floor on the chosen ending buffer. The schedule lists each shortage, week-end top-up and latest arrangement date given the lead time. Early gaps require human review. No purchase, reservation or issue is authorised.

Save a scenario explicitly before changing periods or routes. Saved runs include the aggregate input series, active model, forecasts, errors, daily projections, supply assumptions and plan. The ten latest are shown per facility and user. These are historical snapshots. Refresh and rerun for current stock. Export JSON to retain a copy. The development identity is shared by role until real authentication is implemented. Use synthetic or approved anonymous data only.
