import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";
const [{ app }, database, auth] = await Promise.all([
  import("../server/app.js"),
  import("../server/db.js"),
  import("../server/auth.js")
]);

describe("ML assistance endpoints", () => {
  let server;
  let baseUrl;
  let studentToken;
  let adminToken;
  let studentUser;

  before(async () => {
    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const student = database.getUserByPrn("202401070001");
    studentUser = student;
    const admin = database.getUserByEmail("admin@mitaoe.ac.in");
    assert.ok(student, "The seeded roll call should include an official student.");
    assert.ok(admin, "The seeded database should include an administrator.");
    studentToken = auth.signJwt({ userId: student.id, role: student.role });
    adminToken = auth.signJwt({ userId: admin.id, role: admin.role });
  });

  after(() => {
    if (server) server.close();
  });

  async function post(path, body, token = studentToken) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  }

  test("venue recommendations require authentication and return ranked room-fit reasons", async () => {
    const unauthorized = await post("/api/ml/recommend-venues", {
      event_type: "Workshop",
      expected_attendees: 50,
      required_facilities: ["Projector", "Wi-Fi"]
    }, "");
    assert.equal(unauthorized.status, 401);

    const result = await post("/api/ml/recommend-venues", {
      event_type: "Workshop",
      expected_attendees: 50,
      required_facilities: ["Projector", "Wi-Fi"]
    });
    assert.equal(result.status, 200);
    assert.equal(result.data.recommendations.length, 3);
    assert.deepEqual(
      result.data.recommendations.map((item) => item.score),
      [...result.data.recommendations.map((item) => item.score)].sort((a, b) => b - a)
    );
    assert.ok(result.data.recommendations.every((item) =>
      item.score >= 0 && item.score <= 100 && item.reasons.some((reason) => /capacity/i.test(reason))
    ));
  });

  test("approval estimates exclude pending rows and disclose the small training sample", async () => {
    const recommendation = await post("/api/ml/recommend-venues", {
      event_type: "Workshop",
      expected_attendees: 40,
      required_facilities: ["Projector"]
    });
    const venueId = recommendation.data.recommendations[0].venue.id;
    const result = await post("/api/ml/approval-probability", {
      venue_id: venueId,
      event_type: "Workshop",
      event_date: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
      time_slot: "Afternoon",
      expected_attendees: 40,
      purpose: "Technical workshop",
      required_facilities: ["Projector"]
    });

    assert.equal(result.status, 200);
    assert.ok(result.data.probability >= 0 && result.data.probability <= 1);
    assert.equal(result.data.training_records, 3);
    assert.equal(result.data.confidence, "low");
    assert.equal(result.data.method, "rules-primary, logistic-regression-secondary");
    assert.ok(result.data.top_factors.length > 0);
    assert.match(result.data.training_warning, /small historical sample/i);
  });

  test("approved schedule conflicts override the estimated approval probability", async () => {
    database.db.exec("SAVEPOINT ml_conflict_test");
    try {
      const eventDate = "2035-06-15";
      const booking = database.createBooking({
        requester_id: studentUser.id,
        venue_id: "v1",
        event_name: "ML conflict test",
        event_type: "Academic",
        event_date: eventDate,
        start_time: "10:00",
        end_time: "11:00",
        attendee_count: 10,
        purpose: "Temporary test reservation",
        required_facilities: ["Projector"]
      });
      database.db.prepare("UPDATE bookings SET status = 'approved' WHERE id = ?").run(booking.id);

      const result = await post("/api/ml/approval-probability", {
        venue_id: "v1",
        event_type: "Academic",
        event_date: eventDate,
        end_date: eventDate,
        start_time: "10:30",
        end_time: "11:30",
        time_slot: "Morning",
        expected_attendees: 20,
        required_facilities: ["Projector"]
      });
      assert.equal(result.status, 200);
      assert.equal(result.data.schedule_conflict, true);
      assert.equal(result.data.probability, 0.02);
      assert.equal(result.data.top_factors[0].impact, "negative");
    } finally {
      database.db.exec("ROLLBACK TO SAVEPOINT ml_conflict_test");
      database.db.exec("RELEASE SAVEPOINT ml_conflict_test");
    }
  });

  test("ML insights are admin-only and retain source-history counts and chronological trends", async () => {
    const studentRequest = await fetch(`${baseUrl}/api/admin/ml-insights`, {
      headers: { Authorization: `Bearer ${studentToken}` }
    });
    assert.equal(studentRequest.status, 403);

    const adminRequest = await fetch(`${baseUrl}/api/admin/ml-insights`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const result = await adminRequest.json();
    assert.equal(adminRequest.status, 200);
    assert.equal(result.insights.source_rows, 5);
    assert.equal(result.insights.resolved_examples, 3);
    assert.ok(result.insights.high_demand_rooms.length > 0);
    assert.deepEqual(
      result.insights.approval_trends.map((trend) => trend.month),
      [...result.insights.approval_trends.map((trend) => trend.month)].sort()
    );
  });

  test("invalid ML request values receive explicit client errors", async () => {
    const badAttendees = await post("/api/ml/recommend-venues", {
      event_type: "Workshop",
      expected_attendees: 0,
      required_facilities: []
    });
    assert.equal(badAttendees.status, 400);

    const badDate = await post("/api/ml/approval-probability", {
      event_date: "2026-02-31",
      expected_attendees: 10
    });
    assert.equal(badDate.status, 400);
  });
});
