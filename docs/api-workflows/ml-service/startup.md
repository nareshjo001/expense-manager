[Machine learning service](README.md) / [API guides](../README.md)

# Startup and recovery

- [Load the active model](#load-the-active-model)
- [Reconcile interrupted runs](#reconcile-interrupted-runs)

## Load the active model

Reference ML-FLOW-02

What this process serves predictions from the moment it starts, before any request arrives.

Determines the very first `RuntimeSnapshot` for a freshly-started FastAPI process: the manifest-referenced candidate if valid and loadable, otherwise the legacy fixed artifacts.

### Trigger

FastAPI's `@app.on_event("startup")` handler `initialize_predictor_on_startup()`, registered second (after config validation, before index creation and run reconciliation) — see `app.py`'s own ordering comments.

### Initial state

`predictor_manager._snapshot` is `None` — no model loaded yet in this process.

### Main components

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Entry | `app.py` | `initialize_predictor_on_startup()` | Startup handler registration |
| Manager | `inference/predictor_manager.py` | `PredictorManager.initialize()` | The decision logic |
| Manifest | `training/model_bundle.py` | `read_manifest()` | Ground truth for which candidate to try |
| Legacy loader | `inference/predictor_manager.py` | `_load_legacy()` | Fallback path |
| Validation | `training/model_validation.py` | `gate_feature_compatibility`, `gate_encoder_model_compatibility`, `gate_smoke_predictions` | Reused runtime gates |

### Data/artifact movement

`training/models/active.json` (if present) → candidate bundle directory `training/models/model-<runId>/` (three joblib files + metadata) → in-memory `RuntimeSnapshot`. Or: `training/model.pkl`, `vectorizer.pkl`, `labelEncoder.pkl` (legacy, fixed location) → in-memory `RuntimeSnapshot`.

### State transitions

None persisted to MongoDB — this flow only ever reads files and assigns an in-memory attribute.

### Success path

Manifest present and valid → candidate loads and passes the 3 runtime gates → `self._snapshot` set to the candidate, `modelVersion` = the manifest's version. Or: no manifest, or candidate fails → legacy artifacts load and pass the same 3 gates → `self._snapshot` set, `modelVersion` = `"legacy-fixed"`.

### Rejection/failure path

`ActivationError` is raised (propagates out of `initialize()`, aborting FastAPI startup) **only if neither** the manifest candidate **nor** the legacy artifacts can be loaded and validated — the one situation this codebase treats as worth failing loudly for, since the process would otherwise start with nothing to serve predictions with.

### Concurrency controls

None needed — this runs once, before the FastAPI process accepts any traffic, on a single thread.

### Persistence effects

None. The manifest file is only ever read here, never written or repaired.

### Runtime/in-memory effects

Sets `predictor_manager._snapshot`, `_last_manifest_check_at`, and reload-diagnostics fields for the first time in this process's lifetime.

### Recovery behaviour

A corrupt/unreadable manifest, or a candidate that fails to load/validate, is logged as a warning and this flow falls back to the legacy artifacts — the manifest itself is never auto-rewritten, auto-repaired, or deleted by this path; a human is expected to investigate why it was corrupted.

### Backend/frontend impact

None directly — this determines what ML-FLOW-01 (predictions) will serve from the moment the process is ready, but no backend/frontend code observes this startup step itself.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Startup handler | `ml-service/app.py` | `initialize_predictor_on_startup()` | Registration |
| Manager | `ml-service/inference/predictor_manager.py` | `PredictorManager.initialize()`, `_load_candidate()`, `_load_legacy()` | Decision + loading |
| Manifest | `ml-service/training/model_bundle.py` | `read_manifest()` | Source of truth |

### Confirmed limitations

- **Per-process, not per-deployment.** Every worker/replica independently runs this exact sequence at its own startup, against the same shared manifest file on disk/volume — there is no coordination that guarantees they all pick the same result at the same instant (though in practice they will, since they read the same manifest).
- **Legacy fallback can mask a real problem.** A corrupted manifest silently degrades this process to the legacy fixed model rather than failing startup — a deliberate, documented policy choice (the legacy files are never modified by anything in this codebase, so this fallback "can never make things worse"), but it does mean a broken manifest is not loud unless one also checks the startup logs or `/ml-status`.

## Reconcile interrupted runs

Reference ML-FLOW-08

Three independent, best-effort sweeps run once at startup to recover from every confirmed crash window in the retraining lifecycle.

Resolves training runs and feedback reservations left in an inconsistent state by a process that died mid-pipeline, using the manifest and bundle files as ground truth rather than trusting a bare MongoDB status field.

### Trigger

FastAPI's `@app.on_event("startup")` handler `reconcile_training_runs_on_startup()`, registered last of the four startup handlers — after config validation, predictor initialization, and index creation.

### Initial state

Whatever `mltrainingruns`/`mltraininglocks`/`mlfeedbacks` documents survived from before this process started, potentially left mid-transition by a prior crash.

### Main components

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Orchestration | `app.py` | `reconcile_training_runs_on_startup()`, `_reconcile_activation_state()`, `_reconcile_activating_run()` | The three sweeps |
| Repository | `db/training_run_repository.py` | `reconcile_orphaned_runs()`, `find_runs_by_status()` | Run-side queries |
| Repository | `db/feedback_repository.py` | `reconcile_reserved_feedback()`, `finalize_trained_for_run()` | Feedback-side recovery |
| Manifest | `training/model_bundle.py` | `read_manifest()` | Ground truth for activation-state sweep |

### Data/artifact movement

Reads `mltrainingruns`, `mltraininglocks`, `mlfeedbacks`, and `active.json`; writes status corrections back to the first and third.

### State transitions

- **Sweep 1 (orphaned runs):** stale `queued` (age-based) → `failed`; lock-mismatched `running`/`evaluating` → `failed`.
- **Sweep 2 (feedback reservations):** `reserved` (orphaned) → `pending`.
- **Sweep 3 (activation state):** stuck `activating` → `activated` (if the manifest confirms it) or `failed_activation`; already-`activated` runs with leftover `reserved` feedback → finalized to `trained`; a manifest-referenced run still sitting at `evaluating`/`completed` → reconciled the same way as a stuck `activating` run.

### Success path

All three sweeps run in order, each independently wrapped in its own `try/except`; a structured summary (`queuedRunsFailed`, `runningRunsFailed`, `activatingRunsRecovered`, `activatingRunsFailed`, `feedbackReturnedToPending`, `feedbackFinalizedToTrained`, `errors`) is assembled and logged as one `run_reconciliation` event.

### Rejection/failure path

A failure in any one sweep is caught, logged as a warning, and appended to the summary's `errors` list — it never blocks the other sweeps or aborts startup. A single problem document within a sweep does not stop the rest of that sweep's documents from being processed.

### Concurrency controls

None needed — this runs once, before the process accepts traffic, on a single thread, after the predictor is already initialized (ML-FLOW-02).

### Persistence effects

Status corrections to `mltrainingruns` and `mlfeedbacks` documents; never touches bundle files or the manifest's contents (only reads the manifest).

### Runtime/in-memory effects

Sweep 3's `activating`-run recovery can call `predictor_manager.preload_candidate()` + `swap_in()` if the manifest confirms this exact run is the one that should be live — meaning this flow *can* change this process's live snapshot, not just MongoDB state.

### Recovery behaviour

This flow **is** the recovery mechanism for the other flows' own crash windows — see each of ML-FLOW-03 through ML-FLOW-07's "Recovery behaviour" sections, all of which point back here.

### Backend/frontend impact

None directly, except insofar as sweep 3 can swap this process's live model before the first prediction request ever arrives.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Orchestration | `ml-service/app.py` | `reconcile_training_runs_on_startup()`, `_reconcile_activation_state()`, `_reconcile_activating_run()` | Full flow |
| Repository | `ml-service/db/training_run_repository.py` | `reconcile_orphaned_runs()`, `find_runs_by_status()` | Run queries |
| Repository | `ml-service/db/feedback_repository.py` | `reconcile_reserved_feedback()` | Feedback recovery |

### Confirmed limitations

- **Startup-only, never periodic.** Nothing re-runs any of these three sweeps later in a running process's life — a crash that happens well after startup (not immediately followed by a restart) leaves its mess unresolved until the *next* restart.
- **Stale-but-not-yet-formally-failed runs are deliberately left untouched** by the feedback sweep, to avoid two runs believing they own the same feedback reservation — resolved only after the *next* retrain trigger's `claim_or_reclaim()` formally fails the stale run, and then only on the *following* reconciliation pass.
- **Trusts the manifest and bundle files over a bare status field**, by explicit design (Phase E spec) — every activation-state decision here re-verifies bundle completeness rather than assuming a MongoDB status is accurate.
