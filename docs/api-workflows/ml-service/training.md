[Machine learning service](README.md) / [API guides](../README.md)

# Training requests and run history

- [Start a training run](#start-a-training-run)
- [List training runs](#list-training-runs)
- [Inspect one run](#inspect-one-run)
- [Trace a retraining job](#trace-a-retraining-job)

## Start a training run

Reference ML-API-10

Accepts a retraining request — never waits for training, validation, or activation to complete.

Starts (or reports an already-active) background retraining run, guarded by a MongoDB-backed distributed lock.

### Endpoint and method

`POST /retrain-model` — `app.py:1089`, `@app.post("/retrain-model")`.

### Request schema and validation

```python
class RetrainTriggerRequest(BaseModel):
    source: Optional[str] = None
```

Body is entirely optional (`payload: Optional[RetrainTriggerRequest] = None`). `source`, if given, is resolved against `ALLOWED_TRIGGER_SOURCES = {"cron", "manual", "api"}`; anything else (including the confirmed caller, which sends no body at all) falls back to `"api"`.

### Route/dependency order

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route | `ml-service/app.py` | `retrain_model()` | Fast-path check, then run creation + lock claim |
| Repository | `ml-service/db/training_run_repository.py` | `peek_active_run()`, `create_run()`, `claim_or_reclaim()` | Lock/run bookkeeping |
| Background | `ml-service/app.py` | `background_retrain()` | Started as a daemon `Thread` (see ML-FLOW-07) |

### Handler/service behaviour

1. `peek_active_run()` — cheap, non-mutating read; a live non-stale run short-circuits with no new record created.
2. `create_run()` — inserts a `queued` document, only if no live run was found.
3. `claim_or_reclaim()` — atomic MongoDB `find_one_and_update`; may reclaim from a provably stale prior holder (owner-checked, per Phase B.1).
4. `Thread(target=background_retrain, args=(run_id,), daemon=True).start()`.

Full detail of what happens after the thread starts is in **ML-FLOW-07**.

### Model/data dependencies

`mltrainingruns` and `mltraininglocks` MongoDB collections. No model/artifact access at this stage — that begins inside the background thread.

### Response schema

Accepted (new run): `{"success": true, "runId": str, "status": "queued", "existingRun": false, "message": "Retraining accepted"}`, **202**.
Already active: `{"success": true, "runId": str, "status": str, "existingRun": true, "message": "Retraining is already in progress"}`, **200**.

### Confirmed caller

**Yes** — `backend/cron/feedbackCollector.js`, a `node-cron` job scheduled `"30 20 * * *"` (daily at 20:30 server time). Only fires when `MlFeedbackModel.countDocuments({status: "pending"}) >= 100`. No request body sent, no explicit timeout configured on this specific axios call.

### Success path

No live run found → run created → lock claimed → background thread started → 202, `status: "queued"`.

### Failure paths and status codes

| Cause | Status |
|---|---|
| MongoDB unreachable during `peek_active_run`, `create_run`, or `claim_or_reclaim` | 503, generic message (never leaks MongoDB credentials or a raw stack trace) |
| Lock genuinely held by a live run | 200, `existingRun: true` — **not an error** |
| Lost a genuine claim race to a concurrent caller | 200, `existingRun: true` — the losing run's bookkeeping document is deleted (`abandon_unclaimed_run`), never left as a misleading "failed" record |
| Thread construction/start itself fails | 503, and the run is marked failed + lock released before returning |

### Concurrency behaviour

The MongoDB-backed lock (`mltraininglocks`, singleton document, atomic `find_one_and_update`) is what makes this safe across multiple worker processes/replicas — not just within one process. A stale lock (heartbeat older than `ML_RETRAIN_STALE_TIMEOUT_SECONDS`, default 1800s) can be reclaimed, but only from the exact previously-observed owner, atomically.

### Security/privacy behaviour

This route requires `X-ML-Operations-Token` before it evaluates an active run, creates a run record, or claims a retraining lock. The backend cron sends that header through `mlOperationsHeaders()`; the endpoint fails closed with `503` if the service token is not configured and returns `401` for a missing or invalid token.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route | `ml-service/app.py` | `retrain_model()`, `background_retrain()` | Routing + orchestration entry |
| Repository | `ml-service/db/training_run_repository.py` | `peek_active_run()`, `create_run()`, `claim_or_reclaim()` | Lock/run bookkeeping |
| Backend caller | `backend/cron/feedbackCollector.js` | node-cron job | Daily threshold-based trigger |

### Current implementation observations

- **202/200 means accepted or already-active — never "completed" or "promoted."** The full pipeline (ML-FLOW-07) that follows can take minutes and can still fail at any of several later stages; this endpoint's response says nothing about that outcome.
- Retraining is not scheduled inside the ML service itself — it is entirely cron-in-the-Node-backend plus this manual/API path, never an ML-service-internal scheduler.

## List training runs

Reference ML-API-06

Bounded, sorted, cursor-paginated listing of training-run records. See [model status](health.md#check-the-model-service) for access requirements.

Lets an operator page through training-run history without a full collection scan.

### Endpoint and method

`GET /training-runs?limit&status&before` — `app.py:498`, `@app.get("/training-runs")`.

### Request schema and validation

Query params: `limit` (int, default 20, clamped to `[1, 100]`), `status` (optional, must be in `ALLOWED_STATUSES` or raises `ValueError` → 400), `before` (optional opaque cursor — a previous page's last `runId`; malformed → `ValueError` → 400). Header: `X-ML-Operations-Token`.

### Route/dependency order

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route | `ml-service/app.py` | `training_run_list()` | Token guard, then delegates |
| Guard | `ml-service/app.py` | `_require_operations_token()` | Same as ML-API-05 |
| Service | `ml-service/status_api.py` | `list_runs_response()` | Builds `{items, count, nextCursor}` |
| Repository | `ml-service/db/training_run_repository.py` | `list_runs()` | The bounded, sorted MongoDB query |

### Handler/service behaviour

```python
try:
    return status_api.list_runs_response(limit=limit, status=status, before=before)
except ValueError as exc:
    raise HTTPException(status_code=400, detail=sanitize_reason(str(exc), max_length=200))
```

`list_runs()` queries at most `limit + 1` documents (the extra one only to detect "is there a next page"), sorted by `_id` descending (ObjectIds embed a timestamp, so this doubles as newest-first without a second sort field).

### Model/data dependencies

`mltrainingruns` MongoDB collection, read-only.

### Response schema

```json
{"items": [{"runId": str, "status": str, "trigger": {...}, "createdAt": str, "completedAt": str|null, "modelVersion": str|null, "failureReason": str|null}, ...], "count": int, "nextCursor": str|null}
```

### Confirmed caller

**None.** No dashboard or CLI in this repository consumes this endpoint.

### Success path

Valid token + valid/absent filters → bounded query → 200, `items`/`count`/`nextCursor`.

### Failure paths and status codes

| Cause | Status |
|---|---|
| `ML_OPERATIONS_TOKEN` unset | 503 |
| Token wrong/missing | 401 |
| Unrecognized `status` filter | 400 |
| Malformed `before` cursor | 400 |

### Concurrency behaviour

Read-only; safe under any concurrency. No lock involved.

### Security/privacy behaviour

Same fail-closed token guard as ML-API-05. Response fields are `RUN_SUMMARY_FIELDS`, a narrower allow-list than the detail view (ML-API-07) — never a raw document dump.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route + guard | `ml-service/app.py` | `training_run_list()`, `_require_operations_token()` | Routing + access control |
| Service | `ml-service/status_api.py` | `list_runs_response()`, `serialize_run_summary()` | Response assembly |
| Repository | `ml-service/db/training_run_repository.py` | `list_runs()` | Bounded MongoDB query |

### Current implementation observations

- The `limit` clamp to `[1, 100]` means a caller can never force an unbounded scan of `mltrainingruns`, regardless of what value is requested.

## Inspect one run

Reference ML-API-07

Sanitized single-run detail view — one 404 for two distinct causes, by design.

Lets an operator inspect one training run's full lifecycle detail: status, gates, metrics, activation metadata.

### Endpoint and method

`GET /training-runs/{run_id}` — `app.py:482`, `@app.get("/training-runs/{run_id}")`.

### Request schema and validation

Path param `run_id` (string, any format accepted at the route level — validity is checked downstream). Header: `X-ML-Operations-Token`.

### Route/dependency order

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route | `ml-service/app.py` | `training_run_detail()` | Token guard, then lookup |
| Guard | `ml-service/app.py` | `_require_operations_token()` | Same as ML-API-05/06 |
| Service | `ml-service/status_api.py` | `get_run_detail()` | Lookup + serialize |
| Repository | `ml-service/db/training_run_repository.py` | `get_run()` | `ObjectId(run_id)`, catches `InvalidId` |

### Handler/service behaviour

```python
detail = status_api.get_run_detail(run_id)
if detail is None:
    raise HTTPException(status_code=404, detail="No such training run.")
return detail
```

`get_run()` treats a malformed `run_id` (not a valid MongoDB ObjectId) exactly the same as "no matching document" — both return `None`, both become the same 404 here.

### Model/data dependencies

`mltrainingruns` MongoDB collection, read-only, one document.

### Response schema

`RUN_DETAIL_FIELDS`: `runId, status, trigger, createdAt, startedAt, completedAt, heartbeatAt, failureReason, bookkeepingWarning, modelVersion, manifestGeneration, datasetHash, rowCounts, metrics, validation, activation`.

### Confirmed caller

**None.**

### Success path

Valid token + existing run → 200, full sanitized detail.

### Failure paths and status codes

| Cause | Status |
|---|---|
| Token unset/wrong | 503 / 401 |
| Malformed `run_id` OR no matching run | 404 (indistinguishable) |

### Concurrency behaviour

Read-only, single-document lookup; safe under any concurrency.

### Security/privacy behaviour

Same fail-closed token guard. The 404 deliberately never reveals whether the id was malformed or simply absent — avoids leaking MongoDB's own ObjectId validation shape to an external caller.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route + guard | `ml-service/app.py` | `training_run_detail()`, `_require_operations_token()` | Routing + access control |
| Service | `ml-service/status_api.py` | `get_run_detail()`, `serialize_run_detail()` | Lookup + response shaping |
| Repository | `ml-service/db/training_run_repository.py` | `get_run()` | Document fetch |

### Current implementation observations

- Widest field set of the three operational endpoints — includes `activation` and `validation` gate detail not present in the list view (ML-API-06).

## Trace a retraining job

Reference ML-FLOW-07

The full `background_retrain()` sequence, end to end — connects ML-FLOW-03 through ML-FLOW-06 without replacing their own independent documentation, per the audit's binding rule.

Owns every status write for one retraining attempt, from `queued` through whichever of six terminal states it reaches, and guarantees the MongoDB lock is released exactly once, only after the entire sequence is terminal.

### Trigger

Started as a `daemon=True` `Thread` by **ML-API-10**, immediately after this run wins the MongoDB lock.

### Initial state

A `queued` run record; the lock held by this `run_id`.

### Main components

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Orchestration | `app.py` | `background_retrain()` | Owns every status transition |
| Pipeline | `training/retrain_pipeline.py` | `run_retraining()` | ML-FLOW-03 → 04 → 05 in sequence |
| Activation | `app.py` | `_attempt_activation()` | ML-FLOW-06 |
| Cleanup | `training/model_cleanup.py` | `run_cleanup()` | Best-effort artifact retention |

### Data/artifact movement

See ML-FLOW-03 through ML-FLOW-06 individually — this flow only sequences them and persists status around each boundary.

### State transitions

**State-transition table** (statuses confirmed in `db/training_run_repository.py`):

| State | Entered by | Required prior state | Work performed | Success transition | Failure transition |
|---|---|---|---|---|---|
| `queued` | `create_run()` | — | Run record created | `running` | `failed` (orphan sweep, ML-FLOW-08) |
| `running` | `mark_running()` | `queued` | Reservation, snapshot, training stages | `evaluating` | `failed` (training-stage exception) |
| `evaluating` | `mark_evaluating()` | `running` | Validation gates run | `activating` | `failed_validation` |
| `activating` | `mark_activating()` | `evaluating` | Preload, publish, swap, smoke test | `activated` | `failed_activation` |
| `activated` | `mark_activated()` | `activating` | Feedback finalized, cleanup runs | *(terminal)* | — |
| `failed` | `mark_failed()` | `queued`/`running` | Reserved feedback rolled back | — | *(terminal)* |
| `failed_validation` | `mark_failed_validation()` | `evaluating` | Reserved feedback rolled back | — | *(terminal)* |
| `failed_activation` | `mark_failed_activation()` | `activating` | Reserved feedback rolled back | — | *(terminal)* |
| `completed` *(legacy)* | `mark_completed()` | `evaluating` | Pre-Phase-E terminal success; superseded by `activated` | — | — |

### Success path

`running` → `evaluating` → `activating` → `activated` → feedback finalized → cleanup runs → lock released.

### Rejection/failure path

Any of the three named failure stages (`failed`, `failed_validation`, `failed_activation`) triggers `_rollback_reserved_feedback()`, returning this run's reservations to `pending` so a future run can retry them — the lock is still released in the outer `finally` regardless.

### Concurrency controls

The MongoDB lock, held for the *entire* sequence — released only in the outer `finally`, deliberately after activation-or-rollback has reached a terminal outcome, not right after validation, specifically to prevent a second retrain from starting before this run's activation/rollback has finished.

### Persistence effects

Every stage transition is a MongoDB write to the run's own document; see ML-FLOW-03 through 06 for what each stage writes elsewhere (dataset snapshot, bundle, manifest).

### Runtime/in-memory effects

See ML-FLOW-06 — the only in-memory effect is the possible swap of `predictor_manager._snapshot` on a successful activation.

### Recovery behaviour

A hard kill of this process loses the `Thread` with no in-process trace — the MongoDB lock and run record are the only surviving evidence, recovered at the next startup by **ML-FLOW-08**.

### Backend/frontend impact

None until activation (ML-FLOW-06) actually swaps this process's snapshot — predictions (ML-FLOW-01) are unaffected by an in-progress or failed retrain.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Orchestration | `ml-service/app.py` | `background_retrain()`, `_fetch_baseline()`, `_rollback_reserved_feedback()` | Full lifecycle ownership |
| Pipeline | `ml-service/training/retrain_pipeline.py` | `run_retraining()` | Stage sequencing |
| Cleanup | `ml-service/training/model_cleanup.py` | `run_cleanup()` | Post-activation artifact retention |

### Confirmed limitations

- **Six distinct terminal states**, never collapsed into one generic "done" — `activated`, `failed`, `failed_validation`, `failed_activation`, plus the legacy `completed` (pre-Phase-E only). A dashboard or caller relying on a single "success" boolean would lose the distinction between "training itself broke" and "training worked but the candidate was rejected."
- **A 202/200 response from ML-API-10 means acceptance only** — this entire multi-stage lifecycle happens after that response is already sent.
- **Documented as the explicitly-permitted umbrella lifecycle** — this document intentionally does not replace ML-FLOW-03 through ML-FLOW-06's own independent detail; consult those for stage-level implementation.
