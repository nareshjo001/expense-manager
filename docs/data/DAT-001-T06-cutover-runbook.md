# Money migration and legacy field removal

Use this guide to evaluate a cutover. Dual-write keeps both representations available. A clean comparison alone does not authorize deleting financial fields.

## Verify compatibility

- [ADR-0003](../decisions/ADR-0003-money-representation.md) defines integer paise and rounding. The five pairs are expense and recurring amounts, income, budget and spent. For example, ₹12.34 corresponds to 1234 paise.
- The [write hooks](../../backend/utils/moneyMinorSync.js) maintain the shadow fields when `MONEY_MINOR_DUAL_WRITE_ENABLED=true`. Check every writer, including the [Atlas posting service](../../backend/Services/RecurringServices/atlasRecurring.js). A migration ledger entry covers the original backfill only. It cannot certify later writes.
- Check readers against the [money helpers](../../backend/utils/money.js), [chart service](../../backend/Services/ChartServices/chart.service.js) and [amount inventory](DAT-001-T02-amount-field-and-arithmetic-inventory.md). The inventory is a historical baseline. Readers can use paise while still accepting legacy data. Exercise paise-only fixtures for every read and write path before removal.

## Read-only checks

Run these commands from the repository root with the intended environment already configured. Keep credentials and record-level output private.

```sh
node backend/scripts/verifyMoneyMinorFields.js
node backend/migrations/legacyMoneyRemovalGate.js
```

| Check | Required evidence |
| --- | --- |
| Database and migration | Confirm the intended environment and its ledger entry for `20260903-backfill-money-minor-fields`. Investigate missing amounts independently of the ledger. |
| Reconciliation | Require nonzero checked amounts, complete coverage, zero missing and zero mismatches. Investigate differences using read-only counts first. |
| Observation | Record the actual start in `MONEY_MINOR_SOAK_STARTED_AT`. The gate blocks under 14 days and warns below 31. Observe at least 31 clean days and a naturally due monthly posting. Keep the [daily check](../../.github/workflows/dat001-observe.yml) running. |
| Recovery | Verify a recent [encrypted backup](../runbooks/OPS-002-backup-restore-operations.md), its coverage and a [restore drill](../runbooks/OPS-002-T06-restoration-drill.md) in an isolated target. |
| First recurring occurrence | Check the due amount in both units, exactly one posted expense, the next due date, budget synchronization and notification. A successful empty run proves delivery only. |

## Before any irreversible step

The [removal gate](../../backend/migrations/legacyMoneyRemovalGate.js) requires explicit `LEGACY_MONEY_REMOVAL_CONFIRMED=true` for an approved removal. A missing confirmation is an expected blocker while observing. Do not enable it just to obtain a passing check. Keep the legacy fields in place if any writer, reader, recovery check or reconciliation remains uncertain.

Treat removal as a separate reviewed operation. Use the [standalone script](../../backend/scripts/removeLegacyMoneyFields.js) in dry-run mode against an isolated copy first. Compare counts, user-facing totals, reports, charts, imports and exports, then review the result and recovery plan before any production decision. Never include destructive removal in routine application deployment.
