# Render ML Model Bootstrap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Render deployments generate the venue model from tracked data and keep approval guidance available in rules-only mode when private workbook history is absent.

**Architecture:** Add an explicit deployment training path that writes both expected model artifacts, training the venue model normally and writing a zero-sample rules-only approval package when workbook CSVs are unavailable. Make runtime history reads represent unavailable private history explicitly, then wire a Render build script and document the required dashboard build/start commands.

**Tech Stack:** Node.js ES modules, Express, Vite, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-02-render-ml-model-bootstrap-design.md`

## Global Constraints

- Preserve the current Node/Express and React/Vite stack.
- Keep the documented local `npm run data:setup` flow working.
- Do not upload or commit the Excel workbook, student records, or booking-history CSV.
- Train recommendations from tracked `venue_dataset.csv` (1,800 synthetic training rows).
- Approval guidance without private history must be rules-first, explicitly low-confidence, and report zero training records.

## Review Focus

- Fresh Render checkout with no ignored `data/` directory: deployment training must create both model artifacts.
- Missing `booking_history.csv`: approval estimate must work without misrepresenting any trained examples.
- Missing workbook history or `rooms.csv`: admin insights must return an explicit unavailable/empty state, not a server error.
- Existing local extracted history: regular model training and workbook-backed insights must remain unchanged.
- Malformed or too-small venue dataset: build must fail visibly rather than ship without recommendations.

---

### Task 1: Add explicit Render-safe training and history fallbacks

**Files:**
- Modify: `server/ml.js`
- Modify: `test/ml_features.test.js`

**Interfaces:**
- Consumes: existing `trainVenueRecommendationModel(datasetPath)`, `trainApprovalProbabilityModel(historyPath, roomsPath)`, and `recommendVenues(...)`.
- Produces: `trainModels({ allowMissingApprovalHistory = false, venueDatasetPath, historyPath, roomsPath, modelDir } = {})`; default behavior stays strict for local training. In Render-safe mode, missing workbook CSVs create an approval package with `sampleCount: 0`, zero class counts, `trained: false`, `model: null`, and a clear rules-only warning.
- Produces: `estimateApprovalProbability(input, venue, history?, { modelPath, historyPath } = {})` and `getHistoricalMLInsights({ historyPath, roomsPath } = {})`; both report absent history explicitly, while existing callers retain their defaults.

- [x] **Step 1: Write regression tests** for training with the tracked recommendation CSV and absent history into a temporary model directory; assert both JSON packages are written, the venue package has 1,800 examples, and approval has zero examples with a rules-only warning. Test estimation with that package and a missing history path; assert a probability, `training_records: 0`, low confidence, and rules-only method. Test insights with missing history and rooms paths; assert an empty stable shape and `history_available: false`.
- [x] **Step 2: Run** `node --test test/ml_features.test.js`; confirm the new missing-history cases fail before implementation.
- [x] **Step 3: Implement** the configurable training paths and explicit `allowMissingApprovalHistory` behavior in `server/ml.js`; preserve strict default training. Make approval-history loading optional only when the file is absent, and return empty insights with an availability flag when workbook CSVs are absent.
- [x] **Step 4: Run** `node --test test/ml_features.test.js`; confirm missing-history and existing workbook-backed tests pass.

### Task 2: Wire and document Render deployment build

**Files:**
- Create: `scripts/train-render-models.js`
- Modify: `package.json`
- Modify: `ML.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: `trainModels({ allowMissingApprovalHistory: true })` from Task 1.
- Produces: `npm run render:build`, which trains deployment-safe artifacts and then invokes `vite build`.
- Render service configuration: Build Command `npm ci && npm run render:build`; Start Command `npm start`.

- [x] **Step 1: Add** `scripts/train-render-models.js` calling the Render-safe trainer, reporting sample counts, and exiting non-zero on training errors.
- [x] **Step 2: Add** the `render:build` package script and document the exact Render dashboard commands, redeploy steps, and the low-confidence/rules-only behavior when private booking history is not supplied.
- [x] **Step 3: Run** `npm run render:build`; verify both model files are created and Vite completes.
- [x] **Step 4: Run** `npm test` and `git diff --check`; confirm all tests pass and no private workbook/history files are staged or tracked.
