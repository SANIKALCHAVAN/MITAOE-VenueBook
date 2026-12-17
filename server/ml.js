import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "data");
const MODEL_DIR = path.join(DATA_DIR, "models");
const VENUE_DATASET = path.join(ROOT, "venue_dataset.csv");
const VENUE_MODEL = path.join(MODEL_DIR, "venue_recommendation_model.json");
const APPROVAL_MODEL = path.join(MODEL_DIR, "approval_probability_model.json");
const NUMERIC_VENUE_FEATURES = [
  "expected_attendees",
  "venue_capacity",
  "facility_match_count",
  "required_facility_count",
  "facility_coverage",
  "capacity_sufficient",
  "capacity_ratio"
];
const NUMERIC_APPROVAL_FEATURES = [
  "capacity_ratio",
  "facility_match_score",
  "days_in_advance",
  "room_approval_rate",
  "full_day"
];
const FACILITY_ALIASES = new Map([
  ["display screen", "projector"],
  ["interactive screen", "projector"],
  ["video conferencing", "hybrid video conferencing"],
  ["wifi", "wi fi"],
  ["wireless internet", "wi fi"],
  ["pa system", "audio system"],
  ["sound system", "audio system"],
  ["microphone", "conference mic"],
  ["microphone array", "conference mic"]
]);

function parseCsvLine(line) {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      cells.push(cell);
      cell = "";
    } else {
      cell += character;
    }
  }
  cells.push(cell);
  return cells;
}

export function readCsv(filePath) {
  if (!fs.existsSync(filePath)) throw new Error(`Required CSV file not found: ${filePath}`);
  const lines = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw new Error(`CSV file has no records: ${filePath}`);
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
  });
}

function normalizeText(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function splitFacilities(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value ?? "").split(/[|,;]/).map((item) => item.trim()).filter(Boolean);
}

function canonicalFacility(value) {
  const normalized = normalizeText(value);
  return FACILITY_ALIASES.get(normalized) || normalized;
}

function facilitiesMatch(required, available) {
  return required.some((item) => {
    const wanted = canonicalFacility(item);
    return available.some((candidate) => {
      const offered = canonicalFacility(candidate);
      return offered === wanted || (wanted.length >= 5 && offered.includes(wanted)) || (offered.length >= 5 && wanted.includes(offered));
    });
  });
}

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function standardized(value, mean, std) {
  return Math.max(-4, Math.min(4, (number(value) - mean) / std));
}

function classifyEventType(value, preferred = "") {
  const selected = normalizeText(preferred);
  if (selected && !["academic", "other"].includes(selected)) return selected;
  const text = normalizeText(value);
  if (/hackathon|competition|championship|contest/.test(text)) return "competition";
  if (/workshop|training|hands on/.test(text)) return "workshop";
  if (/seminar|guest lecture|symposium/.test(text)) return "seminar";
  if (/meeting|planning|committee|briefing/.test(text)) return "meeting";
  if (/presentation|project review|viva|demonstration|demo/.test(text)) return "academic presentation";
  if (/cultural|dance|music|festival/.test(text)) return "cultural";
  return selected || "academic";
}

function featureEntries(row, schema, numericFeatures) {
  const entries = {};
  for (const feature of numericFeatures) {
    const raw = number(row[feature]);
    entries[feature] = standardized(raw, schema.means[feature], schema.stds[feature]);
  }
  for (const field of schema.categoricalFeatures) {
    const normalized = normalizeText(row[field]);
    if (normalized) entries[`${field}=${normalized}`] = 1;
  }
  for (const facility of splitFacilities(row.all_facilities)) {
    entries[`facility=${normalizeText(facility)}`] = 1;
  }
  return entries;
}

function sigmoid(value) {
  if (value >= 0) {
    const exp = Math.exp(-value);
    return 1 / (1 + exp);
  }
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

function fitLogistic(rows, featureBuilder, numericFeatures, categoricalFeatures) {
  const numericValues = Object.fromEntries(numericFeatures.map((feature) => [
    feature,
    rows.map((row) => number(row[feature]))
  ]));
  const means = Object.fromEntries(numericFeatures.map((feature) => [
    feature,
    numericValues[feature].reduce((total, value) => total + value, 0) / rows.length
  ]));
  const stds = Object.fromEntries(numericFeatures.map((feature) => {
    const variance = numericValues[feature].reduce((total, value) => total + (value - means[feature]) ** 2, 0) / rows.length;
    return [feature, Math.sqrt(variance) || 1];
  }));
  const schema = { means, stds, categoricalFeatures };
  const vectors = rows.map((row) => featureBuilder(row, schema));
  const featureNames = [...new Set(vectors.flatMap((vector) => Object.keys(vector)))].sort();
  const labels = rows.map((row) => number(row.label));
  const positives = labels.reduce((sum, label) => sum + label, 0);
  const negatives = labels.length - positives;
  const classWeights = labels.map((label) => label ? labels.length / (2 * positives) : labels.length / (2 * negatives));
  const weights = Object.fromEntries(featureNames.map((name) => [name, 0]));
  const prevalence = (positives + 1) / (labels.length + 2);
  let bias = Math.log(prevalence / (1 - prevalence));
  const learningRate = 0.035;
  const regularization = 0.002;

  for (let epoch = 0; epoch < 240; epoch += 1) {
    const rate = learningRate / (1 + epoch * 0.012);
    for (let index = 0; index < vectors.length; index += 1) {
      const vector = vectors[index];
      let logit = bias;
      for (const [name, value] of Object.entries(vector)) logit += weights[name] * value;
      const error = (sigmoid(logit) - labels[index]) * classWeights[index];
      for (const name of featureNames) {
        const gradient = error * (vector[name] || 0) + regularization * weights[name];
        weights[name] -= rate * gradient;
      }
      bias -= rate * error;
    }
  }

  return {
    schema,
    featureNames,
    weights,
    bias,
    sampleCount: labels.length,
    classCounts: { positive: positives, negative: negatives }
  };
}

function predictLogistic(model, row, featureBuilder) {
  let logit = model.bias;
  const vector = featureBuilder(row, model.schema);
  for (const [name, value] of Object.entries(vector)) logit += (model.weights[name] || 0) * value;
  return sigmoid(logit);
}

function venueFeatureBuilder(row, schema) {
  return featureEntries(row, schema, NUMERIC_VENUE_FEATURES);
}

function approvalFeatureBuilder(row, schema) {
  const entries = {};
  for (const feature of NUMERIC_APPROVAL_FEATURES) {
    entries[feature] = standardized(row[feature], schema.means[feature], schema.stds[feature]);
  }
  for (const field of schema.categoricalFeatures) {
    const normalized = normalizeText(row[field]);
    if (normalized) entries[`${field}=${normalized}`] = 1;
  }
  return entries;
}

function venueTrainingRow(row) {
  return {
    label: number(row.suitability_label),
    expected_attendees: number(row.expected_attendees),
    venue_capacity: number(row.venue_capacity),
    facility_match_count: number(row.facility_match_count),
    required_facility_count: number(row.required_facility_count),
    facility_coverage: number(row.facility_coverage),
    capacity_sufficient: number(row.capacity_sufficient),
    capacity_ratio: number(row.capacity_ratio),
    event_type: row.event_type,
    venue_type: row.venue_type,
    all_facilities: [...new Set([
      ...splitFacilities(row.required_facilities),
      ...splitFacilities(row.available_facilities)
    ])]
  };
}

function approvalTrainingRow(row, roomCapacities, history) {
  const venueKey = normalizeText(row.room_name);
  const venue = roomCapacities.get(venueKey);
  const attendees = number(row.expected_attendees);
  const facilityScore = 0;
  const resolvedForVenue = history.filter((record) =>
    normalizeText(record.room_name) === venueKey && ["approved", "rejected"].includes(record.status)
  );
  const approvedForVenue = resolvedForVenue.filter((record) => record.status === "approved").length;
  const daysInAdvance = daysBetween(row.request_timestamp, row.event_date);
  const slot = normalizeText(row.time_slot);
  return {
    label: row.status === "approved" ? 1 : 0,
    capacity_ratio: venue?.capacity ? attendees / venue.capacity : 0,
    facility_match_score: facilityScore,
    days_in_advance: daysInAdvance,
    room_approval_rate: (approvedForVenue + 1) / (resolvedForVenue.length + 2),
    full_day: Number(slot.includes("full day")),
    room_name: row.room_name,
    room_category: venue?.category || "unknown",
    event_type: classifyEventType(`${row.event_name} ${row.purpose}`),
    time_slot: slot.includes("morning") ? "morning" : slot.includes("afternoon") ? "afternoon" : slot.includes("full day") ? "full day" : slot.includes("evening") ? "evening" : "custom",
    batch: row.batch
  };
}

export function trainVenueRecommendationModel(datasetPath = VENUE_DATASET) {
  const sourceRows = readCsv(datasetPath);
  const requiredColumns = [
    "event_type",
    "expected_attendees",
    "required_facilities",
    "venue_type",
    "venue_capacity",
    "available_facilities",
    "facility_match_count",
    "required_facility_count",
    "facility_coverage",
    "capacity_sufficient",
    "capacity_ratio",
    "suitability_label"
  ];
  const missingColumns = requiredColumns.filter((column) => !Object.hasOwn(sourceRows[0], column));
  if (missingColumns.length) {
    throw new Error(`Venue recommendation dataset is missing required columns: ${missingColumns.join(", ")}.`);
  }
  if (sourceRows.some((row) => !/^[01]$/.test(String(row.suitability_label).trim()))) {
    throw new Error("Venue recommendation dataset suitability_label values must be 0 or 1.");
  }

  const rows = sourceRows.map(venueTrainingRow)
    .filter((row) => row.expected_attendees > 0 && row.venue_capacity > 0);
  if (rows.length < 20) throw new Error(`Venue recommendation training requires at least 20 usable examples; found ${rows.length}.`);
  const classes = new Set(rows.map((row) => row.label));
  if (classes.size < 2) throw new Error("Venue recommendation training requires both suitability classes (0 and 1).");
  const model = fitLogistic(
    rows,
    venueFeatureBuilder,
    NUMERIC_VENUE_FEATURES,
    ["event_type", "venue_type"]
  );
  model.metadata = {
    algorithm: "regularized logistic regression",
    source: path.relative(ROOT, datasetPath),
    notebookPreprocessing: "one-hot event/venue categories; binarized required and available facilities; standardized numeric features",
    label: "suitability_label"
  };
  return model;
}

export function trainApprovalProbabilityModel(historyPath = path.join(DATA_DIR, "booking_history.csv"), roomsPath = path.join(DATA_DIR, "rooms.csv")) {
  const history = readCsv(historyPath)
    .map((row) => ({ ...row, status: normalizeText(row.status) }))
    .filter((row) => ["approved", "rejected"].includes(row.status));
  if (!history.length) throw new Error("Approval model training needs at least one approved or rejected booking.");

  const rooms = readCsv(roomsPath);
  const roomCapacities = new Map(rooms.map((room) => [normalizeText(room.name), {
    capacity: number(room.capacity),
    category: room.category
  }]));
  const rows = history.map((row) => approvalTrainingRow(row, roomCapacities, history));
  const classCounts = {
    approved: rows.filter((row) => row.label === 1).length,
    rejected: rows.filter((row) => row.label === 0).length
  };
  const canTrainBothClasses = classCounts.approved > 0 && classCounts.rejected > 0;
  const model = canTrainBothClasses
    ? fitLogistic(rows, approvalFeatureBuilder, NUMERIC_APPROVAL_FEATURES, [
      "event_type", "time_slot", "batch", "room_category", "room_name"
    ])
    : null;

  return {
    algorithm: "regularized logistic regression",
    sampleCount: rows.length,
    classCounts,
    trained: Boolean(model),
    warning: rows.length < 20 ? "Very small historical sample; the rule-based estimate remains primary." : "",
    model
  };
}

export function trainModels({
  allowMissingApprovalHistory = false,
  venueDatasetPath = VENUE_DATASET,
  historyPath = path.join(DATA_DIR, "booking_history.csv"),
  roomsPath = path.join(DATA_DIR, "rooms.csv"),
  modelDir = MODEL_DIR
} = {}) {
  fs.mkdirSync(modelDir, { recursive: true });
  const venueModel = trainVenueRecommendationModel(venueDatasetPath);
  const approvalModel = allowMissingApprovalHistory && !fs.existsSync(historyPath)
    ? {
      algorithm: "rules-only",
      sampleCount: 0,
      classCounts: { approved: 0, rejected: 0 },
      trained: false,
      warning: "Workbook booking history is unavailable; approval estimates use rules only.",
      model: null
    }
    : trainApprovalProbabilityModel(historyPath, roomsPath);
  fs.writeFileSync(path.join(modelDir, "venue_recommendation_model.json"), `${JSON.stringify(venueModel, null, 2)}\n`, "utf8");
  fs.writeFileSync(path.join(modelDir, "approval_probability_model.json"), `${JSON.stringify(approvalModel, null, 2)}\n`, "utf8");
  return {
    recommendationExamples: venueModel.sampleCount,
    recommendationClasses: venueModel.classCounts,
    approvalExamples: approvalModel.sampleCount,
    approvalClasses: approvalModel.classCounts,
    approvalModelTrained: approvalModel.trained
  };
}

function loadModel(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`ML model is missing: ${path.relative(ROOT, filePath)}. Run npm run ml:train.`);
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function buildVenueFeature(eventType, attendees, venue, requiredFacilities) {
  const availableFacilities = splitFacilities(venue.facilities);
  const matches = requiredFacilities.filter((facility) => facilitiesMatch([facility], availableFacilities)).length;
  const capacity = number(venue.capacity);
  const requiredCount = requiredFacilities.length;
  const coverage = requiredCount ? matches / requiredCount : 1;
  const featureRow = {
    expected_attendees: attendees,
    venue_capacity: capacity,
    facility_match_count: matches,
    required_facility_count: requiredCount,
    facility_coverage: coverage,
    capacity_sufficient: Number(capacity >= attendees),
    capacity_ratio: attendees > 0 ? capacity / attendees : 0,
    event_type: eventType,
    venue_type: venue.category || venue.venue_type || "",
    all_facilities: [...new Set([...requiredFacilities, ...availableFacilities])]
  };
  return { featureRow, availableFacilities, matches, capacity, coverage };
}

export function recommendVenues({ event_type: eventType, expected_attendees: rawAttendees, required_facilities: rawFacilities }, venues) {
  if (!Array.isArray(venues)) throw new Error("Venue list is required for recommendations.");
  const attendees = number(rawAttendees);
  const requiredFacilities = splitFacilities(rawFacilities);
  const model = loadModel(VENUE_MODEL);

  return venues
  .filter((venue) =>
    venue.is_active !== false &&
    Number(venue.capacity) >= attendees
  )
  .map((venue) => {
    const { featureRow, matches, capacity, coverage } = buildVenueFeature(eventType, attendees, venue, requiredFacilities);
    const modelScore = predictLogistic(model, featureRow, venueFeatureBuilder);
    const capacityScore = capacity >= attendees ? 1 : attendees > 0 ? Math.max(0, capacity / attendees) : 0;
    const score = Math.max(0, Math.min(1, modelScore * 0.8 + (coverage * 0.15) + (capacityScore * 0.05)));
    const reasons = [
      capacity >= attendees
        ? `Capacity fits ${attendees} attendees (${capacity} seats).`
        : `Capacity is short by ${attendees - capacity} seats (${capacity} of ${attendees}).`,
      requiredFacilities.length
        ? `${matches} of ${requiredFacilities.length} requested facilities match (${Math.round(coverage * 100)}%).`
        : "No additional facilities were requested."
    ];
    return {
      venue: {
        id: venue.id,
        name: venue.name,
        category: venue.category,
        location: venue.location,
        capacity,
        facilities: splitFacilities(venue.facilities)
      },
      score: Math.round(score * 100),
      reasons,
      capacity_sufficient: capacity >= attendees,
      facility_coverage: Math.round(coverage * 100),
      model_probability: Number(modelScore.toFixed(4))
    };
  }).sort((a, b) => b.score - a.score || a.venue.name.localeCompare(b.venue.name)).slice(0, 3);
}

function roomHistoryStats(history, venueName) {
  const matches = history.filter((row) =>
    normalizeText(row.room_name) === normalizeText(venueName) && ["approved", "rejected"].includes(normalizeText(row.status))
  );
  const approved = matches.filter((row) => normalizeText(row.status) === "approved").length;
  return { approved, total: matches.length, rate: (approved + 1) / (matches.length + 2) };
}

function daysBetween(requestTimestamp, eventDate) {
  const request = new Date(requestTimestamp || Date.now());
  if (Number.isNaN(request.getTime())) return 0;
  const requestDay = request.toISOString().slice(0, 10);
  const start = new Date(`${requestDay}T00:00:00Z`);
  const end = new Date(`${eventDate}T00:00:00Z`);
  if (Number.isNaN(end.getTime())) return 0;
  return Math.max(-30, Math.min(365, Math.floor((end - start) / 86400000)));
}

export function estimateApprovalProbability(input, venue, history, {
  modelPath = APPROVAL_MODEL,
  historyPath = path.join(DATA_DIR, "booking_history.csv")
} = {}) {
  const modelPackage = loadModel(modelPath);
  const historyAvailable = history !== undefined || fs.existsSync(historyPath);
  const requestHistory = history ?? (historyAvailable ? readCsv(historyPath) : []);
  const model = modelPackage.model;
  const attendees = number(input.expected_attendees);
  const capacity = number(venue?.capacity);
  const requiredFacilities = splitFacilities(input.required_facilities);
  const availableFacilities = splitFacilities(venue?.facilities);
  const matchedCount = requiredFacilities.filter((facility) => facilitiesMatch([facility], availableFacilities)).length;
  const facilityScore = requiredFacilities.length ? matchedCount / requiredFacilities.length : 1;
  const dayCount = daysBetween(input.request_timestamp, input.event_date);
  const roomHistory = roomHistoryStats(requestHistory, venue?.name || input.room_name || "");
  const slot = normalizeText(input.time_slot);
  const featureRow = {
    capacity_ratio: capacity ? attendees / capacity : 0,
    facility_match_score: facilityScore,
    days_in_advance: dayCount,
    room_approval_rate: roomHistory.rate,
    full_day: Number(slot.includes("full day")),
    room_name: venue?.name || input.room_name || "unknown",
    room_category: venue?.category || "unknown",
    event_type: classifyEventType(`${input.event_name || ""} ${input.purpose || ""}`, input.event_type),
    time_slot: slot.includes("morning") ? "morning" : slot.includes("afternoon") ? "afternoon" : slot.includes("full day") ? "full day" : slot.includes("evening") ? "evening" : "custom",
    batch: input.batch || ""
  };

  let ruleProbability = 0.58;
  const factors = [];
  if (venue && capacity > 0) {
    const ratio = attendees / capacity;
    if (ratio > 1) {
      ruleProbability -= 0.48;
      factors.push({ impact: "negative", detail: `Attendance exceeds room capacity by ${attendees - capacity}.` });
    } else if (ratio <= 0.7) {
      ruleProbability += 0.12;
      factors.push({ impact: "positive", detail: `Room has comfortable capacity headroom (${Math.round((1 - ratio) * 100)}%).` });
    } else if (ratio <= 0.9) {
      ruleProbability += 0.07;
      factors.push({ impact: "positive", detail: `Attendance fits with ${capacity - attendees} seats remaining.` });
    } else {
      ruleProbability += 0.02;
      factors.push({ impact: "neutral", detail: "Attendance is within the room limit, with little spare capacity." });
    }
  } else {
    factors.push({ impact: "neutral", detail: "Choose a venue to assess capacity and room history." });
  }

  if (requiredFacilities.length) {
    ruleProbability += facilityScore * 0.12 - (1 - facilityScore) * 0.12;
    factors.push({
      impact: facilityScore === 1 ? "positive" : facilityScore > 0 ? "neutral" : "negative",
      detail: `${matchedCount} of ${requiredFacilities.length} requested facilities are available.`
    });
  } else {
    factors.push({ impact: "neutral", detail: "No additional facility requirements to verify." });
  }

  if (dayCount >= 14) {
    ruleProbability += 0.08;
    factors.push({ impact: "positive", detail: `Request is ${dayCount} days in advance.` });
  } else if (dayCount >= 7) {
    ruleProbability += 0.05;
    factors.push({ impact: "positive", detail: `Request is ${dayCount} days in advance.` });
  } else if (dayCount > 0) {
    ruleProbability += 0.02;
    factors.push({ impact: "neutral", detail: `Request is ${dayCount} days in advance.` });
  } else {
    ruleProbability -= 0.08;
    factors.push({ impact: "negative", detail: "The event date is not in the future." });
  }

  ruleProbability += (roomHistory.rate - 0.5) * 0.2;
  factors.push(roomHistory.total
    ? {
      impact: roomHistory.rate >= 0.6 ? "positive" : "negative",
      detail: `${roomHistory.approved} of ${roomHistory.total} resolved requests for this room were approved.`
    }
    : { impact: "neutral", detail: "No resolved requests for this room are in the supplied history." });
  if (featureRow.full_day) {
    ruleProbability -= 0.03;
    factors.push({ impact: "neutral", detail: "Full-day requests may need additional schedule coordination." });
  }
  if (input.schedule_conflict) {
    ruleProbability = Math.min(ruleProbability, 0.02);
    factors.unshift({ impact: "negative", detail: "This venue already has an approved booking during the selected time." });
  }

  ruleProbability = Math.max(0.02, Math.min(0.98, ruleProbability));
  const modelProbability = model
    ? predictLogistic(model, featureRow, approvalFeatureBuilder)
    : (modelPackage.classCounts.approved + 1) / (modelPackage.sampleCount + 2);
  const modelWeight = model
    ? Math.min(0.2, 0.2 * (Math.min(modelPackage.classCounts.approved, modelPackage.classCounts.rejected) / 5))
    : 0;
  const probability = input.schedule_conflict
    ? 0.02
    : ruleProbability * (1 - modelWeight) + modelProbability * modelWeight;
  const label = probability >= 0.65 ? "Likely to be Approved" : probability >= 0.4 ? "Uncertain" : "Less Likely to be Approved";

  return {
    probability: Number(probability.toFixed(4)),
    label,
    top_factors: factors.slice(0, 5),
    confidence: modelPackage.sampleCount < 20 ? "low" : modelPackage.sampleCount < 60 ? "moderate" : "higher",
    method: model ? "rules-primary, logistic-regression-secondary" : "rules-primary",
    rule_probability: Number(ruleProbability.toFixed(4)),
    model_probability: Number(modelProbability.toFixed(4)),
    model_weight: Number(modelWeight.toFixed(3)),
    schedule_conflict: Boolean(input.schedule_conflict),
    history_available: historyAvailable,
    training_records: modelPackage.sampleCount,
    training_warning: modelPackage.warning || (historyAvailable ? "" : "Workbook booking history is unavailable; approval estimates use rules only.")
  };
}

export function getHistoricalMLInsights({
  historyPath = path.join(DATA_DIR, "booking_history.csv"),
  roomsPath = path.join(DATA_DIR, "rooms.csv")
} = {}) {
  const historyAvailable = fs.existsSync(historyPath);
  const roomsAvailable = fs.existsSync(roomsPath);
  const history = historyAvailable ? readCsv(historyPath) : [];
  const rooms = roomsAvailable ? readCsv(roomsPath) : [];
  const counts = { approved: 0, rejected: 0, pending: 0 };
  const monthly = new Map();

  for (const request of history) {
    const status = normalizeText(request.status);
    if (Object.hasOwn(counts, status)) counts[status] += 1;
    const month = String(request.request_timestamp || request.event_date).slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const trend = monthly.get(month) || { month, requests: 0, approved: 0, rejected: 0, pending: 0 };
    trend.requests += 1;
    if (Object.hasOwn(trend, status)) trend[status] += 1;
    monthly.set(month, trend);
  }

  const resolved = counts.approved + counts.rejected;
  return {
    source: "Workbook booking history",
    history_available: historyAvailable,
    rooms_available: roomsAvailable,
    source_rows: history.length,
    approved: counts.approved,
    rejected: counts.rejected,
    pending: counts.pending,
    approval_rate: resolved ? Number((counts.approved / resolved).toFixed(4)) : null,
    resolved_examples: resolved,
    high_demand_rooms: rooms.map((room) => ({
      name: room.name,
      requests: number(room.total_bookings),
      approved: number(room.approved_bookings)
    })).sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name)),
    approval_trends: [...monthly.values()].sort((a, b) => a.month.localeCompare(b.month)),
    caveat: !historyAvailable
      ? "Workbook booking history is unavailable; historical insights are not shown."
      : !roomsAvailable
        ? "Room history is unavailable; venue demand totals are not shown."
        : resolved < 20
          ? "Trend percentages are descriptive only; the workbook contains fewer than 20 resolved decisions."
          : ""
  };
}
