// Residences and marriages entered inside the app. Pure (no database) so it can
// be unit-tested (test/lifeEvents.test.js); Mongo work is in lib/lifeEventOps.js.
//
// Like added people, these are an *overlay* on Ancestry's data: one TreeEdit row
// each, laid over the live tree and over every GEDCOM import.
//   addResidence  personId, after = { date, place, address }
//   addMarriage   personId, after = { spouseId, spouseName, date, place }
//                 baseValue = what Ancestry had for that couple ({ date, year, place } or null)
// A residence is only ever added. A marriage entry *stands in for* whatever
// marriage events the couple had (that is how a wrong date is corrected); the
// events it hides are kept in row.payload.replaced so Undo can put them back.
const { normalizeGedcomDate, extractYear } = require("../gedcomImport");
const { canonical } = require("./treeEdits");

const LIFE_TYPES = ["addResidence", "addMarriage"];
const MAX_TEXT = 300;
const COLORS = { Residence: "gray", Marriage: "lightgreen" };
const isLifeRow = (e) => !!e && LIFE_TYPES.includes(e.type);

const tidy = (v) => (v === null || v === undefined ? "" : String(v).trim().replace(/\s+/g, " "));

function checkDate(raw, errors, warnings) {
  const text = tidy(raw);
  if (!text) {
    errors.push({ field: "date", error: "Enter a date (a year is enough)." });
    return null;
  }
  const value = normalizeGedcomDate(text);
  if (text.length > MAX_TEXT || extractYear(value.replace(/[()]/g, " ")) === null) {
    errors.push({ field: "date", error: "The date needs a four-digit year, e.g. 1921, JUN 1921 or 5 JUN 1921." });
    return null;
  }
  if (value.startsWith("(")) warnings.push({ field: "date", warning: "Not a standard GEDCOM date; it is stored as free text." });
  return value;
}

function checkText(field, raw, errors) {
  const text = tidy(raw);
  if (text.length > MAX_TEXT) errors.push({ field, error: `Longer than ${MAX_TEXT} characters.` });
  return text || null;
}

// -> { ok, value: { date, place, address }, errors, warnings }
function validateResidence(input) {
  const errors = [];
  const warnings = [];
  const date = checkDate(input && input.date, errors, warnings);
  const place = checkText("place", input && input.place, errors);
  const address = checkText("address", input && input.address, errors);
  if (!place) errors.push({ field: "place", error: "Enter the place." });
  return { ok: !errors.length, value: { date, place, address }, errors, warnings };
}

// -> { ok, value: { date, place }, errors, warnings }
function validateMarriage(input) {
  const errors = [];
  const warnings = [];
  const date = checkDate(input && input.date, errors, warnings);
  const place = checkText("place", input && input.place, errors);
  return { ok: !errors.length, value: { date, place }, errors, warnings };
}

// The year of a stored date, including "(...)" free-text dates.
const yearOf = (date) => extractYear(String(date || "").replace(/[()]/g, " "));

const plainName = (s) =>
  String(s || "")
    .toLowerCase().replace(/[.,'"()/]/g, " ").replace(/\b(jr|sr|ii|iii|iv)\b/g, " ").replace(/\s+/g, " ").trim();
const placeKey = (s) => canonical("birthplace", s);
const townKey = (s) => placeKey(s).split(",")[0].trim();

const marriageEvents = (events) => (events || []).filter((e) => e && e.type === "Marriage");
const sameEvent = (a, b) =>
  a.type === b.type && a.startYear === b.startYear && (a.label || "") === (b.label || "") && (a.location || "") === (b.location || "");

const names = (event, name) => !!name && plainName(String(event.label || "").replace(/^Married\s+/, "")) === plainName(name);

// Which of a's imported Marriage events are about spouse b: one naming b, or one
// whose twin on b's side (same year and place) names a, which survives a renamed
// spouse. Two unrelated weddings in the same year are never taken for one.
function coupleEvents(aEvents, bEvents, aName, bName) {
  const theirs = marriageEvents(bEvents).filter((e) => !e.app && names(e, aName));
  return marriageEvents(aEvents).filter(
    (e) => !e.app && (names(e, bName) || theirs.some((o) => o.startYear === e.startYear && (o.location || "") === (e.location || "")))
  );
}

const sortEvents = (events) =>
  events
    .map((e, i) => [e, i])
    .sort((x, y) => (x[0].startYear || 0) - (y[0].startYear || 0) || x[1] - y[1])
    .map((x) => x[0]);

const residenceRecord = (row) => ({ date: row.after.date, place: row.after.place, address: row.after.address || null, app: row.editId });

// Where a new residence goes: before the first later-dated record, so the list stays in time order.
function insertResidence(list, record) {
  const year = yearOf(record.date);
  const at = list.findIndex((r) => {
    const y = yearOf(r.date);
    return y !== null && y > year;
  });
  if (at === -1) list.push(record);
  else list.splice(at, 0, record);
}

// Brings the given people in step with the open rows. Mutates `data`
// ({ individuals, personalEvents }) and each row's payload.replaced.
//   rows      every OPEN residence / marriage row that touches these people
//   restore   rows being taken back, whose hidden events must come back
//   fresh     the data is a new import: forget what was hidden from the old one
// Idempotent: everything the app added earlier is stripped first.
function applyLifeEvents(data, rows, personIds, { restore = [], fresh = false } = {}) {
  const people = (personIds || []).filter((id) => data.individuals[id]);
  data.personalEvents = data.personalEvents || {};
  if (fresh) for (const row of rows) row.payload = { ...(row.payload || {}), replaced: {} };
  const eventsOf = (id) => {
    const pe = data.personalEvents[id] || (data.personalEvents[id] = { name: data.individuals[id].name || "", events: [] });
    pe.events = pe.events || [];
    return pe;
  };

  for (const id of people) {
    const ind = data.individuals[id];
    ind.residences = (ind.residences || []).filter((r) => !r.app);
    const pe = eventsOf(id);
    pe.events = pe.events.filter((e) => !e.app);
    // put back what an earlier pass (or a row being undone) had hidden
    for (const row of [...rows, ...restore]) {
      const hidden = (row.payload && row.payload.replaced && row.payload.replaced[id]) || [];
      for (const e of hidden) if (!pe.events.some((x) => sameEvent(x, e))) pe.events.push(e);
    }
  }

  // hide first (against the untouched events), then add
  for (const row of rows) {
    if (row.type !== "addMarriage") continue;
    const a = row.personId;
    const b = row.after.spouseId;
    if (!data.individuals[a] || !data.individuals[b]) continue;
    const replaced = { ...((row.payload && row.payload.replaced) || {}) };
    const evA = eventsOf(a).events;
    const evB = eventsOf(b).events;
    for (const [id, mine, theirs, other] of [[a, evA, evB, b], [b, evB, evA, a]]) {
      if (!people.includes(id)) continue;
      replaced[id] = coupleEvents(mine, theirs, data.individuals[id].name, data.individuals[other].name);
    }
    for (const id of [a, b]) {
      if (people.includes(id)) eventsOf(id).events = eventsOf(id).events.filter((e) => !(replaced[id] || []).includes(e));
    }
    row.payload = { ...(row.payload || {}), replaced };
  }

  for (const row of rows) {
    const year = yearOf(row.after.date);
    if (row.type === "addResidence") {
      if (!people.includes(row.personId)) continue;
      insertResidence(data.individuals[row.personId].residences, residenceRecord(row));
      eventsOf(row.personId).events.push({
        type: "Residence", label: row.after.place, startYear: year, endYear: year, location: row.after.place, level: 1, color: COLORS.Residence, app: row.editId,
      });
    } else if (row.type === "addMarriage") {
      const a = row.personId;
      const b = row.after.spouseId;
      if (!data.individuals[a] || !data.individuals[b]) continue;
      for (const [id, other] of [[a, b], [b, a]]) {
        if (!people.includes(id)) continue;
        eventsOf(id).events.push({
          type: "Marriage", label: `Married ${data.individuals[other].name || "Unknown"}`, startYear: year, endYear: year,
          location: row.after.place || null, level: 1, color: COLORS.Marriage, app: row.editId,
        });
      }
    }
  }

  for (const id of people) eventsOf(id).events = sortEvents(eventsOf(id).events);
  return data;
}

const rowPeople = (row) => (row.type === "addMarriage" ? [row.personId, row.after.spouseId] : [row.personId]);

// ---- reconciliation with a fresh GEDCOM import (data not yet overlaid) ----

// Ancestry's record of the couple's marriage: the last MARR of their family
// (the importer's rule), else the year from the events. -> { date, year, place } | null
function importedMarriage(parsed, a, b) {
  let found = null;
  for (const f of Object.values(parsed.families || {})) {
    if (f.synthetic) continue;
    if (!((f.husb === a && f.wife === b) || (f.husb === b && f.wife === a))) continue;
    const m = (f.marriages || []).filter((x) => x.date).pop();
    if (m) found = { date: m.date, year: yearOf(m.date), place: m.place || null };
  }
  if (found) return found;
  const pe = parsed.personalEvents || {};
  const nameOf = (id) => ((parsed.individuals || {})[id] || {}).name;
  const events = coupleEvents((pe[a] || {}).events, (pe[b] || {}).events, nameOf(a), nameOf(b));
  const e = events[events.length - 1];
  return e ? { date: null, year: e.startYear, place: e.location || null } : null;
}

// Does Ancestry's marriage say what the app's entry says? A year-only entry is
// satisfied by any date in that year, and an entry without a place by any place.
function marriageMatches(after, imported) {
  if (!imported) return false;
  if (after.place && placeKey(after.place) !== placeKey(imported.place)) return false;
  if (/^\d{4}$/.test(after.date)) return imported.year === yearOf(after.date);
  return !!imported.date && canonical("birthdate", imported.date) === canonical("birthdate", after.date);
}

// Is Ancestry still saying what it said when the entry was made?
function marriageUnchanged(base, imported) {
  if (!base || !imported) return !base && !imported;
  return base.year === imported.year && placeKey(base.place) === placeKey(imported.place);
}

function residenceMatches(after, events) {
  const year = yearOf(after.date);
  return (events || []).some(
    (e) => e.type === "Residence" && !e.app && e.startYear === year && townKey(e.location) === townKey(after.place)
  );
}

// rows: open life rows; map: { syntheticId: ancestryId } for people this import
// has just matched. -> [{ row, outcome: "confirmed"|"reapply"|"conflict", reason?, importedValue? }]
// `row` comes back with the ids already translated.
function planLifeEvents(rows, parsed, map = {}, carried = new Set()) {
  const idOf = (id) => map[id] || id;
  const exists = (id) => !!((parsed.individuals || {})[id] || carried.has(id));
  return rows.map((original) => {
    const row = { ...original, personId: idOf(original.personId), after: { ...original.after } };
    if (row.type === "addMarriage") row.after.spouseId = idOf(row.after.spouseId);
    if (!rowPeople(row).every(exists)) return { row, outcome: "conflict", reason: "not-in-import", importedValue: null };
    if (row.type === "addResidence") {
      const events = ((parsed.personalEvents || {})[row.personId] || {}).events;
      return { row, outcome: residenceMatches(row.after, events) ? "confirmed" : "reapply" };
    }
    const imported = importedMarriage(parsed, row.personId, row.after.spouseId);
    if (marriageMatches(row.after, imported)) return { row, outcome: "confirmed", importedValue: imported };
    // "reapplyMine" moved baseValue to Ancestry's new value, so it reads as unchanged here
    if (marriageUnchanged(row.baseValue, imported)) return { row, outcome: "reapply", importedValue: imported };
    return { row, outcome: "conflict", reason: "ancestry-changed", importedValue: imported };
  });
}

const describeMarriage = (m) => (m ? [m.date || m.year, m.place].filter(Boolean).join(", ") : "");
const describeEntry = (row) =>
  row.type === "addResidence"
    ? [row.after.date, row.after.address, row.after.place].filter(Boolean).join(", ")
    : `${row.after.spouseName || row.after.spouseId}: ${[row.after.date, row.after.place].filter(Boolean).join(", ")}`;

module.exports = {
  LIFE_TYPES,
  isLifeRow,
  validateResidence,
  validateMarriage,
  coupleEvents,
  applyLifeEvents,
  rowPeople,
  importedMarriage,
  marriageMatches,
  planLifeEvents,
  describeMarriage,
  describeEntry,
  yearOf,
  townKey,
};
