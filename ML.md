# Machine Learning in MITAOE VenueBook

This document explains where machine learning is used in the application, what data it uses, and how to prepare and run the models.

## Where ML is used

### Venue recommendations

While a student fills in a booking request, VenueBook can recommend up to three suitable venues based on:

- Event type
- Expected attendees and venue capacity
- Requested facilities and the facilities available at each venue

The recommendation API is `POST /api/ml/recommend-venues`. It ranks active venues and returns a suitability score with a short explanation of capacity and facility fit. The booking form lets the student choose a recommended venue.

The recommendation model is trained from `venue_dataset.csv` (1,800 synthetic examples). Its trained JSON package is written to `data/models/venue_recommendation_model.json`.

### Approval probability guidance

The booking form also displays an estimated approval probability and factors that influenced it. This estimate uses booking details such as venue, attendee-to-capacity ratio, requested facilities, lead time, and time slot. It is guidance only; an administrator still decides whether to approve or reject a request.

The API is `POST /api/ml/approval-probability`. Pending workbook entries are excluded from training; only resolved `APPROVED` and `REJECTED` bookings are used. If an already-approved booking conflicts with the requested venue and schedule, the estimate is reduced to reflect that conflict.

The model package is written to `data/models/approval_probability_model.json`. **The supplied workbook has only three resolved examples (two approved and one rejected), so this estimate has low confidence.** It should not be treated as a reliable decision or guarantee.

### Admin ML insights

The admin dashboard includes an ML Insights view with room-demand and approval-trend summaries from the extracted workbook history. Access is restricted to administrators through `GET /api/admin/ml-insights`.

## Data and generated files

Input files expected in the repository root:

- `MITAOE_Room_Booking_Report_2026-12-01.xlsx`
- `venue_dataset.csv`

The data-preparation script extracts and normalizes workbook sheets to:

- `data/booking_history.csv`
- `data/approved_bookings.csv`
- `data/rooms.csv`
- `data/students.csv`

The model-training script creates the two JSON model packages listed above. The generated `data/` directory is ignored by Git; regenerate its contents from the input files with the setup command below.

## Setup and run

Run these commands from the project root in PowerShell or another terminal.

1. Install Node dependencies if they are not already installed:

   ```powershell
   npm install
   ```

2. Prepare CSV data and train both ML models:

   ```powershell
   npm run data:setup
   ```

   This runs data extraction followed by model training. To run either step separately:

   ```powershell
   npm run data:prepare
   npm run ml:train
   ```

3. Configure the application environment as described in `README.md` (including the database and authentication settings).

4. Start the application:

   ```powershell
   npm run dev
   ```

   The frontend and Express API are started using the project's existing development setup. Check the terminal output for the local URL and API status.

5. To seed the local database with the workbook's official student and room records, use the project's documented seed command:

   ```powershell
   npm run data:seed
   ```

   For newly created student accounts, set `STUDENT_DEFAULT_PASSWORD` as documented in `README.md`. Existing student passwords are not overwritten.

## Deploy on Render

The generated model JSON files are ignored by Git, so Render must create them as part of the service build. In the Render Web Service settings, set:

- **Build Command:** `npm ci && npm run render:build`
- **Start Command:** `npm start`

Save the settings and trigger **Manual Deploy → Deploy latest commit**. The build trains the venue recommendation model from the tracked `venue_dataset.csv`, then builds the frontend. A malformed or undersized recommendation dataset fails the build instead of deploying without recommendations.

The Excel workbook and extracted booking-history CSVs are intentionally not committed because they include institutional/student data. If those CSVs are absent on Render, approval probability still works using the existing rules, but it reports **zero training records**, low confidence, and a rules-only method. Workbook-based admin ML insights return an explicit unavailable-history message and empty trends. Do not upload student data to the repository to remove these warnings; provide private deployment storage only if historical insights are required in production.

## API examples

The ML endpoints require a valid authenticated session/token. The frontend calls them as part of the booking flow.

### Recommend venues

```http
POST /api/ml/recommend-venues
Content-Type: application/json
```

Example request:

```json
{
  "event_type": "Academic",
  "expected_attendees": 40,
  "required_facilities": ["Projector", "Wi-Fi"]
}
```

The response contains up to three ranked venues, scores, and fit explanations. Exact response fields are defined by the API implementation in `server/app.js`.

### Estimate approval probability

```http
POST /api/ml/approval-probability
Content-Type: application/json
```

The request includes booking details such as venue, event date, attendees, time slot, and required facilities. The response provides a probability, a human-readable label, contributing factors, and a confidence/sample-size warning.

### Admin insights

```http
GET /api/admin/ml-insights
```

This endpoint is administrator-only.

## Implementation files

- `scripts/prepare-data.js` — reads the Excel workbook and exports normalized CSVs.
- `scripts/train-ml-models.js` — trains models and writes JSON artifacts.
- `server/ml.js` — model training/inference helpers, recommendation ranking, approval estimation, and insights aggregation.
- `server/app.js` — authenticated ML API routes and request validation.
- `src/App.jsx` — booking-form ML calls, recommendation display, and admin insights UI.
- `src/api.js` — frontend API client methods.
- `test/ml_features.test.js` — ML API and behavior tests.

## Retraining after data changes

After replacing or updating the source workbook or recommendation CSV, rerun:

```powershell
npm run data:setup
```

This refreshes the extracted CSVs and both model artifacts. Check the training output for example counts, especially the number of resolved approval records. A small or imbalanced approval dataset means the displayed estimate should be treated cautiously.

Run the ML endpoint tests after changes:

```powershell
node --test test/ml_features.test.js
```
