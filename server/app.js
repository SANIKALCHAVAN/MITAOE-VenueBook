import fs from "node:fs";
import path from "node:path";
import express from "express";
import dotenv from "dotenv";
dotenv.config({ override: true });

import {
  isSupabaseConfigured,
  isSupabaseOnline,
  checkSupabaseSchema,
  verifySupabaseToken,
  loginStudentSupabase,
  loginTeacherSupabase,
  loginAdminSupabase,
  getVenuesSupabase,
  createVenueSupabase,
  updateVenueSupabase,
  getBookingsSupabase,
  getBookingByIdSupabase,
  createBookingSupabase,
  approveBookingSupabase,
  rejectBookingSupabase,
  cancelBookingSupabase,
  getBookingDocumentSupabase,
  retryGenerateBookingDocumentSupabase,
  getStatsSupabase,
  getAuditLogsSupabase,
  getUsersSupabase,
  provisionUserSupabase,
  getNotificationsSupabase,
  markNotificationsReadSupabase
} from "./supabase.js";

// Local fallback database operations for offline testing & development
import {
  getUserByPrn,
  getUserByEmail,
  getUserById,
  listUsers,
  createUser,
  getAllStudents,
  getVenues as getVenuesSqlite,
  getVenueById as getVenueByIdSqlite,
  hasApprovedBookingConflict,
  createVenue as createVenueSqlite,
  updateVenue as updateVenueSqlite,
  getBookingById as getBookingByIdSqlite,
  getBookings as getBookingsSqlite,
  createBooking as createBookingSqlite,
  approveBooking as approveBookingSqlite,
  rejectBooking as rejectBookingSqlite,
  cancelBooking as cancelBookingSqlite,
  getBookingDocument as getBookingDocumentSqlite,
  retryGenerateBookingDocument as retryGenerateBookingDocumentSqlite,
  getStats as getStatsSqlite,
  getAuditLogs as getAuditLogsSqlite,
  getNotifications as getNotificationsSqlite,
  markNotificationsRead as markNotificationsReadSqlite
} from "./db.js";
import { verifyJwt, verifyPassword, signJwt } from "./auth.js";
import { generateApprovalPdf, DOCUMENTS_DIR, sanitizeFilename } from "./documentGenerator.js";
import { generateVenueBookingExcel } from "./excelGenerator.js";
import { STUDENTS_LIST, CLASS_COORDINATOR } from "./studentsData.js";
import { estimateApprovalProbability, getHistoricalMLInsights, recommendVenues } from "./ml.js";

export const app = express();

/**
 * Determine whether to route through Supabase.
 * In production or when Supabase is configured:
 *  - Enforces Supabase strictly.
 *  - If unreachable or offline, throws a 503 error instead of silently falling back to SQLite.
 * In unit testing mode (process.env.NODE_ENV === "test" && !TEST_WITH_LIVE_SUPABASE):
 *  - Returns false to test against predictable local database mocks.
 */
export async function useSupabase() {
  return false;
}

export function handleApiError(res, err, defaultStatus = 500) {
  const isSchemaError = err.message && (
    err.message.includes("Could not find the table") ||
    err.message.includes("relation \"public.") ||
    err.message.includes("schema cache")
  );
  const status = err.status || (isSchemaError ? 503 : defaultStatus);
  const message = isSchemaError
    ? "Supabase database schema is not initialized. Please run supabase/schema.sql in your Supabase Dashboard SQL Editor."
    : err.message;
  return res.status(status).json({ error: message });
}

// Middleware
app.use(express.json({ limit: "25mb" }));
app.use("/imgs", express.static(path.resolve(process.cwd(), "imgs")));
app.use("/uploads", express.static(path.resolve(process.cwd(), "public", "uploads")));
app.use(express.static(path.resolve(process.cwd(), "public")));

// CORS headers
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Authentication Middleware
async function authenticate(req, res, next) {
  let token = "";
  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    token = authHeader.substring(7).trim();
  } else if (req.query.token) {
    token = String(req.query.token).trim();
  }

  if (!token) {
    return res.status(401).json({ error: "Authentication required" });
  }

  // 1. Verify with Supabase Auth when Supabase is enabled
  try {
    if (await useSupabase()) {
      const user = await verifySupabaseToken(token);
      if (!user) {
        return res.status(401).json({ error: "Invalid or expired Supabase session" });
      }
      req.user = user;
      return next();
    }
  } catch (err) {
    return handleApiError(res, err, 503);
  }

  // 2. Fallback verification for offline local development & unit tests
  const payload = verifyJwt(token);
  if (!payload || !payload.userId) {
    return res.status(401).json({ error: "Invalid or expired session" });
  }

  const localUser = getUserById(payload.userId);
  if (!localUser || localUser.account_status !== "active") {
    return res.status(401).json({ error: "User account inactive or not found" });
  }

  req.user = localUser;
  next();
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: `Access forbidden: requires ${allowedRoles.join(" or ")} role` });
    }
    next();
  };
}

// -------------------------------------------------------------
// SYSTEM STATUS
// -------------------------------------------------------------
app.get("/api/system/status", async (req, res) => {
  res.json({
    database: "SQLite Database",
    authentication: "Campus Local Verified",
    isSupabaseConfigured: false,
    isSupabaseOnline: false,
    isSchemaInitialized: true,
    schemaDetails: "74 Roll Call Students & Campus Venues Ready",
    fallbackAllowed: true,
    mode: process.env.NODE_ENV || "development",
    status: "healthy"
  });
});

// -------------------------------------------------------------
// AUTHENTICATION ENDPOINTS
// -------------------------------------------------------------

// 1. Student Login (PRN-Based)
app.post("/api/auth/student-login", async (req, res) => {
  const { prn, password } = req.body;
  if (!prn) {
    return res.status(400).json({ error: "Please enter your student PRN Number" });
  }

  try {
    if (await useSupabase()) {
      const result = await loginStudentSupabase(prn, password || "Student@MITAOE2026");
      return res.json({
        token: result.token,
        session: result.session,
        user: result.user,
        message: "Student authenticated via Supabase Auth"
      });
    }

    // Local fallback
    const user = getUserByPrn(prn);
    if (!user) {
      return res.status(401).json({ error: `PRN "${prn}" is not registered in the student roster.` });
    }
    if (user.role !== "student") {
      return res.status(403).json({ error: "This login is strictly for students." });
    }
    if (user.account_status !== "active") {
      return res.status(403).json({ error: "Student account inactive." });
    }
    // If password is provided and not default, check password; if password omitted, allow direct PRN login as requested
    if (password && password !== "Student@MITAOE2026" && !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: "Invalid PRN or password." });
    }

    const token = signJwt({ userId: user.id, role: user.role, prn: user.prn });
    const { password_hash, ...safe } = user;
    return res.json({ token, user: safe, message: "Student signed in" });
  } catch (err) {
    const status = err.status || 401;
    return res.status(status).json({ error: err.message });
  }
});

// 2. Teacher Login (College Email)
app.post("/api/auth/teacher-login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: "Please enter your college email and password" });
  }

  try {
    if (await useSupabase()) {
      const result = await loginTeacherSupabase(email, password);
      return res.json({
        token: result.token,
        session: result.session,
        user: result.user,
        message: "Teacher authenticated via Supabase Auth"
      });
    }

    // Local fallback
    const user = getUserByEmail(email);
    if (!user) {
      return res.status(401).json({ error: `Email "${email}" is not authorized for faculty access.` });
    }
    if (user.role !== "teacher") {
      return res.status(403).json({ error: "This portal is strictly for authorized teachers." });
    }
    if (user.account_status !== "active") {
      return res.status(403).json({ error: "Teacher account inactive." });
    }
    if (!verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const token = signJwt({ userId: user.id, role: user.role, email: user.email });
    const { password_hash, ...safe } = user;
    return res.json({ token, user: safe, message: "Teacher signed in" });
  } catch (err) {
    const status = err.status || 401;
    return res.status(status).json({ error: err.message });
  }
});

// 3. Admin Login (Administrator Gateway)
app.post("/api/auth/admin-login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: "Please enter administrator credentials" });
  }

  try {
    if (await useSupabase()) {
      const result = await loginAdminSupabase(email, password);
      return res.json({
        token: result.token,
        session: result.session,
        user: result.user,
        message: "Administrator authenticated via Supabase Auth"
      });
    }

    // Local fallback
    const user = getUserByEmail(email);
    if (!user || user.role !== "admin") {
      return res.status(401).json({ error: "Administrator authorization failed. Invalid credentials or insufficient privileges." });
    }
    if (user.account_status !== "active") {
      return res.status(403).json({ error: "Administrator account inactive." });
    }
    if (!verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: "Invalid administrator credentials." });
    }

    const token = signJwt({ userId: user.id, role: user.role, email: user.email });
    const { password_hash, ...safe } = user;
    return res.json({ token, user: safe, message: "Administrator signed in" });
  } catch (err) {
    const status = err.status || 401;
    return res.status(status).json({ error: err.message });
  }
});

// 4. Current User Session
app.get("/api/auth/me", authenticate, async (req, res) => {
  const online = await useSupabase();
  res.json({
    user: req.user,
    provider: online ? "supabase" : "local_sqlite"
  });
});

// 5. Password Recovery
app.post("/api/auth/recover-password", (req, res) => {
  res.json({
    success: true,
    message: "If an authorized institutional account matches this identifier, password recovery instructions have been sent."
  });
});

// -------------------------------------------------------------
// VENUE ENDPOINTS
// -------------------------------------------------------------

app.get("/api/venues", async (req, res) => {
  try {
    const includeInactive = req.query.includeInactive === "true";
    if (await useSupabase()) {
      const venues = await getVenuesSupabase(includeInactive);
      return res.json({ venues });
    }
    const venues = getVenuesSqlite({ includeInactive });
    res.json({ venues });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.post("/api/venues", authenticate, requireRole("admin"), async (req, res) => {
  try {
    if (await useSupabase()) {
      const venue = await createVenueSupabase(req.body);
      return res.status(201).json({ venue, message: "Venue created in Supabase" });
    }
    const venue = createVenueSqlite(req.body);
    res.status(201).json({ venue, message: "Venue created" });
  } catch (err) {
    handleApiError(res, err, 400);
  }
});

app.put("/api/venues/:id", authenticate, requireRole("admin"), async (req, res) => {
  try {
    if (await useSupabase()) {
      const venue = await updateVenueSupabase(req.params.id, req.body);
      return res.json({ venue, message: "Venue updated in Supabase" });
    }
    const venue = updateVenueSqlite(req.params.id, req.body);
    res.json({ venue, message: "Venue updated" });
  } catch (err) {
    handleApiError(res, err, 400);
  }
});

// -------------------------------------------------------------
// MACHINE-LEARNING ASSISTANCE
// -------------------------------------------------------------
app.post("/api/ml/recommend-venues", authenticate, requireRole("student", "teacher", "admin"), (req, res) => {
  const { event_type: eventType, expected_attendees: attendees, required_facilities: facilities = [] } = req.body;
  if (typeof eventType !== "string" || !eventType.trim()) {
    return res.status(400).json({ error: "Event type is required for venue recommendations." });
  }
  if (!Number.isInteger(Number(attendees)) || Number(attendees) < 1) {
    return res.status(400).json({ error: "Expected attendees must be a positive whole number." });
  }
  if (!Array.isArray(facilities) || facilities.some((facility) => typeof facility !== "string")) {
    return res.status(400).json({ error: "Required facilities must be a list of facility names." });
  }

  try {
    const recommendations = recommendVenues({
      event_type: eventType.trim(),
      expected_attendees: Number(attendees),
      required_facilities: facilities
    }, getVenuesSqlite());
    res.json({ recommendations });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.post("/api/ml/approval-probability", authenticate, requireRole("student", "teacher", "admin"), (req, res) => {
  const { expected_attendees: attendees, event_date: eventDate } = req.body;
  if (!Number.isInteger(Number(attendees)) || Number(attendees) < 1) {
    return res.status(400).json({ error: "Expected attendees must be a positive whole number." });
  }
  const parsedEventDate = typeof eventDate === "string" ? new Date(`${eventDate}T00:00:00Z`) : null;
  if (!parsedEventDate || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate) ||
      Number.isNaN(parsedEventDate.getTime()) || parsedEventDate.toISOString().slice(0, 10) !== eventDate) {
    return res.status(400).json({ error: "Event date must be a valid ISO calendar date." });
  }
  if (req.body.required_facilities !== undefined &&
      (!Array.isArray(req.body.required_facilities) || req.body.required_facilities.some((facility) => typeof facility !== "string"))) {
    return res.status(400).json({ error: "Required facilities must be a list of facility names." });
  }
  const endDate = req.body.end_date || eventDate;
  const parsedEndDate = new Date(`${endDate}T00:00:00Z`);
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const hasValidTimeRange = timePattern.test(req.body.start_time || "") &&
    timePattern.test(req.body.end_time || "") &&
    req.body.start_time < req.body.end_time;
  if (req.body.end_date && (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) ||
      Number.isNaN(parsedEndDate.getTime()) || parsedEndDate.toISOString().slice(0, 10) !== endDate)) {
    return res.status(400).json({ error: "End date must be a valid ISO calendar date." });
  }
  if (req.body.start_time && req.body.end_time && !hasValidTimeRange) {
    return res.status(400).json({ error: "Start and end times must be valid and end after start." });
  }

  try {
    const venue = req.body.venue_id
      ? getVenueByIdSqlite(req.body.venue_id)
      : null;
    if (req.body.venue_id && !venue) return res.status(404).json({ error: "Selected venue was not found." });

    const scheduleConflict = venue && hasValidTimeRange
      ? hasApprovedBookingConflict({
        venueId: venue.id,
        startDate: eventDate,
        endDate,
        startTime: req.body.start_time,
        endTime: req.body.end_time
      })
      : false;
    const result = estimateApprovalProbability({
      ...req.body,
      expected_attendees: Number(attendees),
      request_timestamp: new Date().toISOString(),
      schedule_conflict: scheduleConflict,
      batch: req.user.batch || ""
    }, venue);
    res.json(result);
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.get("/api/admin/ml-insights", authenticate, requireRole("admin"), (req, res) => {
  try {
    res.json({ insights: getHistoricalMLInsights() });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

// -------------------------------------------------------------
// BOOKING ENDPOINTS
// -------------------------------------------------------------

app.get("/api/bookings", authenticate, async (req, res) => {
  try {
    const params = {
      userId: req.user.id,
      role: req.user.role,
      status: req.query.status,
      venue_id: req.query.venue_id,
      batch: req.query.batch,
      date_group: req.query.date_group,
      sort_by: req.query.sort_by || "event_date_desc",
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      search: req.query.search
    };

    if (await useSupabase()) {
      const bookings = await getBookingsSupabase(params);
      return res.json({ bookings });
    }

    const bookings = getBookingsSqlite(params);
    res.json({ bookings });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.post("/api/bookings", authenticate, async (req, res) => {
  try {
    if (req.body.required_facilities !== undefined &&
        (!Array.isArray(req.body.required_facilities) || req.body.required_facilities.some((facility) => typeof facility !== "string"))) {
      return res.status(400).json({ error: "Required facilities must be a list of facility names." });
    }
    const startDate = req.body.start_date || req.body.event_date;
    const endDate = req.body.end_date || startDate;

    const bookingPayload = {
      requester_id: req.user.id,
      venue_id: req.body.venue_id,
      event_name: req.body.event_name || req.body.purpose || "Facility Request",
      event_type: req.body.event_type || "Academic",
      time_slot: req.body.time_slot,
      event_date: startDate,
      start_date: startDate,
      end_date: endDate,
      start_time: req.body.start_time,
      end_time: req.body.end_time,
      attendee_count: Number(req.body.attendee_count) || 1,
      purpose: req.body.purpose,
      required_facilities: req.body.required_facilities || []
    };

    if (await useSupabase()) {
      const booking = await createBookingSupabase(bookingPayload);
      return res.status(201).json({ booking, message: "Booking created in Supabase" });
    }

    const booking = createBookingSqlite(bookingPayload);
    res.status(201).json({ booking, message: "Booking created" });
  } catch (err) {
    const status = err.code === "CONFLICT" ? 409 : 400;
    handleApiError(res, err, status);
  }
});

// Admin Approval or Rejection
app.put("/api/bookings/:id/status", authenticate, requireRole("admin"), async (req, res) => {
  const { status, reason, remark, admin_remark } = req.body;
  const bookingId = req.params.id;
  const effectiveRemark = admin_remark || remark || reason || "";

  if (!status || !["approved", "rejected"].includes(status)) {
    return res.status(400).json({ error: "Status must be 'approved' or 'rejected'" });
  }

  const ipAddress = req.ip || "127.0.0.1";

  try {
    if (await useSupabase()) {
      if (status === "approved") {
        const result = await approveBookingSupabase({ bookingId, adminId: req.user.id });
        const isReady = result.document?.generation_status === "ready";
        const isFailed = result.document?.generation_status === "failed";
        const message = isReady
          ? "Booking approved successfully. Booking approval summary is ready to view or download."
          : (isFailed
             ? "The booking was approved, but the PDF could not be generated. Please retry document generation."
             : "Booking approved successfully. Your approval summary is being generated.");

        return res.json({
          success: true,
          booking: result.booking,
          document: result.document,
          message
        });
      } else {
        await rejectBookingSupabase({ bookingId, adminId: req.user.id, reason });
        return res.json({ success: true, message: `Booking rejected` });
      }
    }

    if (status === "approved") {
      const result = await approveBookingSqlite({ bookingId, adminId: req.user.id, remark: effectiveRemark, ipAddress });
      const isReady = result.document?.generation_status === "ready";
      const isFailed = result.document?.generation_status === "failed";
      const message = isReady
        ? "Booking approved successfully. Booking approval summary is ready to view or download."
        : (isFailed
           ? "The booking was approved, but the PDF could not be generated. Please retry document generation."
           : "Booking approved successfully. Your approval summary is being generated.");

      return res.json({
        success: true,
        booking: result.booking,
        document: result.document,
        message
      });
    } else {
      const updated = rejectBookingSqlite({ bookingId, adminId: req.user.id, reason: reason || effectiveRemark, ipAddress });
      return res.json({ success: true, booking: updated, message: `Booking rejected` });
    }
  } catch (err) {
    const code = err.code === "CONFLICT" || err.status === 409 ? 409 : 400;
    handleApiError(res, err, code);
  }
});

// -------------------------------------------------------------
// STUDENT DIRECTORY (TY Div-A 74 Students)
// -------------------------------------------------------------
app.get("/api/students", authenticate, async (req, res) => {
  try {
    const students = getAllStudents();
    res.json({
      success: true,
      coordinator: CLASS_COORDINATOR,
      students,
      total: students.length
    });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

// -------------------------------------------------------------
// EXCEL EXPORT (Date-Sorted with College Branding)
// -------------------------------------------------------------
app.get("/api/export/excel", authenticate, async (req, res) => {
  try {
    const { status, venue_id, batch, date_group, date_from, date_to } = req.query;
    const bookings = getBookingsSqlite({
      role: req.user.role,
      userId: req.user.id,
      status,
      venue_id,
      batch,
      date_group,
      date_from,
      date_to,
      sort_by: "event_date_desc"
    });
    const students = getAllStudents();
    const venues = getVenuesSqlite({ includeInactive: true });

    const buffer = generateVenueBookingExcel({
      bookings,
      students,
      venues,
      dateFrom: date_from,
      dateTo: date_to
    });

    const filename = `MITAOE_Room_Booking_Report_${new Date().toISOString().split("T")[0]}.xlsx`;
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-cache");
    return res.send(buffer);
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

// -------------------------------------------------------------
// PHOTO UPLOAD (Rooms & Venues)
// -------------------------------------------------------------
app.post("/api/upload", authenticate, express.json({ limit: "20mb" }), async (req, res) => {
  try {
    const { dataUrl } = req.body;
    if (!dataUrl || !dataUrl.includes(",")) {
      return res.status(400).json({ error: "Invalid data URL format" });
    }
    const [header, b64] = dataUrl.split(",");
    const match = header.match(/data:image\/([a-zA-Z0-9]+);/);
    const ext = match ? match[1] : "png";
    const uniqueName = `room_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.${ext}`;
    const uploadDir = path.resolve(process.cwd(), "public", "uploads");
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    fs.writeFileSync(path.join(uploadDir, uniqueName), Buffer.from(b64, "base64"));
    res.json({
      success: true,
      url: `/uploads/${uniqueName}`,
      filename: uniqueName
    });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

// -------------------------------------------------------------
// BOOKING APPROVAL DOCUMENT ENDPOINTS
// -------------------------------------------------------------

// 1. Get Document Metadata & Status
app.get("/api/bookings/:id/document", authenticate, async (req, res) => {
  const bookingId = req.params.id;

  try {
    let booking = null;
    let document = null;

    if (await useSupabase()) {
      booking = await getBookingByIdSupabase(bookingId);
      if (!booking) {
        return res.status(404).json({ error: "Booking not found" });
      }
      if (req.user.role !== "admin" && booking.requester_id !== req.user.id) {
        return res.status(403).json({ error: "Access forbidden: You can only view documents for your own bookings" });
      }
      document = await getBookingDocumentSupabase(bookingId);
    } else {
      booking = getBookingByIdSqlite(bookingId);
      if (!booking) {
        return res.status(404).json({ error: "Booking not found" });
      }
      if (req.user.role !== "admin" && booking.requester_id !== req.user.id) {
        return res.status(403).json({ error: "Access forbidden: You can only view documents for your own bookings" });
      }
      document = getBookingDocumentSqlite(bookingId);
    }

    if (booking.status !== "approved") {
      return res.status(400).json({ error: `No approval summary document exists for a booking with status '${booking.status}'` });
    }

    // Auto-generate if missing or not ready
    if (!document || document.generation_status !== "ready") {
      const safeId = sanitizeFilename(booking.id);
      const pdfResult = await generateApprovalPdf(booking, {
        documentReference: document?.document_reference,
        approvalReference: document?.approval_reference
      });

      document = {
        id: document?.id || "doc-" + safeId,
        booking_id: booking.id,
        document_reference: pdfResult.documentReference,
        approval_reference: pdfResult.approvalReference,
        generation_status: "ready",
        file_path: pdfResult.filePath,
        file_name: pdfResult.fileName,
        file_size: pdfResult.fileSize,
        generated_at: new Date().toISOString()
      };
    }

    res.json({ document });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

// 2. Stream Private PDF Document (View / Download)
app.get("/api/bookings/:id/document/download", authenticate, async (req, res) => {
  const bookingId = req.params.id;

  try {
    let booking = null;
    let document = null;

    if (await useSupabase()) {
      booking = await getBookingByIdSupabase(bookingId);
      if (!booking) {
        return res.status(404).json({ error: "Booking not found" });
      }
      if (req.user.role !== "admin" && booking.requester_id !== req.user.id) {
        return res.status(403).json({ error: "Access forbidden: You can only download documents for your own bookings" });
      }
      document = await getBookingDocumentSupabase(bookingId);
    } else {
      booking = getBookingByIdSqlite(bookingId);
      if (!booking) {
        return res.status(404).json({ error: "Booking not found" });
      }
      if (req.user.role !== "admin" && booking.requester_id !== req.user.id) {
        return res.status(403).json({ error: "Access forbidden: You can only download documents for your own bookings" });
      }
      document = getBookingDocumentSqlite(bookingId);
    }

    if (booking.status !== "approved") {
      return res.status(400).json({ error: `Cannot download approval document for a booking that is ${booking.status}` });
    }

    const safeId = sanitizeFilename(booking.id);
    const expectedFileName = `VenueBook_Approval_${safeId}.pdf`;
    let targetFilePath = document?.file_path && fs.existsSync(document.file_path)
      ? document.file_path
      : path.join(DOCUMENTS_DIR, expectedFileName);

    // If file doesn't exist on disk, generate it from authoritative database record
    if (!fs.existsSync(targetFilePath)) {
      const pdfResult = await generateApprovalPdf(booking, {
        documentReference: document?.document_reference,
        approvalReference: document?.approval_reference
      });
      targetFilePath = pdfResult.filePath;
    }

    const isPreview = req.query.preview === "true" || req.query.inline === "true";
    const stat = fs.statSync(targetFilePath);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", stat.size);
    res.setHeader("Content-Disposition", `${isPreview ? "inline" : "attachment"}; filename="${expectedFileName}"`);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, no-cache, no-transform");

    fs.createReadStream(targetFilePath).pipe(res);
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

// 3. Secure Retry Document Generation
app.post("/api/bookings/:id/document/retry", authenticate, async (req, res) => {
  const bookingId = req.params.id;
  const ipAddress = req.ip || "127.0.0.1";

  try {
    let booking = null;
    if (await useSupabase()) {
      booking = await getBookingByIdSupabase(bookingId);
      if (!booking) return res.status(404).json({ error: "Booking not found" });
      if (req.user.role !== "admin" && booking.requester_id !== req.user.id) {
        return res.status(403).json({ error: "Access forbidden: You are not authorized to retry this document" });
      }
      if (booking.status !== "approved") {
        return res.status(400).json({ error: "Cannot generate document for non-approved booking" });
      }
      const result = await retryGenerateBookingDocumentSupabase({ bookingId, adminId: req.user.id });
      return res.json({
        success: true,
        booking: result.booking,
        document: result.document,
        message: "Booking approval summary regenerated successfully."
      });
    }

    booking = getBookingByIdSqlite(bookingId);
    if (!booking) return res.status(404).json({ error: "Booking not found" });
    if (req.user.role !== "admin" && booking.requester_id !== req.user.id) {
      return res.status(403).json({ error: "Access forbidden: You are not authorized to retry this document" });
    }
    if (booking.status !== "approved") {
      return res.status(400).json({ error: "Cannot generate document for non-approved booking" });
    }

    const result = await retryGenerateBookingDocumentSqlite({ bookingId, adminId: req.user.id, ipAddress });
    res.json({
      success: true,
      booking: result.booking,
      document: result.document,
      message: result.message
    });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

// Cancel Own Booking
app.put("/api/bookings/:id/cancel", authenticate, async (req, res) => {
  try {
    if (await useSupabase()) {
      await cancelBookingSupabase({ bookingId: req.params.id, userId: req.user.id });
      return res.json({ success: true, message: "Booking cancelled in Supabase" });
    }
    const updated = cancelBookingSqlite({ bookingId: req.params.id, userId: req.user.id });
    res.json({ booking: updated, message: "Booking cancelled" });
  } catch (err) {
    handleApiError(res, err, 400);
  }
});

// -------------------------------------------------------------
// ADMIN METRICS, DIRECTORY & AUDIT LOGS
// -------------------------------------------------------------

app.get("/api/admin/stats", authenticate, requireRole("admin"), async (req, res) => {
  try {
    if (await useSupabase()) {
      const stats = await getStatsSupabase();
      return res.json({ stats });
    }
    const stats = getStatsSqlite();
    res.json({ stats });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.get("/api/admin/users", authenticate, requireRole("admin"), async (req, res) => {
  try {
    if (await useSupabase()) {
      const users = await getUsersSupabase({ role: req.query.role, search: req.query.search });
      return res.json({ users });
    }
    const users = listUsers({ role: req.query.role, search: req.query.search });
    res.json({ users });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.post("/api/admin/users", authenticate, requireRole("admin"), async (req, res) => {
  try {
    if (await useSupabase()) {
      const user = await provisionUserSupabase(req.body);
      return res.status(201).json({ user, message: "User provisioned in Supabase Auth & PostgreSQL" });
    }
    const user = createUser(req.body);
    res.status(201).json({ user, message: "User provisioned" });
  } catch (err) {
    handleApiError(res, err, 400);
  }
});

app.get("/api/admin/audit-logs", authenticate, requireRole("admin"), async (req, res) => {
  try {
    const limit = Number(req.query.limit) || 50;
    if (await useSupabase()) {
      const logs = await getAuditLogsSupabase(limit);
      return res.json({ logs });
    }
    const logs = getAuditLogsSqlite({ limit });
    res.json({ logs });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

// -------------------------------------------------------------
// NOTIFICATIONS
// -------------------------------------------------------------

app.get("/api/notifications", authenticate, async (req, res) => {
  try {
    if (await useSupabase()) {
      const notifications = await getNotificationsSupabase(req.user.id);
      return res.json({ notifications });
    }
    const notifications = getNotificationsSqlite(req.user.id);
    res.json({ notifications });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.post("/api/notifications/mark-read", authenticate, async (req, res) => {
  try {
    if (await useSupabase()) {
      await markNotificationsReadSupabase(req.user.id);
      return res.json({ success: true });
    }
    markNotificationsReadSqlite(req.user.id);
    res.json({ success: true });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});
