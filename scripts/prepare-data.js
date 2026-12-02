import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import XLSX from "xlsx";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKBOOK_PATH = path.join(ROOT, "MITAOE_Room_Booking_Report_2026-12-01.xlsx");
const DATA_DIR = path.join(ROOT, "data");

function normalizeHeader(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, " ");
}

function findSheetRows(workbook, sheetName, requiredHeaders) {
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) throw new Error(`Workbook is missing the "${sheetName}" sheet.`);

  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: true });
  const headerRow = rows.findIndex((row, index) =>
    index < 25 && requiredHeaders.every((header) => row.some((value) => normalizeHeader(value) === header))
  );
  if (headerRow < 0) throw new Error(`Could not locate the expected header row in "${sheetName}".`);

  const headers = rows[headerRow].map(normalizeHeader);
  return rows.slice(headerRow + 1)
    .filter((row) => row.some((value) => String(value ?? "").trim()))
    .map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])));
}

function value(record, header) {
  return record[normalizeHeader(header)] ?? "";
}

function asText(input) {
  const text = String(input ?? "").trim();
  return ["—", "–", "-"].includes(text) ? "" : text;
}

function asNumber(input) {
  const number = Number(input);
  return Number.isFinite(number) ? number : "";
}

function normalizeDate(input, { withTime = false } = {}) {
  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    return withTime ? input.toISOString() : input.toISOString().slice(0, 10);
  }
  if (typeof input === "number" && Number.isFinite(input)) {
    const date = XLSX.SSF.parse_date_code(input);
    if (date) {
      const iso = `${String(date.y).padStart(4, "0")}-${String(date.m).padStart(2, "0")}-${String(date.d).padStart(2, "0")}`;
      if (!withTime) return iso;
      const time = new Date(Date.UTC(date.y, date.m - 1, date.d, Math.floor(date.T), date.t, Math.round(date.u)));
      return time.toISOString();
    }
  }

  const text = asText(input);
  if (!text) return "";
  const dateParts = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,\s*(.*))?$/);
  if (dateParts) {
    const [, day, month, year, timeText = ""] = dateParts;
    const isoDate = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
    if (!withTime || !timeText) return isoDate;
    const timeMatch = timeText.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i);
    if (!timeMatch) return isoDate;
    let hour = Number(timeMatch[1]) % 12;
    if (timeMatch[4]?.toLowerCase() === "pm") hour += 12;
    return `${isoDate}T${String(hour).padStart(2, "0")}:${timeMatch[2]}:${timeMatch[3] || "00"}`;
  }

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return text;
  return withTime ? parsed.toISOString() : parsed.toISOString().slice(0, 10);
}

function csvEscape(input) {
  const text = String(input ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function writeCsv(fileName, columns, rows) {
  const content = [
    columns.join(","),
    ...rows.map((row) => columns.map((column) => csvEscape(row[column])).join(","))
  ].join("\r\n");
  fs.writeFileSync(path.join(DATA_DIR, fileName), `${content}\r\n`, "utf8");
}

function statusValue(input) {
  const status = asText(input).toLowerCase();
  return ["approved", "rejected", "pending", "cancelled"].includes(status) ? status : status;
}

function prepareBookingHistory(workbook) {
  const records = findSheetRows(workbook, "All Booking Requests", [
    "sr no", "request timestamp", "prn no", "room venue", "event date", "status"
  ]);
  return records.map((row) => ({
    request_id: asText(value(row, "Sr No")),
    request_timestamp: normalizeDate(value(row, "Request Timestamp"), { withTime: true }),
    prn: asText(value(row, "PRN No")).toUpperCase(),
    student_name: asText(value(row, "Student Full Name")),
    mobile: asText(value(row, "Mobile No")),
    batch: asText(value(row, "Batch")).toUpperCase(),
    room_name: asText(value(row, "Room / Venue")),
    event_date: normalizeDate(value(row, "Event Date")),
    end_date: normalizeDate(value(row, "End Date")),
    time_slot: asText(value(row, "Time Slot")),
    event_name: asText(value(row, "Event Name")),
    expected_attendees: asNumber(value(row, "Attendees")),
    purpose: asText(value(row, "Purpose / Reason")),
    status: statusValue(value(row, "Status")),
    admin_remark: asText(value(row, "Admin Remark / Rejection Reason")),
    reviewed_by: asText(value(row, "Reviewed By")),
    review_timestamp: normalizeDate(value(row, "Review Timestamp"), { withTime: true })
  })).sort((a, b) =>
    b.event_date.localeCompare(a.event_date) ||
    b.request_timestamp.localeCompare(a.request_timestamp) ||
    a.request_id.localeCompare(b.request_id)
  );
}

function prepareApprovedBookings(workbook) {
  const records = findSheetRows(workbook, "Approved Bookings", [
    "sr no", "approval ref", "prn no", "allocated venue", "booking date"
  ]);
  return records.map((row) => ({
    approval_ref: asText(value(row, "Approval Ref")),
    prn: asText(value(row, "PRN No")).toUpperCase(),
    student_name: asText(value(row, "Student Name")),
    mobile: asText(value(row, "Mobile No")),
    batch: asText(value(row, "Batch")).toUpperCase(),
    room_name: asText(value(row, "Allocated Venue")),
    event_date: normalizeDate(value(row, "Booking Date")),
    time_slot: asText(value(row, "Time Window")),
    event_name: asText(value(row, "Event Title")),
    expected_attendees: asNumber(value(row, "Expected Attendance")),
    purpose: asText(value(row, "Purpose")),
    authorized_by: asText(value(row, "Authorized By")),
    approved_at: normalizeDate(value(row, "Approved Date"))
  })).sort((a, b) => b.event_date.localeCompare(a.event_date) || a.approval_ref.localeCompare(b.approval_ref));
}

function prepareStudents(workbook) {
  const records = findSheetRows(workbook, "Student Roll Call List", [
    "roll no", "prn no", "student full name", "batch", "division"
  ]);
  return records.map((row) => ({
    roll_no: asNumber(value(row, "Roll No")),
    prn: asText(value(row, "PRN No")).toUpperCase(),
    full_name: asText(value(row, "Student Full Name")),
    mobile: asText(value(row, "Mobile No")),
    email: asText(value(row, "College Email ID")).toLowerCase(),
    batch: asText(value(row, "Batch")).toUpperCase(),
    division: asText(value(row, "Division")),
    total_requests: asNumber(value(row, "Total Requests")),
    approved_requests: asNumber(value(row, "Approved")),
    pending_requests: asNumber(value(row, "Pending")),
    rejected_requests: asNumber(value(row, "Rejected")),
    account_status: asText(value(row, "Active User Status"))
  })).filter((student) => student.prn).sort((a, b) => a.roll_no - b.roll_no || a.prn.localeCompare(b.prn));
}

function prepareRooms(workbook) {
  const records = findSheetRows(workbook, "Rooms & Facilities", [
    "venue id", "room facility name", "category", "location", "capacity"
  ]);
  return records.map((row) => ({
    venue_id: asText(value(row, "Venue ID")),
    name: asText(value(row, "Room / Facility Name")),
    category: asText(value(row, "Category")),
    location: asText(value(row, "Location")),
    capacity: asNumber(value(row, "Capacity")),
    status: asText(value(row, "Status")),
    facilities: asText(value(row, "Facilities & Equipment")),
    total_bookings: asNumber(value(row, "Total Bookings Received")),
    approved_bookings: asNumber(value(row, "Approved Bookings"))
  })).filter((room) => room.venue_id).sort((a, b) => a.name.localeCompare(b.name));
}

export function prepareInstitutionalData(workbookPath = WORKBOOK_PATH) {
  if (!fs.existsSync(workbookPath)) throw new Error(`Workbook not found: ${workbookPath}`);
  const workbook = XLSX.readFile(workbookPath, { cellDates: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const history = prepareBookingHistory(workbook);
  const approved = prepareApprovedBookings(workbook);
  const students = prepareStudents(workbook);
  const rooms = prepareRooms(workbook);

  writeCsv("booking_history.csv", [
    "request_id", "request_timestamp", "prn", "student_name", "mobile", "batch", "room_name",
    "event_date", "end_date", "time_slot", "event_name", "expected_attendees", "purpose",
    "status", "admin_remark", "reviewed_by", "review_timestamp"
  ], history);
  writeCsv("approved_bookings.csv", [
    "approval_ref", "prn", "student_name", "mobile", "batch", "room_name", "event_date",
    "time_slot", "event_name", "expected_attendees", "purpose", "authorized_by", "approved_at"
  ], approved);
  writeCsv("students.csv", [
    "roll_no", "prn", "full_name", "mobile", "email", "batch", "division", "total_requests",
    "approved_requests", "pending_requests", "rejected_requests", "account_status"
  ], students);
  writeCsv("rooms.csv", [
    "venue_id", "name", "category", "location", "capacity", "status", "facilities",
    "total_bookings", "approved_bookings"
  ], rooms);

  return {
    bookingHistoryRows: history.length,
    approvedBookingRows: approved.length,
    studentRows: students.length,
    roomRows: rooms.length
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const counts = prepareInstitutionalData(process.argv[2] ? path.resolve(process.argv[2]) : WORKBOOK_PATH);
    console.log("Prepared clean MITAOE data files:", JSON.stringify(counts));
  } catch (error) {
    console.error(`Data preparation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
