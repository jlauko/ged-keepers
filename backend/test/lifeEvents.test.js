// Pure rules for residences and marriages entered in the app (lib/lifeEvents.js).
// Invented people only: the repository is public.
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../lib/lifeEvents");

const wed = (name, year, place = null) => ({ type: "Marriage", label: `Married ${name}`, startYear: year, location: place });
const data = () => ({
  individuals: {
    a: { name: "Al Stone", residences: [{ date: "1920", place: "Erie, Pennsylvania" }, { date: "1940", place: "Utica, New York" }] },
    b: { name: "Bea Hill", residences: [] },
    c: { name: "Cy Reed", residences: [] },
  },
  personalEvents: {
    a: { name: "Al Stone", events: [wed("Bea Hill", 1921, "Erie"), wed("Dot Lane", 1935)] },
    b: { name: "Bea Hill", events: [wed("Al Stone", 1921, "Erie")] },
  },
});
const marriage = (extra = {}) => ({ editId: "m1", type: "addMarriage", personId: "a", after: { spouseId: "b", date: "5 JUN 1922", place: "Buffalo" }, payload: {}, baseValue: null, ...extra });
const home = (date, place = "Albany, New York") => ({ editId: "r1", type: "addResidence", personId: "a", after: { date, place, address: null }, payload: {} });
const marriagesOf = (d, id) => d.personalEvents[id].events.filter((e) => e.type === "Marriage").map((e) => `${e.startYear} ${e.label}`);

test("dates need a year; residences need a place", () => {
  assert.equal(L.validateResidence({ date: "abt 1920", place: "Erie" }).value.date, "ABOUT 1920");
  assert.equal(L.validateResidence({ date: "5 jun 1921", place: " Erie " }).value.place, "Erie");
  assert.equal(L.validateResidence({ date: "", place: "Erie" }).ok, false);
  assert.equal(L.validateResidence({ date: "June", place: "Erie" }).ok, false);
  assert.equal(L.validateResidence({ date: "1920", place: "" }).ok, false);
  assert.equal(L.validateMarriage({ date: "1920" }).ok, true);
  const free = L.validateResidence({ date: "1920-1925", place: "Erie" });
  assert.equal(free.ok, false, "a year run into other text is not readable");
  const phrase = L.validateMarriage({ date: "summer of 1920" });
  assert.equal(phrase.ok, true);
  assert.equal(phrase.warnings.length, 1);
});

test("a residence goes into the list in time order, and applying twice changes nothing", () => {
  const d = data();
  const rows = [home("1930")];
  L.applyLifeEvents(d, rows, ["a"]);
  L.applyLifeEvents(d, rows, ["a"]);
  assert.deepEqual(d.individuals.a.residences.map((r) => r.date), ["1920", "1930", "1940"]);
  assert.equal(d.personalEvents.a.events.filter((e) => e.type === "Residence").length, 1);
});

test("a marriage entry stands in for that couple's events only, and undo brings them back", () => {
  const d = data();
  const row = marriage();
  L.applyLifeEvents(d, [row], ["a", "b"]);
  L.applyLifeEvents(d, [row], ["a", "b"]);
  assert.deepEqual(marriagesOf(d, "a"), ["1922 Married Bea Hill", "1935 Married Dot Lane"]);
  assert.deepEqual(marriagesOf(d, "b"), ["1922 Married Al Stone"]);
  L.applyLifeEvents(d, [], ["a", "b"], { restore: [row] });
  assert.deepEqual(marriagesOf(d, "a"), ["1921 Married Bea Hill", "1935 Married Dot Lane"]);
  assert.deepEqual(marriagesOf(d, "b"), ["1921 Married Al Stone"]);
});

test("another wedding in the same year is never taken for this couple's", () => {
  const d = data();
  d.personalEvents.a.events = [wed("Dot Lane", 1935)];
  d.personalEvents.b.events = [wed("Cy Reed", 1935)];
  L.applyLifeEvents(d, [marriage()], ["a", "b"]);
  assert.deepEqual(marriagesOf(d, "a"), ["1922 Married Bea Hill", "1935 Married Dot Lane"]);
  assert.deepEqual(marriagesOf(d, "b"), ["1922 Married Al Stone", "1935 Married Cy Reed"]);
});

test("a renamed spouse's event is still recognised through its twin", () => {
  const found = L.coupleEvents([wed("Bea Oldname", 1921, "Erie")], [wed("Al Stone", 1921, "Erie")], "Al Stone", "Bea Hill");
  assert.equal(found.length, 1);
});

test("import: confirmed, re-applied or in conflict", () => {
  const parsed = (marriages, events = []) => ({
    individuals: { a: { name: "Al Stone" }, b: { name: "Bea Hill" } },
    families: { f: { id: "f", husb: "a", wife: "b", children: [], marriages } },
    personalEvents: { a: { events } },
  });
  const outcome = (row, p) => L.planLifeEvents([row], p)[0].outcome;
  const base = { date: "1921", year: 1921, place: "Erie" };

  assert.equal(outcome(marriage(), parsed(undefined)), "reapply", "Ancestry still has nothing");
  assert.equal(outcome(marriage({ baseValue: base }), parsed([{ date: "1921", place: "Erie" }])), "reapply", "still the old value");
  assert.equal(outcome(marriage(), parsed([{ date: "5 JUN 1922", place: "Buffalo" }])), "confirmed");
  assert.equal(outcome(marriage({ after: { spouseId: "b", date: "1922", place: null } }), parsed([{ date: "9 MAY 1922", place: "Troy" }])), "confirmed", "Ancestry is more precise");
  assert.equal(outcome(marriage(), parsed([{ date: "1930", place: "Troy" }])), "conflict");
  assert.equal(outcome(marriage({ after: { spouseId: "gone", date: "1922" } }), parsed()), "conflict");

  const res = (year, place) => ({ type: "Residence", startYear: year, location: place });
  assert.equal(outcome(home("1930"), parsed(undefined, [res(1930, "Albany, Albany, New York, USA")])), "confirmed");
  assert.equal(outcome(home("1930"), parsed(undefined, [res(1940, "Albany, New York")])), "reapply");
});

test("ids matched by the import are followed", () => {
  const row = marriage({ after: { spouseId: "@S1@", date: "1922" } });
  const [p] = L.planLifeEvents([row], { individuals: { a: {}, n: {} }, families: {} }, { "@S1@": "n" });
  assert.equal(p.row.after.spouseId, "n");
  assert.equal(p.outcome, "reapply");
  assert.equal(row.after.spouseId, "@S1@", "the stored row is not touched while planning");
});
