[Machine learning service](README.md) / [API guides](../README.md)

# Model lifecycle

## Follow a model from training to inference

A single connected story from process start to a user seeing a predicted category, and from
accumulated corrections to a new model going live. Every stage links to its own full workflow
document; this page exists to show how they connect, not to duplicate their detail.

### Process startup

`app.py` registers four `@app.on_event("startup")` handlers, run in this exact order:

1. **Config validation** (`config.py`) — fatal only for a syntactically-invalid `MONGO_CONN` or
   an unwritable `ML_MODEL_ROOT`; every other misconfiguration is a warning with a documented
   default.
2. **Predictor initialization** — [ML-FLOW-02](startup.md#load-the-active-model): loads the
   manifest-referenced model, or falls back to the legacy fixed artifacts.
3. **Index creation** — idempotent MongoDB index setup for `mltrainingruns`.
4. **Training-run reconciliation** — [ML-FLOW-08](startup.md#reconcile-interrupted-runs): three
   independent sweeps recovering from any crash window in the retraining lifecycle.

Only step 1's two named conditions abort startup; every other failure here is logged and the
process continues in a degraded-but-defined state (e.g. serving the legacy model).

### A prediction request

[ML-API-08](inference.md#predict-a-category) → [ML-FLOW-01](inference.md#trace-a-prediction):
snapshot acquired (with a lazy, throttled reload check) → text cleaned → TF-IDF transform →
RandomForest predicts → label decoded → confidence computed → response returned, always HTTP
200 even on an internal failure. See [ML-FLOW-09](inference.md#connect-the-entry-form) for how
this connects to the actual user-facing form.

### A retraining request

[ML-API-10](training.md#start-a-training-run) accepts (202) or reports an already-active run (200) —
**never** waits for the pipeline below. The accepted request starts
[ML-FLOW-07](training.md#trace-a-retraining-job), the umbrella background lifecycle:

1. [ML-FLOW-03](evaluation.md#build-the-dataset) — feedback reserved, dataset snapshot
   written and hashed.
2. [ML-FLOW-04](evaluation.md#train-and-evaluate) — a subprocess trains and evaluates a fresh
   TF-IDF + RandomForest pipeline, writes an immutable candidate bundle.
3. [ML-FLOW-05](evaluation.md#evaluate-promotion-criteria) — a second subprocess runs 9 ordered gates
   against the candidate.
4. [ML-FLOW-06](promotion.md#activate-artifacts) — only on validation success: preload,
   publish the manifest, swap this process's live snapshot, smoke-test, finalize feedback.
5. Best-effort artifact cleanup, then the MongoDB lock is released.

### Full state machine

| State | Entered by | Required prior state | Work performed | Success transition | Failure transition |
|---|---|---|---|---|---|
| `queued` | `create_run()` | — | Run record created | `running` | `failed` (startup orphan sweep only) |
| `running` | `mark_running()` | `queued` | ML-FLOW-03 + ML-FLOW-04 stages | `evaluating` | `failed` |
| `evaluating` | `mark_evaluating()` | `running` | ML-FLOW-05 (9 gates) | `activating` | `failed_validation` |
| `activating` | `mark_activating()` | `evaluating` | ML-FLOW-06 (preload/publish/swap/smoke) | `activated` | `failed_activation` |
| `activated` | `mark_activated()` | `activating` | Feedback finalized, cleanup runs | *(terminal)* | — |
| `failed` | `mark_failed()` | `queued`/`running` | Reserved feedback released to `pending` | — | *(terminal)* |
| `failed_validation` | `mark_failed_validation()` | `evaluating` | Reserved feedback released to `pending` | — | *(terminal)* |
| `failed_activation` | `mark_failed_activation()` | `activating` | Reserved feedback released to `pending` | — | *(terminal)* |
| `completed` *(legacy)* | `mark_completed()` | `evaluating` | Pre-Phase-E terminal success; no longer produced by new runs | — | — |

Six live terminal outcomes; `completed` is retained only for backward compatibility with
documents created before this activation workflow existed.

### Recovery windows and their owning flow

| Crash window | Recovered by |
|---|---|
| Between `create_run()` and ever reaching `running` | [ML-FLOW-08](startup.md#reconcile-interrupted-runs), sweep 1 (stale `queued`) |
| Mid-training or mid-validation subprocess | [ML-FLOW-08](startup.md#reconcile-interrupted-runs), sweep 1 (lock-mismatched `running`/`evaluating`) |
| A feedback document left `reserved` by a dead run | [ML-FLOW-08](startup.md#reconcile-interrupted-runs), sweep 2, or the next run's own `reserve_feedback_for_run()` |
| Between manifest publication and this process's own swap/smoke confirmation | [ML-FLOW-06](promotion.md#activate-artifacts)'s own in-request rollback, or [ML-FLOW-08](startup.md#reconcile-interrupted-runs) sweep 3 if the process dies first |
| An already-`activated` run whose feedback finalization itself failed | [ML-FLOW-08](startup.md#reconcile-interrupted-runs), sweep 3, case 2 |
