const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const H = require("../../docs/historyEvents.js");

const ev = (label, startYear, endYear, importance) => ({ label, startYear, endYear, importance });
const measure = (s) => s.length * 6;

test("only major events show when zoomed far out; more as you zoom in", () => {
    const events = [ev("Great Depression", 1929, 1939, 1), ev("New Deal", 1933, 1939, 2), ev("Dust Bowl", 1930, 1936, 3)];
    const far = H.layout(events, { pxPerYear: 0.5, measure }).map((p) => p.event.label);
    assert.deepStrictEqual(far, ["Great Depression"]);
    const mid = H.layout(events, { pxPerYear: 1.5, measure }).map((p) => p.event.label).sort();
    assert.deepStrictEqual(mid, ["Great Depression", "New Deal"]);
    const near = H.layout(events, { pxPerYear: 4, measure, maxLanes: 3 }).map((p) => p.event.label).sort();
    assert.deepStrictEqual(near, ["Dust Bowl", "Great Depression", "New Deal"]);
});

test("overlapping events go in different lanes and nothing in a lane overlaps", () => {
    const events = [ev("World War I", 1914, 1918, 1), ev("Russian Revolution", 1917, 1923, 2), ev("Influenza pandemic", 1918, 1919, 1)];
    const placed = H.layout(events, { pxPerYear: 6, measure, maxLanes: 3 });
    assert.strictEqual(placed.length, 3);
    const lanes = new Set(placed.map((p) => p.lane));
    assert.strictEqual(lanes.size, 3, "three overlapping events need three lanes");
});

test("an event that cannot fit in the available lanes is dropped, lower importance first", () => {
    const events = [ev("A", 1950, 1960, 1), ev("B", 1950, 1960, 2), ev("C", 1950, 1960, 3)];
    const placed = H.layout(events, { pxPerYear: 5, measure, maxLanes: 2 }).map((p) => p.event.label).sort();
    assert.deepStrictEqual(placed, ["A", "B"]);
});

test("a major event takes one extra lane rather than disappear; minor ones do not", () => {
    const majors = ["A", "B", "C", "D"].map((n) => ev(n, 1950, 1960, 1));
    assert.strictEqual(H.layout(majors, { pxPerYear: 5, measure, maxLanes: 3 }).length, 4);
    const minors = ["A", "B", "C", "D"].map((n) => ev(n, 1950, 1960, 2));
    assert.strictEqual(H.layout(minors, { pxPerYear: 5, measure, maxLanes: 3 }).length, 3);
});

test("the strip uses an event's short name when it has one", () => {
    const long = { label: "A very long official name for something that happened", startYear: 1950, endYear: 1950, importance: 2 };
    const other = ev("Another", 1930, 1930, 2);
    const opts = { pxPerYear: 3, measure, maxLanes: 1 };
    assert.strictEqual(H.layout([long, other], opts).length, 1, "the long label crowds the neighbour out");
    assert.strictEqual(H.layout([Object.assign({}, long, { short: "Short" }), other], opts).length, 2, "the short name leaves room for both");
});

test("a point event keeps room for its label, so a neighbour is pushed to another lane", () => {
    const events = [ev("September 11 attacks", 2001, 2001, 1), ev("War in Afghanistan", 2001, 2021, 2)];
    const placed = H.layout(events, { pxPerYear: 3, measure, maxLanes: 3 });
    assert.strictEqual(placed.length, 2);
    assert.notStrictEqual(placed[0].lane, placed[1].lane);
});

test("placement does not depend on where you have panned to (stable lanes)", () => {
    const events = [ev("World War II", 1939, 1945, 1), ev("Korean War", 1950, 1953, 2)];
    const a = H.layout(events, { pxPerYear: 2, measure });
    const b = H.layout(events, { pxPerYear: 2, measure });
    assert.deepStrictEqual(a.map((p) => [p.event.label, p.lane]), b.map((p) => [p.event.label, p.lane]));
});

test("bad input is ignored", () => {
    assert.deepStrictEqual(H.layout(null, { pxPerYear: 3 }), []);
    assert.deepStrictEqual(H.layout([{ label: "x" }, null, ev("ok", 1900, 1901, 1)], { pxPerYear: 3, measure }).map((p) => p.event.label), ["ok"]);
});

test("the shipped events file is well formed and covers the family's big moments", () => {
    const file = path.join(__dirname, "..", "users", "lauko", "GED", "HistoricalEvents.json");
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const seen = new Set();
    for (const e of data) {
        assert.ok(e.label && !seen.has(e.label), "unique label: " + e.label);
        seen.add(e.label);
        assert.ok(Number.isInteger(e.startYear) && Number.isInteger(e.endYear) && e.endYear >= e.startYear, "years: " + e.label);
        assert.ok([1, 2, 3].includes(e.importance), "importance: " + e.label);
        assert.ok(H.COLORS[e.category], "known category: " + e.label + " (" + e.category + ")");
    }
    for (const want of ["World War I", "World War II", "Great Depression", "September 11 attacks", "American Civil War", "Wright brothers' first powered flight"]) {
        const e = data.find((x) => x.label === want);
        assert.ok(e, "missing " + want);
        assert.strictEqual(e.importance, 1, want + " should be a major event");
    }
});

test("a lifetime comes from the birth and death years", () => {
    assert.deepStrictEqual(H.lifeFrom({ birthdate: "6 AUG 1882", deathdate: "30 JUL 1953" }, 2026), { birth: 1882, end: 1953, status: "died", approx: false, approxEnd: false });
    assert.strictEqual(H.lifeFrom({ birthdate: "8 JUN 1878", deathdate: "(Abt. 1968)" }, 2026).approxEnd, true);
    assert.strictEqual(H.lifeFrom({ birthdate: "ABOUT 1830", deathdate: "AFTER 1890" }, 2026).approx, true);
    assert.strictEqual(H.lifeFrom({ birthdate: "1960" }, 2026).status, "living");
    assert.deepStrictEqual(H.lifeFrom({ birthdate: "1800" }, 2026), { birth: 1800, end: 1870, status: "unknown", approx: false, approxEnd: false });
    assert.strictEqual(H.lifeFrom({ birthdate: "1950", deathdate: "DECEASED" }, 2026).status, "unknown", "a death with no year is not 'living'");
    assert.strictEqual(H.lifeFrom({ birthdate: "" }, 2026), null);
    assert.strictEqual(H.lifeFrom(undefined, 2026), null);
});

test("ages are given for events inside a life only", () => {
    const life = { birth: 1882, end: 1953, status: "died", approx: false };
    assert.strictEqual(H.ageNote(ev("WWI", 1914, 1918, 1), life), "age 32\u201336");
    assert.strictEqual(H.ageNote(ev("Wright", 1903, 1903, 1), life), "age 21");
    assert.strictEqual(H.ageNote(ev("Famine", 1845, 1852, 1), life), null);
    assert.strictEqual(H.ageNote(ev("Italian emigration", 1880, 1914, 2), life), "to age 32");
    assert.strictEqual(H.ageNote(ev("Korea", 1950, 1960, 2), life), "age 68\u201371", "stops at death");
    assert.strictEqual(H.ageNote(ev("Moon", 1969, 1969, 2), life), null);
    assert.strictEqual(H.ageNote(ev("Wright", 1903, 1903, 1), Object.assign({}, life, { approx: true })), "age ~21");
});

test("with a person pinned, their years get more detail and the rest keeps only major events", () => {
    const life = { birth: 1900, end: 1960, status: "died", approx: false };
    const events = [ev("Inside minor", 1930, 1930, 2), ev("Inside major", 1940, 1945, 1), ev("Outside minor", 1800, 1800, 2), ev("Outside major", 1700, 1710, 1)];
    const placed = H.layout(events, { pxPerYear: 0.5, measure, life, maxLanes: 4 });
    const names = placed.map((p) => p.event.label).sort();
    assert.deepStrictEqual(names, ["Inside major", "Inside minor", "Outside major"]);
    const inside = placed.find((p) => p.event.label === "Inside major");
    assert.strictEqual(inside.inLife, true);
    assert.strictEqual(inside.text, "Inside major \u00b7 age 40\u201345");
    assert.strictEqual(placed.find((p) => p.event.label === "Outside major").inLife, false);
});

test("events inside the life take lanes before major events outside it", () => {
    const life = { birth: 1950, end: 1960, status: "died", approx: false };
    const placed = H.layout([ev("Outside major", 1940, 1949, 1), ev("Inside", 1950, 1955, 2)], { pxPerYear: 2.5, measure, life, maxLanes: 1 });
    assert.strictEqual(placed[0].event.label, "Inside");
    assert.strictEqual(placed[0].lane, 0);
});

test("a life bar carries birth, marriage, children, arrival and death in time order", () => {
    const life = { birth: 1884, end: 1965, status: "died", approx: false };
    const own = [
        { type: "ChildBirth", label: "Child: B", startYear: 1909 }, { type: "Residence", label: "x", startYear: 1910 },
        { type: "Marriage", label: "Married A", startYear: 1904 }, { type: "ChildBirth", label: "Child: A", startYear: 1905 },
        { type: "Immigration", label: "Immigration", startYear: 1900 }, { type: "Arrival", label: "Arrival", startYear: 1900 },
        { type: "ChildBirth", label: "Child: late", startYear: 1990 }, { type: "Birth", label: "Born: here", startYear: 1884 },
    ];
    const m = H.milestonesFor(own, life);
    assert.deepStrictEqual(m.map((x) => x.type + " " + x.year), ["Birth 1884", "Arrival 1900", "Marriage 1904", "ChildBirth 1905", "ChildBirth 1909", "Death 1965"]);
    assert.strictEqual(m[0].label, "Born: here");
    assert.strictEqual(m[m.length - 1].label, "Died");
});

test("a living person has no death mark, even if a stray death event exists", () => {
    const life = { birth: 1960, end: 2026, status: "living", approx: false };
    assert.deepStrictEqual(H.milestonesFor([{ type: "Death", label: "Died", startYear: 2000 }], life).map((x) => x.type), ["Birth"]);
    assert.deepStrictEqual(H.milestonesFor([], null), []);
});

test("icons never overlap, stay near their year and keep their order", () => {
    const centres = H.spread([100, 101, 101, 300], 40, 20, 600);
    assert.strictEqual(centres[3], 300, "an uncrowded icon sits exactly on its year");
    const crowd = centres.slice(0, 3);
    assert.ok(crowd[1] - crowd[0] >= 40 && crowd[2] - crowd[1] >= 40);
    assert.ok(Math.abs((crowd[0] + crowd[1] + crowd[2]) / 3 - 100.67) < 0.01, "a crowd fans out around its middle");
    const many = H.spread(Array.from({ length: 12 }, (_, i) => 200 + i * 3), 40, 20, 900);
    for (let i = 1; i < many.length; i++) assert.ok(many[i] - many[i - 1] >= 39.999);
});

test("icons are pushed back inside the edges, and merged groups do not collide", () => {
    const left = H.spread([0, 5, 90], 40, 20, 600);
    assert.deepStrictEqual(left, [20, 60, 100]);
    const right = H.spread([590, 600], 40, 20, 600);
    assert.deepStrictEqual(right, [560, 600]);
    assert.deepStrictEqual(H.spread([], 40, 0, 100), []);
});

test("children come from the family records, so edited and added children show", () => {
    const life = { birth: 1926, end: 2002, status: "died", approx: false };
    const people = {
        a: { name: "A", birthdate: "23 NOV 1952" }, b: { name: "B", birthdate: "1958" }, c: { name: "C", birthdate: "(abt. 1960)" },
        d: { name: "D", birthdate: null }, e: { name: "E", birthdate: "1920" }, f: { name: "F", birthdate: "2003" },
    };
    const kids = H.childMilestones(["a", "b", "c", "d", "e", "f", "gone"], people, life);
    assert.deepStrictEqual(kids.events.map((k) => k.startYear), [1952, 1958, 1960, 2003], "a child born the year after the death counts");
    assert.deepStrictEqual(kids.undated, ["D"]);
    assert.deepStrictEqual(kids.outside, ["E (1920)"]);
    const stale = [{ type: "ChildBirth", label: "Child: A", startYear: 1952 }, { type: "Marriage", label: "Married X", startYear: 1950 }];
    const marks = H.milestonesFor(stale, life, kids.events);
    assert.deepStrictEqual(marks.filter((m) => m.type === "ChildBirth").map((m) => m.year), [1952, 1958, 1960, 2003], "stored child events are not doubled");
    assert.ok(marks.some((m) => m.type === "Marriage"));
});

test("two children with the same name born the same year are both shown", () => {
    const life = { birth: 1820, end: 1890, status: "died", approx: false };
    const people = { a: { name: "Rosa", birthdate: "1855" }, b: { name: "Rosa", birthdate: "1855" } };
    const marks = H.milestonesFor([], life, H.childMilestones(["a", "b"], people, life).events);
    assert.strictEqual(marks.filter((m) => m.type === "ChildBirth").length, 2);
});

const wed = (name, year, place) => ({ type: "Marriage", label: "Married " + name, startYear: year, location: place || null });

test("marriages take the couple from the family records and the date from the events", () => {
    const life = { birth: 1900, end: 1970, status: "died", approx: false };
    const people = { w1: { name: "Anna Renamed" }, w2: { name: "Bea" }, w3: { name: "Cara" } };
    const events = {
        me: { events: [wed("Anna Old", 1921, "Buffalo"), wed("Bea", 1935, "Erie"), wed("Gone Person", 1950, "Utica")] },
        w1: { events: [wed("Me", 1921, "Buffalo")] },   // renamed since the import: tied by year and place
        w2: { events: [wed("Me", 1935, "Erie")] },
    };
    // w3 was added in the app (no events); "Gone Person" is no longer linked
    const found = H.marriageMilestones("me", ["w1", "w2", "w3"], people, events, life);
    assert.deepStrictEqual(found.events.map((e) => e.startYear + " " + e.label), ["1921 Married Anna Renamed", "1935 Married Bea"]);
    assert.deepStrictEqual(found.undated, ["Cara"], "an added spouse is listed, never given another marriage's date");
    const marks = H.milestonesFor(events.me.events, life, [], found.events);
    assert.deepStrictEqual(marks.filter((m) => m.type === "Marriage").map((m) => m.year), [1921, 1935]);
});

test("two marriages in the same year and place go to the right spouses, and suffixes are ignored", () => {
    const life = { birth: 1700, end: 1780, status: "died", approx: false };
    const people = { a: { name: "John Parke Jr." }, b: { name: "Mary Allyn" }, c: { name: "Sam Poe Sr" } };
    const events = {
        me: { events: [wed("Mary Allyn", 1720), wed("John Parke", 1720), wed("Sam Poe", null)] },
        a: { events: [wed("Me", 1720)] }, b: { events: [wed("Me", 1720)] },
    };
    const found = H.marriageMilestones("me", ["a", "b", "c"], people, events, life);
    assert.deepStrictEqual(found.events.map((e) => e.label), ["Married John Parke Jr.", "Married Mary Allyn"]);
    assert.deepStrictEqual(found.undated, ["Sam Poe Sr"]);
});

test("a marriage to an unnamed partner is kept; dates outside the life are reported", () => {
    const life = { birth: 1900, end: 1950, status: "died", approx: false };
    const events = { me: { events: [wed("Unknown", 1925), wed("Zed", 1890)] }, z: { events: [wed("Me", 1890)] } };
    const found = H.marriageMilestones("me", ["z"], { z: { name: "Zed" } }, events, life);
    assert.deepStrictEqual(found.events.map((e) => e.label), ["Married Unknown"]);
    assert.deepStrictEqual(found.outside, ["Zed (1890)"]);
});

test("the town is picked out of a recorded place", () => {
    const cases = {
        "40 Maple Ave., Syracuse Ward 1, Onondaga, New York, USA": "Syracuse",
        "18 Elm Avenue, Syracuse, Onondaga, New York": "Syracuse",
        "18 Elm Ave. . Syracuse": "",
        "14 Elm Avenue": "",
        "Niagara Falls, Ward 3, Niagara County, New York, USA": "Niagara Falls",
        "Syracuse;EastSyracuse, New York, USA": "East Syracuse",
        "Ward 4, Worcester, Massachusetts": "Worcester",
        "Assembly District 7, Manhattan, New York": "Manhattan",
        "1st Ward Buffalo City, Erie, New York": "Buffalo City",
        "Sault Ste. Marie, Algoma, Ontario, Canada": "Sault Ste. Marie",
        "St. Louis, Missouri": "St. Louis",
        "McAllen, Texas": "McAllen",
        "Kingston (Town/Ville), Frontenac, Ontario": "Kingston",
        "Kingston General Hospital, Kingston, Ontario": "Kingston",
        "Railroad Board (Issued Through), Michigan": "Michigan",
        "Košice, Slovakia": "Košice",
        "": "",
    };
    for (const [place, town] of Object.entries(cases)) assert.strictEqual(H.townOf(place), town, place);
});

test("consecutive records from one town make one segment, with short forms and street-only entries folded in", () => {
    const life = { birth: 1870, end: 1940, status: "died", approx: false };
    const home = (date, place) => ({ date, place });
    const r = H.residenceSegments({
        birthplace: "Košice, Slovakia", deathplace: "Syracuse, New York",
        residences: [home("1915", "13 Elm St., Syracuse Ward 1, Onondaga"), home("1900", "40 Maple Ave., Syracuse Ward 1"),
            home("1925", "Syr, New York"), home("1930", "14 Elm Street"), home(null, "Elsewhere, New York"), home("1990", "Too Late, Ohio")],
    }, life);
    assert.deepStrictEqual(r.segments.map((s) => s.town + " " + s.first + "-" + s.last), ["Košice 1870-1870", "Syracuse 1900-1940"]);
    assert.strictEqual(r.segments[0].to, 1900, "a town lasts until the next one is recorded");
    assert.strictEqual(r.segments[1].to, 1941);
    assert.strictEqual(r.segments[1].records.length, 5);
    assert.strictEqual(r.undated, 1);
});

test("towns recorded in the same year share it, and a return to a town is a new segment", () => {
    const life = { birth: 1900, end: 1980, status: "died", approx: false };
    const r = H.residenceSegments({ residences: [
        { date: "1921", place: "Albany, New York" }, { date: "1924", place: "Troy, New York" }, { date: "1924", place: "Utica, New York" },
        { date: "1944", place: "Rome, New York" }, { date: "1951", place: "Utica, New York" }] }, life);
    assert.deepStrictEqual(r.segments.map((s) => s.town), ["Albany", "Troy", "Utica", "Rome", "Utica"]);
    assert.strictEqual(r.segments[1].from, 1924);
    assert.strictEqual(r.segments[1].to, 1924.5);
    assert.strictEqual(r.segments[2].from, 1924.5);
    assert.strictEqual(r.segments[4].to, 1952, "the recorded part of the last town ends after its last record");
    assert.deepStrictEqual(H.residenceSegments(undefined, life), { segments: [], undated: 0 });
});

test("the last residence is carried on, as an assumption, to death or to this year", () => {
    const lived = (life, residences, extra) => H.residenceSegments(Object.assign({ residences: residences }, extra), life).segments;
    const died = { birth: 1850, end: 1930, status: "died", approx: false, approxEnd: false };
    const living = { birth: 1950, end: 2026, status: "living", approx: false, approxEnd: false };
    const records = [{ date: "1870", place: "Troy, New York" }, { date: "1880", place: "Utica, New York" }];

    const segs = lived(died, records);
    assert.strictEqual(segs[1].to, 1881, "the recorded part is unchanged");
    assert.deepStrictEqual(segs[1].carried, { to: 1931, years: "assumed 1880\u20131930",
        note: "No record after 1880. Shown on to their death as an assumption." });
    assert.strictEqual(segs[0].carried, undefined, "only the last town");
    assert.strictEqual(lived(Object.assign({}, died, { approxEnd: true }), records)[1].carried.years, "assumed 1880\u2013about 1930");

    const now = lived(living, [{ date: "2019", place: "Erie, Pennsylvania" }]);
    assert.strictEqual(now[0].carried.to, 2027);
    assert.strictEqual(now[0].carried.years, "assumed 2019\u2013today");
});

test("nothing is carried on when it would say too much, or there is nothing left to cover", () => {
    const died = { birth: 1850, end: 1930, status: "died", approx: false, approxEnd: false };
    const unknown = { birth: 1750, end: 1820, status: "unknown", approx: false, approxEnd: false };
    const living = { birth: 1950, end: 2026, status: "living", approx: false, approxEnd: false };
    const carried = (life, person) => H.residenceSegments(person, life).segments.map((s) => !!s.carried);
    assert.deepStrictEqual(carried(unknown, { residences: [{ date: "1780", place: "Troy, New York" }] }), [false], "no death recorded");
    assert.deepStrictEqual(carried(died, { birthplace: "Troy, New York", residences: [] }), [false], "a birthplace alone");
    assert.deepStrictEqual(carried(died, { deathplace: "Troy, New York", residences: [{ date: "1880", place: "Troy, New York" }] }), [false], "the death record already takes it to the end");
    assert.deepStrictEqual(carried(died, { deathplace: "Rome, New York", residences: [{ date: "1880", place: "Troy, New York" }] }), [false, false], "they died elsewhere: the next town follows");
    assert.deepStrictEqual(carried(living, { residences: [{ date: "2026", place: "Erie, Pennsylvania" }] }), [false], "recorded this year");
});
