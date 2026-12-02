# MITAOE Smart Venue Booking System (VenueBook)

A full-stack campus venue booking and management platform with role-based authentication, student PRN verification, teacher email authorization, administrator approvals, concurrency-safe booking conflict prevention, and immutable audit logs.

---

## Confirmed Architecture

- **Frontend**: React + Vite (Fast SPA, responsive design system, dynamic status monitor)
- **Backend**: Node.js + Express (`server/app.js`, `server/index.js`)
- **Authentication**: Supabase Auth (with institutional PRN mapping and server-side token verification via `@supabase/supabase-js`)
- **Database**: Supabase PostgreSQL (primary cloud database with GiST exclusion constraints, RLS policies, and atomic RPC functions)
- **Roles**: Student, Teacher, Admin

---

## Key Features

- **Three Distinct User Roles**:
  - **Student**: Sign in using institutional PRN (Permanent Registration Number) mapped to Supabase Auth.
  - **Teacher**: Sign in using assigned, verified college email address (`@mitaoe.ac.in`).
  - **Admin**: Dedicated administrator control gateway with privilege separation.
- **Concurrency-Safe Conflict Prevention**:
  - PostgreSQL GiST exclusion constraint (`no_overlapping_approved_venue_bookings`) preventing overlapping approved bookings at the database engine level.
  - Concurrency-safe atomic transaction RPCs (`approve_booking_atomic`, `reject_booking_atomic`).
  - Overlap validation on initial submission.
- **Admin Control Center**:
  - Approve pending requests (atomically revalidates slot availability with row locks).
  - Reject pending requests with mandatory recorded reason.
  - Campus Venue Management (create, edit, update capacity, activate/deactivate).
  - User Directory & Provisioning (register student PRNs and teacher emails directly into Supabase Auth & PostgreSQL).
  - Security & Decision Audit Logs.
- **Resilient Fallback Engine**:
  - When Supabase credentials or network connectivity are active, all authentication and data operations run directly against Supabase Auth and Supabase PostgreSQL.
  - If a live Supabase project is not yet provisioned, the backend seamlessly routes to verified local SQLite storage (`data/venuebook.db`), preventing downtime during development and evaluation.

---

## Supabase PostgreSQL & Auth Setup

### Step 1: Execute Database Schema

1. Open your [Supabase Dashboard](https://supabase.com/dashboard).
2. Navigate to the **SQL Editor**.
3. Paste the contents of `supabase/schema.sql` and click **Run**.
   - This sets up `btree_gist`, enum `user_role`, `profiles`, `venues`, `bookings`, `audit_logs`, `notifications`, the `no_overlapping_approved_venue_bookings` exclusion constraint, auth trigger `handle_new_auth_user`, Row-Level Security policies, and atomic RPCs (`approve_booking_atomic`, `reject_booking_atomic`, `cancel_booking_user`).

### Step 2: Configure Environment Variables

Create or update `.env` in the root folder (based on `.env.example`):

```env
# Backend Server Configuration
PORT=5173
NODE_ENV=development

# Supabase Server-side (Used by Express Backend)
SUPABASE_URL=https://your-project-id.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key

# Supabase Client-side (Exposed to Vite Frontend - Public Anon Key Only)
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-anon-key
```

> **Security Note:** Never expose `SUPABASE_SERVICE_ROLE_KEY` to frontend code or commit live keys to public repositories.

### Step 3: Seed Institutional Users in Supabase Auth

Run the provisioning script to create the initial Student, Teacher, and Admin accounts in Supabase Auth & PostgreSQL:

```bash
node supabase/seed-users.js
```

### Step 4: Migrate Existing SQLite Data to Supabase

Run the migration script to copy existing venues, bookings, and user profiles from `data/venuebook.db` to Supabase PostgreSQL:

```bash
node supabase/migrate-from-sqlite.js
```

> The SQLite database file (`data/venuebook.db`) is safely preserved.

---

## Development & Testing

### Run Development Server (Frontend + Express API)

```bash
npm run dev
```

Opens `http://localhost:5173` with Vite HMR and the embedded Express backend middleware.

### Run Production Server (Built Bundle + Express API)

```bash
npm run build
npm run start
```

### Deploy on Render

For the Render Web Service, configure:

- **Build Command:** `npm ci && npm run render:build`
- **Start Command:** `npm start`

The Render build trains the venue recommendation model from the tracked synthetic dataset before building the frontend. The workbook-derived booking history and student roster are not committed. Without privately provisioned history on Render, approval estimates use rules only and are marked low-confidence; workbook-based admin ML insights show that the history is unavailable.

### Run Automated Test Suite

```bash
npm test
```

Runs 23 automated tests verifying:
- Authentication, Supabase token decoding, & PRN validation
- Role authorization boundaries (Student vs. Teacher vs. Admin)
- Private booking data isolation
- Venue capacity enforcement
- Inactive venue booking restrictions
- Concurrency-safe atomic approval & overlap conflict prevention
- Rejection with mandatory recorded reason
- Requester cancellation permissions

---

## Standard Demo Accounts

The initial accounts provisioned in Supabase Auth and local storage:

| Role | Login Identifier | Password | Description |
| :--- | :--- | :--- | :--- |
| **Student** | `PRN2024001` | `Student@MITAOE2026` | Aarav Patil (Computer Engineering) |
| **Student** | `PRN2024002` | `Student@MITAOE2026` | Meera Joshi (Information Technology) |
| **Student** | `PRN2024003` | `Student@MITAOE2026` | Rohan Umbarepatil (Mechanical Engineering) |
| **Teacher** | `prof.sharma@mitaoe.ac.in` | `Teacher@MITAOE2026` | Prof. Rajesh Sharma (Computer Engineering) |
| **Teacher** | `prof.patil@mitaoe.ac.in` | `Teacher@MITAOE2026` | Dr. Sunita Patil (Electronics Engineering) |
| **Admin** | `admin@mitaoe.ac.in` | `Admin@MITAOE2026` | MITAOE Campus Administrator |

---

## REST API Specification

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/system/status` | Public | Real-time connectivity & database provider health |
| `POST` | `/api/auth/student-login` | Public | PRN-based student login (mapped to Supabase Auth) |
| `POST` | `/api/auth/teacher-login` | Public | Institutional email login for teachers |
| `POST` | `/api/auth/admin-login` | Public | Administrator login |
| `GET` | `/api/auth/me` | Authenticated | Current user profile, verified role & provider |
| `POST` | `/api/auth/recover-password` | Public | Password recovery flow |
| `GET` | `/api/venues` | Public | Venue catalog (`?includeInactive=true` for admin) |
| `POST` | `/api/venues` | Admin Only | Create campus venue |
| `PUT` | `/api/venues/:id` | Admin Only | Update venue details or toggle active status |
| `GET` | `/api/bookings` | Authenticated | Bookings list (filtered by user role) |
| `POST` | `/api/bookings` | Authenticated | Create booking request (starts as `pending`) |
| `PUT` | `/api/bookings/:id/status` | Admin Only | Approve (with atomic lock) or Reject (with reason) |
| `PUT` | `/api/bookings/:id/cancel` | Requester | Cancel own booking |
| `POST` | `/api/ml/recommend-venues` | Student, Teacher, Admin | Rank venues by learned suitability, capacity, and facility coverage |
| `POST` | `/api/ml/approval-probability` | Student, Teacher, Admin | Return a rules-first approval estimate with low-data warning |
| `GET` | `/api/admin/stats` | Admin Only | Overview metrics & booking statistics |
| `GET` | `/api/admin/ml-insights` | Admin Only | Workbook room demand and date-sorted approval trends |
| `GET` | `/api/admin/users` | Admin Only | User directory |
| `POST` | `/api/admin/users` | Admin Only | Provision new student/teacher/admin |
| `GET` | `/api/admin/audit-logs` | Admin Only | Immutable security & decision logs |
| `GET` | `/api/notifications` | Authenticated | User notification feed |
| `POST` | `/api/notifications/mark-read` | Authenticated | Acknowledge notifications |

---

## Project Structure

```
├── data/
│   ├── venuebook.db               # SQLite booking database
│   ├── booking_history.csv        # Clean history from the supplied workbook
│   ├── approved_bookings.csv      # Clean approved-bookings worksheet
│   ├── rooms.csv                  # Clean rooms-and-facilities worksheet
│   ├── students.csv               # Clean roll-call worksheet (includes source placeholders)
│   └── models/                    # Trained JSON model packages
├── scripts/
│   ├── prepare-data.js            # Extract and normalize all four workbook sheets
│   ├── train-ml-models.js         # Train both in-process ML models
│   └── seed-institutional-data.js # Seed official students and rooms
├── server/
│   ├── app.js                     # Express application & REST API routes
│   ├── ml.js                      # Training, prediction, and historical insights
│   ├── auth.js                    # Local password verification & token utilities
│   ├── db.js                      # Local SQLite data access queries
│   ├── index.js                   # Node.js + Express production entry point
│   └── supabase.js                # Supabase Auth & PostgreSQL data access layer
├── src/
│   ├── api.js                     # Unified frontend API client
│   ├── App.jsx                    # React UI with connection status & role views
│   ├── main.jsx                   # React entry point
│   └── styles.css                 # MITAOE VenueBook design system & styles
├── supabase/
│   ├── migrate-from-sqlite.js     # Data migration script (SQLite -> Supabase)
│   ├── schema.sql                 # Production PostgreSQL schema, RLS & RPCs
│   └── seed-users.js              # Supabase Auth user seeding script
├── test/
│   ├── api_endpoints.test.js      # Express API integration tests
│   ├── auth_and_roles.test.js     # Role security & PRN login tests
│   └── booking_workflow.test.js   # Booking workflow & conflict tests
├── .env.example                   # Environment variable template
├── package.json                   # Project scripts and dependencies
└── vite.config.js                 # Vite configuration with Express middleware
```

# MITAOE-VenueBook

## Workbook Data & ML Features

The supplied source files are `MITAOE_Room_Booking_Report_2026-12-01.xlsx`,
`venue_dataset.csv`, and `MITAOE_Venue_Recommendation_ML_.ipynb`. Prepare the clean CSVs and
retrain both model packages from the project root:

```bash
npm run data:setup
```

This creates date-sorted CSVs under `data/` and JSON model packages under `data/models/`.
The venue classifier trains on all 1,800 synthetic dataset rows and follows the notebook's
preprocessing approach (standardized numeric features, one-hot event/venue categories, and
binarized facility features). Regularized logistic regression keeps model training and serving
inside the existing Express application without a separate Python service or runtime.

The approval estimator uses a rules-first score based on capacity ratio, facility coverage,
request lead time, and smoothed room approval history. A lightweight logistic model trains only on
`APPROVED` and `REJECTED` workbook rows; `PENDING` rows are excluded. The supplied workbook has
only three resolved decisions (two approved and one rejected), so rules remain primary, the learned
estimate has very low influence, and responses are explicitly marked low confidence. This is a
planning signal, never an approval decision.

The existing booking modal sends debounced requests to both ML endpoints, displays the top three
room matches and their capacity/facility reasons, and shows the approval estimate with its
confidence caveat. Required facilities are saved with each booking in SQLite and Supabase. Existing
admin filtering, approval/rejection, and Excel export remain in place; the added ML Insights tab
summarizes the source workbook history and preserves chronological ordering.

To load the official 74-student roster and six source rooms into local SQLite, prepare the data,
set a strong default password for newly inserted student accounts, and run the idempotent seed:

```powershell
npm run data:setup
$env:STUDENT_DEFAULT_PASSWORD = "replace-with-a-strong-password"
npm run data:seed
Remove-Item Env:\STUDENT_DEFAULT_PASSWORD
```

Existing student passwords are preserved. Three non-12-digit placeholder PRNs in the workbook are
retained in `students.csv` for auditability but are not provisioned as login accounts. Newly
provisioned students share the configured initial password and should change it after signing in.
Existing local-only accounts and unrelated venue records are not deleted by the seed.
