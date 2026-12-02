import { db } from "../server/db.js";
import { hashPassword } from "../server/auth.js";
import { readCsv } from "../server/ml.js";

const STUDENTS_FILE = "data/students.csv";
const ROOMS_FILE = "data/rooms.csv";
const studentPassword = process.env.STUDENT_DEFAULT_PASSWORD || "";

function requiredDefaultPassword() {
  if (studentPassword.length < 12) {
    throw new Error("Set STUDENT_DEFAULT_PASSWORD to a strong password of at least 12 characters before seeding new students.");
  }
}

function seedStudents() {
  const students = readCsv(STUDENTS_FILE).filter((student) => /^\d{12}$/.test(student.prn));
  if (students.length !== 74) {
    throw new Error(`Expected 74 official student PRNs after excluding workbook placeholders; found ${students.length}.`);
  }

  const existingByPrn = db.prepare("SELECT id, role FROM users WHERE prn = ?");
  const updateStudent = db.prepare(`
    UPDATE users
    SET email = ?, full_name = ?, mobile = ?, batch = ?, sr_no = ?, division = ?, coordinator = ?,
        account_status = 'active', email_verified = 1, updated_at = ?
    WHERE id = ?
  `);
  const insertStudent = db.prepare(`
    INSERT INTO users (
      id, prn, email, password_hash, full_name, role, department, mobile, batch, sr_no, division,
      coordinator, account_status, email_verified, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, 'student', 'Computer Engineering', ?, ?, ?, ?, ?, 'active', 1, ?, ?)
  `);
  const passwordHash = hashPassword(studentPassword);
  const now = new Date().toISOString();
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  for (const student of students) {
    const existing = existingByPrn.get(student.prn);
    if (existing && existing.role !== "student") {
      skipped += 1;
      continue;
    }
    if (existing) {
      updateStudent.run(
        student.email,
        student.full_name,
        student.mobile,
        student.batch,
        Number(student.roll_no) || null,
        student.division,
        "Dr. Deepak Mishra",
        now,
        existing.id
      );
      updated += 1;
    } else {
      insertStudent.run(
        `usr-roster-${student.prn}`,
        student.prn,
        student.email,
        passwordHash,
        student.full_name,
        student.mobile,
        student.batch,
        Number(student.roll_no) || null,
        student.division,
        "Dr. Deepak Mishra",
        now,
        now
      );
      inserted += 1;
    }
  }
  return { inserted, updated, skipped };
}

function seedRooms() {
  const rooms = readCsv(ROOMS_FILE);
  const findById = db.prepare("SELECT id, name, images, color FROM venues WHERE id = ?");
  const findByName = db.prepare("SELECT id, name, images, color FROM venues WHERE name = ?");
  const insertRoom = db.prepare(`
    INSERT INTO venues (id, name, category, location, capacity, facilities, description, color, images, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  const updateRoom = db.prepare(`
    UPDATE venues
    SET name = ?, category = ?, location = ?, capacity = ?, facilities = ?, is_active = 1, updated_at = ?
    WHERE id = ?
  `);
  const now = new Date().toISOString();
  let inserted = 0;
  let updated = 0;

  for (const room of rooms) {
    const existing = findById.get(room.venue_id) || findByName.get(room.name);
    const facilities = room.facilities.split(/[|,;]/).map((item) => item.trim()).filter(Boolean);
    if (existing) {
      updateRoom.run(room.name, room.category, room.location, Number(room.capacity), JSON.stringify(facilities), now, existing.id);
      updated += 1;
    } else {
      insertRoom.run(
        room.venue_id,
        room.name,
        room.category,
        room.location,
        Number(room.capacity),
        JSON.stringify(facilities),
        "",
        "lavender",
        "[]",
        now,
        now
      );
      inserted += 1;
    }
  }
  return { inserted, updated };
}

try {
  requiredDefaultPassword();
  db.exec("BEGIN IMMEDIATE");
  const students = seedStudents();
  const rooms = seedRooms();
  db.exec("COMMIT");
  console.log("Institutional seed complete:", JSON.stringify({ students, rooms }));
} catch (error) {
  try {
    db.exec("ROLLBACK");
  } catch {
    // The transaction may not have started.
  }
  console.error(`Institutional seed failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
