const test = require("node:test");
const assert = require("node:assert");
const C = require("../../docs/coverage.js");

// invented people
const person = (name, birthdate, deathdate) => ({ name, birthdate, deathdate: deathdate || "", deathplace: "" });
const att = (name) => ({ name, filename: name + ".pdf" });

test("a Short Bio is an attachment with exactly that name", () => {
    assert.equal(C.statusOf({ attachments: [att("Short Bio")] }), "bio");
    assert.equal(C.statusOf({ attachments: [att("photo"), att("  short bio ")] }), "bio");
    assert.equal(C.statusOf({ attachments: [att("Al Stone Short Bio")] }), "docs");
});

test("other material counts; empty records do not", () => {
    assert.equal(C.statusOf({ attachments: [att("census")] }), "docs");
    assert.equal(C.statusOf({ biography: "Kept a shop." }), "docs");
    assert.equal(C.statusOf({ facts: ["Served in 1918"] }), "docs");
    assert.equal(C.statusOf({ summary: "Miller" }), "docs");
    assert.equal(C.statusOf({ summary: " ", biography: "", facts: [""], attachments: [] }), "none");
    assert.equal(C.statusOf(undefined), "none");
    assert.deepEqual(C.materialOf({ attachments: [att("Short Bio"), att("census")], biography: "x" }), ["census", "biography text"]);
});

test("generation names", () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 13].map(C.generationLabel),
        ["Parents", "Grandparents", "Great-grandparents", "2nd great-grandparents", "3rd great-grandparents", "4th great-grandparents", "11th great-grandparents"]);
});

test("living is only guessed for recent births with no death recorded", () => {
    assert.equal(C.maybeLiving(person("A", "1960"), 2026), true);
    assert.equal(C.maybeLiving(person("B", "1960", "2001"), 2026), false);
    assert.equal(C.maybeLiving(person("C", "ABOUT 1850"), 2026), false);
    assert.equal(C.maybeLiving(person("D", ""), 2026), false);
});

test("ancestors are listed by generation, each person once, and loops end", () => {
    const individuals = {};
    ["r", "f", "m", "ff", "fm", "mf", "x"].forEach((id) => { individuals[id] = person(id, "1900", "1950"); });
    const parentsOf = { r: ["f", "m"], f: ["ff", "fm"], m: ["mf", "fm", "gone"], ff: ["r"] };
    assert.deepEqual(C.ancestorsByGeneration("r", parentsOf, individuals),
        [{ gen: 1, ids: ["f", "m"] }, { gen: 2, ids: ["ff", "fm", "mf"] }]);
    assert.deepEqual(C.ancestorsByGeneration("x", parentsOf, individuals), []);
});

test("summary counts each status by generation", () => {
    const data = {
        individuals: {
            r: person("Root /Stone/", "1990"), f: person("Al Stone", "1960"), m: person("Bea Hill", "1962", "2020"),
            ff: person("Cy Stone", "ABOUT 1930", "1999"),
        },
        parents_of: { r: ["f", "m"], f: ["ff"] },
    };
    const s = C.summarize("r", data, { m: { attachments: [att("Short Bio")] }, ff: { attachments: [att("obituary")] } }, 2026);
    assert.deepEqual(s.totals, { people: 3, bio: 1, docs: 1, none: 1 });
    assert.deepEqual(s.rows[0].counts, { bio: 1, docs: 0, none: 1 });
    assert.equal(s.rows[0].places, 2);
    assert.equal(s.rows[1].places, 4);
    assert.equal(s.rows[0].people[0].living, true);
    assert.deepEqual(s.rows[1].people[0], { id: "ff", name: "Cy Stone", status: "docs", born: 1930, died: 1999, living: false, material: ["obituary"] });
});
