# Balensia documentation

[Project setup](../README.md) · [API guides](api-workflows/README.md) · [Service health](api-workflows/system/README.md#check-service-health)

## Start with the task

| I need to | Open |
| --- | --- |
| Diagnose a failed scheduled payment | [Scheduler ownership and recovery](runbooks/OPS-004-deploy-and-rollback.md#production-scheduling) · [Lifecycle and projections](api-workflows/expense/recurring.md) |
| Respond to an alert | [Alert runbook](runbooks/OBS-001-alerts.md) · [Staging checks](runbooks/OBS-001-T07-staging-verification.md) |
| Recover data | [Backup and restore](runbooks/OPS-002-backup-restore-operations.md) · [Restoration drill](runbooks/OPS-002-T06-restoration-drill.md) |
| Verify rupees and paise | [Money migration](data/DAT-001-T06-cutover-runbook.md) · [Rounding rules](decisions/ADR-0003-money-representation.md) |
| Test a change | [End-to-end setup](testing/TST-001-T05-e2e-setup.md) · [Smoke tests](testing/TST-001-T07-smoke-tests.md) |
| Review an API change | [Request and response guides](api-workflows/README.md) · [Backend setup](../backend/README.md) |

## Engineering reference

Runbooks describe operating procedures. Decision records capture the rationale and approval status at the time. Treat dated experiments, counts and inventories as historical evidence.

### Runbooks

- [OBS-001-T04 error aggregation setup](runbooks/OBS-001-T04-error-aggregation-setup.md)
- [OBS-001-T07: Observability verification in staging](runbooks/OBS-001-T07-staging-verification.md)
- [OBS-001 alert runbook](runbooks/OBS-001-alerts.md)
- [OPS-002-T06: Restoration drill runbook](runbooks/OPS-002-T06-restoration-drill.md)
- [OPS-002 backup and restore operations](runbooks/OPS-002-backup-restore-operations.md)
- [Deploy and roll back Balensia](runbooks/OPS-004-deploy-and-rollback.md)

### Recovery scope

- [OPS-002-T04: Redis and receipt recovery expectations](ops/OPS-002-T04-redis-and-receipt-recovery.md)

### Testing

- [TST-001-T05: Playwright end-to-end user journeys](testing/TST-001-T05-e2e-setup.md)
- [TST-001-T07: backup/restore and deployment smoke tests](testing/TST-001-T07-smoke-tests.md)
- [TST-001-T01: Risk-to-test coverage matrix](testing/TST-001-risk-coverage-matrix.md)

### Data and money

- [DAT-001-T02: Amount field and arithmetic-path inventory](data/DAT-001-T02-amount-field-and-arithmetic-inventory.md)
- [Money migration and legacy field removal](data/DAT-001-T06-cutover-runbook.md)
- [DAT-002-T01: Schema and index inventory](data/DAT-002-T01-schema-and-index-inventory.md)

### Design decisions

- [ADR-0001: Retire synthetic ML spending forecasting](decisions/ADR-0001-retire-synthetic-ml-forecast.md)
- [ADR-0002: Classify authoritative versus disposable stores (OPS-002-T01)](decisions/ADR-0002-authoritative-vs-disposable-stores.md)
- [ADR-0003: Represent money as integer minor units (DAT-001-T01)](decisions/ADR-0003-money-representation.md)
- [ADR-0004: Choose a migration runner (DAT-003-T01)](decisions/ADR-0004-migration-runner-choice.md)
- [ADR-0005: Provisional RPO/RTO for authoritative stores (OPS-002-T02)](decisions/ADR-0005-backup-rpo-rto.md)
- [ADR-0006: up/verify context shape and forward-fix policy (DAT-003-T03)](decisions/ADR-0006-migration-up-verify-forward-fix-conventions.md)
- [ADR-0007: Account deletion policy -- immediate vs. delayed (PRV-001-T02)](decisions/ADR-0007-account-deletion-policy.md)
- [ADR-0008: Financial derived-data boundary, classification and invalidation contracts (ARC-001-T01..T04)](decisions/ADR-0008-financial-derived-data-boundary.md)
- [ADR-0009: Vision-model OCR fallback (OCR-006-T01..T05)](decisions/ADR-0009-vision-model-ocr-fallback.md)

### Privacy and data inventory

- [PRV-001-T01: User-linked collections and external data inventory](privacy/PRV-001-T01-user-data-and-external-services-inventory.md)

### Notification policy

- [Notification capabilities](notifications/implemented-capabilities.md)

### Budget rules

- [BUD-001-T01: Category budget and total-budget invariants](budgets/BUD-001-T01-category-budget-invariants.md)

### Search behavior

- [EXP-002-T01: Filter contract and supported combinations](expense/EXP-002-T01-filter-contract-and-combinations.md)
- [EXP-002-T03/T04: Normalized/searchable fields decision, and the indexed query service](expense/EXP-002-T03-T04-normalized-fields-and-query-service.md)

### Report insights migration

- [ANL-001 T04-T07: Migrating chart insights to backend-authoritative data](analytics/ANL-001-T04-T07-insights-migration.md)

### Client state and performance

- [FE-003-T07: Before/after bundle measurements](frontend/FE-003-T07-before-after-bundle-measurements.md)
- [FE-001-T01: query-consuming screen inventory](frontend/query-state-inventory.md)

### Model quality and promotion

- [ML-001-T02: Deduplication and label-ambiguity quantification](ml/ML-001-T02-deduplication-and-label-ambiguity.md)
- [ML-001-T06: Manual promotion gates and rollback criteria](ml/ML-001-T06-promotion-and-rollback.md)
- [ML-001-T07: Evaluation report and model card](ml/ML-001-T07-evaluation-report-and-model-card.md)
- [ML-001-T01: Dataset provenance and label-taxonomy documentation](ml/ML-001-dataset-provenance-and-taxonomy.md)
- [ML-003-T01 — Confidence calibration on grouped validation data](ml/ML-003-T01-confidence-calibration.md)
- [ML-003-T02 — Coverage/quality abstention threshold policy](ml/ML-003-T02-coverage-quality-thresholds.md)

### Receipt recognition research

- [OCR-006-T01: OCR failure corpus and failure taxonomy](ocr/OCR-006-T01-failure-corpus.md)
- [OCR-006-T02: Traditional (non-AI) OCR ceiling](ocr/OCR-006-T02-traditional-ocr-ceiling.md)
- [OCR-006-T03: Vision-provider privacy, cost and failure-mode review](ocr/OCR-006-T03-provider-privacy-review.md)
- [OCR-006-T04: Vision-model structured-output benchmark](ocr/OCR-006-T04-vision-model-benchmark.md)
- [OCR-006-T05: Opt-in fallback trigger and confidence threshold (design spec)](ocr/OCR-006-T05-fallback-trigger-and-threshold.md)
