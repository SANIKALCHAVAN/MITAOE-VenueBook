# Render ML Model Bootstrap

## Intent

Make Smart booking guidance work on Render without adding the student roster or workbook-derived booking history to GitHub.

## Goals

- Ensure the venue recommendation model exists in a fresh Render deployment.
- Allow the app to start when workbook-derived booking history is not present.
- Keep approval guidance explicit about missing history and low confidence.
- Preserve full local model training and insights when the extracted workbook data is available.

## Non-goals

- Upload or commit the Excel workbook, student records, or booking-history CSV.
- Change the recommendation algorithm or approval rules.
- Provision a persistent disk or private data store on Render.

## Approaches

1. **Train during Render build (selected).** Add a deploy-safe training path that always trains the venue recommendation model from the tracked `venue_dataset.csv`. If the private booking history is unavailable, emit an explicitly untrained approval package so the existing rules-primary estimate can still run with zero training records and a low-confidence warning. Configure Render's build command to run this before the production build. Locally, when extracted history exists, continue training both models as today.
2. **Provide private history to Render.** Upload extracted workbook CSVs through a private storage mechanism and train both models on Render. This enables historical approval training and admin insights, but requires managing private data and additional deployment configuration.

The selected approach fixes venue recommendations without exposing student records. Approval probability remains rules-first and admin historical insights may remain unavailable without workbook-derived CSVs; endpoint behavior should report this limitation clearly rather than failing with a missing-model error.

## Constraints and implementation notes

- Render deployments start from tracked repository files; `data/` and generated model JSON files are ignored by Git.
- `venue_dataset.csv` is tracked and contains 1,800 synthetic training rows.
- `trainModels()` currently requires `data/booking_history.csv`, which is generated from the private Excel workbook and is absent on Render.
- Preserve the current Node/Express and React/Vite stack.
- Keep the documented local `npm run data:setup` flow working.

## Verification

- Test training with no `data/` directory: venue model is generated, and approval guidance runs in rules-only mode with zero history and a low-confidence warning.
- Test training with prepared workbook data: both models are trained and existing approval-sample behavior remains intact.
- Run the focused ML tests and full test suite, then verify the production build.
- Document the Render build command and the limitations when private workbook data is not configured.
