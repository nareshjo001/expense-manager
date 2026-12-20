[Machine learning service](README.md) / [API guides](../README.md)

# Approve or reject a candidate

- [Approve a model](#approve-a-model)
- [Reject a candidate](#reject-a-candidate)
- [Activate artifacts](#activate-artifacts)

## Approve a model

Reference ML-API-12

`POST /training-runs/{run_id}/approve`

Traced directly to [`ml-service/app.py`](../../../ml-service/app.py) (lines 883–965), [`ml-service/training/model_bundle.py`](../../../ml-service/training/model_bundle.py), [`ml-service/db/training_run_repository.py`](../../../ml-service/db/training_run_repository.py), and [`ml-service/db/feedback_repository.py`](../../../ml-service/db/feedback_repository.py).

Provides the manual promotion gate for trained candidate models when automated promotion is withheld (i.e. When `is_manual_approval_required()` pauses the retrain pipeline, leaving the training run in `status: "awaiting_approval"`).
- Authenticates the operator via the `X-ML-Operations-Token` header.
- Asserts that the run exists and is currently in `status: "awaiting_approval"`.
- Executes `_attempt_activation()`: atomically points `training/models/active.json` to the candidate's artifact directory and bumps `manifestGeneration`.
- Transitions the training run document to `status: "activated"`.
- Finalizes reserved feedback documents to `status: "trained"`.
- Triggers non-blocking background artifact cleanup via `model_cleanup.run_cleanup()`.
- On activation failure: marks run as `failed_activation`, safely rolls back reserved feedback documents to `pending`, and raises `422 Unprocessable Entity`.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/training-runs/{run_id}/approve` |
| **Server** | FastAPI (`ml-service/app.py`) |
| **Authentication** | `X-ML-Operations-Token` header (checked against `ML_OPERATIONS_TOKEN` env var) |
| **Path Parameter** | `run_id` (UUID / run identifier string) |
| **Body** | None |

### Execution Sequence

#### Stage 1: Security & Token Verification
1. Operator or admin tool issues `POST /training-runs/{run_id}/approve` with `X-ML-Operations-Token`.
2. `_require_operations_token` validates the header. If missing or invalid, raises `401 Unauthorized`.

#### Stage 2: State Assertion
3. Queries MongoDB: `run_doc = runs.get_run(run_id)`.
   - If not found: raises `404 Not Found`.
   - If `run_doc.get("status") != "awaiting_approval"`: raises `409 Conflict`.

#### Stage 3: Atomic Model Bundle Activation
4. Calls `_attempt_activation(run_id, model_version, artifact_path, dataset_hash)`:
   - Validates that artifact directory contains valid `model.joblib`, `vectorizer.joblib`, `label_encoder.joblib`, and `metadata.json`.
   - Writes candidate metadata to temporary file `active.json.tmp`.
   - Performs atomic replace: `os.replace("active.json.tmp", "active.json")`.
   - Increments `manifestGeneration` counter.

#### Stage 4: Feedback Finalization & Cleanup
5. On activation success:
   - Updates run document: `runs.mark_activated(run_id, activation, manifestGeneration, publishedAt)`.
   - Emits structured log: `log_event("activation_succeeded", runId, modelVersion, manifestGeneration)`.
   - Finalizes feedback: `feedback.finalize_trained_for_run(run_id)` advances reserved records to `status: "trained"`.
   - Prunes old model artifacts: `model_cleanup.run_cleanup(...)`.
   - Returns `200 OK` JSONResponse.
6. On activation failure:
   - Emits `log_event("activation_failed", failureType=reason)`.
   - Updates run: `runs.mark_failed_activation(run_id, reason)`.
   - Reverts feedback: `_rollback_reserved_feedback(run_id, reason)` moves reserved records back to `status: "pending"`.
   - Raises `422 Unprocessable Entity`.

### HTTP API Specification

#### 4.1 Request Example

```http
POST /training-runs/run_20260518_142000/approve HTTP/1.1
Host: ml.expense-manager.local
X-ML-Operations-Token: <valid_ml_operations_token>
```

#### 4.2 Responses

##### 200 OK — Activated
```json
{
  "success": true,
  "runId": "run_20260518_142000",
  "status": "activated",
  "modelVersion": "v2.4.1",
  "manifestGeneration": 14
}
```

##### 401 Unauthorized — Bad Operations Token
```json
{
  "detail": "Invalid or missing ML operations token."
}
```

##### 404 Not Found — Run Missing
```json
{
  "detail": "No such training run."
}
```

##### 409 Conflict — Not Awaiting Approval
```json
{
  "detail": "Training run run_20260518_142000 is not awaiting approval (status: activated)."
}
```

##### 422 Unprocessable Entity — Activation Failure
```json
{
  "detail": "Corrupt artifact metadata: bundle verification failed"
}
```

### Safety Invariants

> [!IMPORTANT]
> **Feedback Rollback Guarantee**: If bundle activation fails, feedback rows reserved for this training run are immediately released back to `status: "pending"`, ensuring no user corrections are lost or permanently stranded.

## Reject a candidate

Reference ML-API-13

`POST /training-runs/{run_id}/reject`

Traced directly to [`ml-service/app.py`](../../../ml-service/app.py) (lines 967–997) and [`ml-service/db/training_run_repository.py`](../../../ml-service/db/training_run_repository.py).

Records that an operator has explicitly declined to promote a candidate model sitting at `status: "awaiting_approval"`.
- Authenticates the caller via `X-ML-Operations-Token`.
- Validates that the targeted training run exists and is currently in `status: "awaiting_approval"`.
- Accepts an optional JSON payload containing a human-readable `reason` string (`ApprovalDecisionRequest`).
- Transitions the training run document to `status: "rejected"`, recording the rejection reason and timestamp.
- Emits structured telemetry event `candidate_rejected`.
- Preserves the candidate model artifacts on disk for offline analysis until normal retention cleanup sweeps it.

### Route & Method

| Attribute | Specification |
|---|---|
| **Method** | `POST` |
| **Path** | `/training-runs/{run_id}/reject` |
| **Server** | FastAPI (`ml-service/app.py`) |
| **Authentication** | `X-ML-Operations-Token` header (checked against `ML_OPERATIONS_TOKEN` env var) |
| **Path Parameter** | `run_id` (UUID / run identifier string) |
| **Body (Optional)** | `{ "reason": "F1 score below threshold on Travel category" }` |

### Execution Sequence

#### Stage 1: Security & Token Verification
1. Operator dispatches `POST /training-runs/{run_id}/reject` with `X-ML-Operations-Token` and optional `{ "reason": "..." }`.
2. `_require_operations_token` validates the operations token against the environment secret. Raises `401 Unauthorized` if invalid.

#### Stage 2: State Assertion
3. Queries MongoDB: `run_doc = runs.get_run(run_id)`.
   - If not found: raises `404 Not Found`.
   - If `run_doc.get("status") != "awaiting_approval"`: raises `409 Conflict`.

#### Stage 3: Rejection Audit & Persistence
4. Extracts optional reason: `reason = payload.reason if payload else None`.
5. Updates run document in MongoDB:
   ```python
   runs.mark_rejected(run_id, reason)
   ```
6. Emits structured log:
   ```python
   log_event("candidate_rejected", runId=run_id, modelVersion=run_doc.get("modelVersion"))
   ```

#### Stage 4: Confirmation Response
7. Returns `200 OK` JSONResponse:
   ```json
   {
     "success": true,
     "runId": "run_20260518_142000",
     "status": "rejected",
     "modelVersion": "v2.4.1"
   }
   ```

### HTTP API Specification

#### 4.1 Request Example

```http
POST /training-runs/run_20260518_142000/reject HTTP/1.1
Host: ml.expense-manager.local
X-ML-Operations-Token: <valid_ml_operations_token>
Content-Type: application/json

{
  "reason": "Macro F1 score fell below 0.85 on test validation slice."
}
```

#### 4.2 Responses

##### 200 OK — Rejected
```json
{
  "success": true,
  "runId": "run_20260518_142000",
  "status": "rejected",
  "modelVersion": "v2.4.1"
}
```

##### 401 Unauthorized — Bad Operations Token
```json
{
  "detail": "Invalid or missing ML operations token."
}
```

##### 404 Not Found — Run Missing
```json
{
  "detail": "No such training run."
}
```

##### 409 Conflict — Not Awaiting Approval
```json
{
  "detail": "Training run run_20260518_142000 is not awaiting approval (status: activated)."
}
```

### Operational Discipline

> [!NOTE]
> **Audit Trail Preservation**: Rejecting a candidate model does not discard telemetry or logs. The training run document permanently records the rejection timestamp, operator reason, and candidate evaluation metrics for regression analysis.

## Activate artifacts

Reference ML-FLOW-06

Publishing a validated candidate safely: preload-before-publish, atomic manifest writes, post-swap smoke test, and full rollback on any failure.

Makes a validated candidate the live model — for this process immediately, for other workers/replicas lazily — without ever leaving the manifest pointing at something unloadable.

### Trigger

`app.py`'s `_attempt_activation()`, called from `background_retrain()` only after ML-FLOW-05 (validation) reports success.

### Initial state

A validated, publishable candidate bundle on disk; the run's status is about to move to `activating`.

### Main components

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Orchestration | `app.py` | `_attempt_activation()`, `_rollback_manifest()` | The 6-step sequence + rollback |
| Runtime | `inference/predictor_manager.py` | `preload_candidate()`, `swap_in()`, `smoke_test()`, `current_snapshot()` | Load, swap, verify |
| Manifest | `training/model_bundle.py` | `build_manifest()`, `write_manifest()`, `remove_manifest()` | Atomic publish/rollback |
| Repository | `db/training_run_repository.py` | `mark_activating()`, `mark_activated()`, `mark_failed_activation()` | Status persistence |

### Data/artifact movement

Candidate bundle (already on disk from ML-FLOW-04) → validated in-memory `RuntimeSnapshot` (preload) → `training/models/active.json` (published) → this process's live `predictor_manager._snapshot` (swapped).

### State transitions

Run: `evaluating → activating → activated` (success) or `activating → failed_activation` (any step after `mark_activating` fails).

### Success path

1. Preload + validate candidate — manifest and runtime both untouched if this fails.
2. Publish `active.json` atomically (`os.replace`).
3. Swap this process's local snapshot to the candidate.
4. Run a post-swap smoke prediction.
5. Persist `mark_activated()`.
6. Finalize this run's reserved feedback to `trained`.

### Rejection/failure path

- Preload failure: manifest untouched, runtime untouched, run → `failed_activation` at stage `"preload"`.
- Publish failure: `write_manifest`'s temp-file+`os.replace` guarantees the OLD manifest is untouched — run → `failed_activation` at stage `"publish_manifest"`.
- Swap/smoke failure (after publish): the **previous in-memory snapshot is restored first**, then `_rollback_manifest()` restores the previous manifest (or removes a first-ever one) — run → `failed_activation` at stage `"swap_or_smoke"`, with the rollback outcome recorded in `activation.rollback`.

### Concurrency controls

Only one run can reach this flow at a time (the MongoDB lock, held through the entire sequence). Within this process, `swap_in()`'s attribute assignment is GIL-atomic under `self._write_lock`.

### Persistence effects

One new/updated `active.json` (on success or a since-rolled-back attempt, the file always ends up valid — either the new manifest or the restored previous one, never a torn write).

### Runtime/in-memory effects

This process's `predictor_manager._snapshot` becomes the new candidate on success; on failure, restored to exactly what it was before this flow started.

### Recovery behaviour

A crash between manifest publication and this flow's own rollback completing is the exact gap ML-FLOW-08's activation-state startup sweep exists to close — re-deriving the correct outcome from the manifest and bundle files at the next process start.

### Backend/frontend impact

None immediately for other requests already in flight; future predictions in this process pick up the new model on their next call (ML-FLOW-01). Other workers/replicas converge lazily via their own throttled manifest-generation check.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Orchestration | `ml-service/app.py` | `_attempt_activation()`, `_rollback_manifest()` | Full sequence |
| Runtime | `ml-service/inference/predictor_manager.py` | `preload_candidate()`, `swap_in()`, `smoke_test()` | Load/swap/verify |
| Manifest | `ml-service/training/model_bundle.py` | `write_manifest()`, `read_manifest()`, `remove_manifest()` | Atomic file operations |

### Confirmed limitations

- **The database can outlive the artifact.** Nothing in this flow (or elsewhere in the codebase) prevents an operator from manually deleting a bundle directory that `active.json` still references — the next reload attempt against it (ML-FLOW-01's lazy check, or a future restart's ML-FLOW-02) would then fail with a clear, logged `ActivationError`, but nothing proactively detects the deletion in the meantime.
- **Partial promotion cannot leave a torn manifest**, by construction (temp-file + `os.replace` is all-or-nothing), but **can** leave a run stuck between `activating` and a terminal status if the process is killed at exactly the wrong instant — recovered only at the next startup, by ML-FLOW-08.
- **Only this process is activated immediately.** "Activated" in the run record means the *publishing* process succeeded — it does not mean every other worker/replica has picked up the change yet.
