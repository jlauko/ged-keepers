const test = require("node:test");
const assert = require("node:assert");
const P = require("../../docs/importProgress.js");
const server = require("../lib/progress");
const { saveTreeData } = require("../lib/saveTreeData");

test("the bar runs through sending, the server and receiving", () => {
    const t = P.tracker("preview");
    assert.equal(t.sending(0, 100).percent, 0);
    assert.equal(t.sending(50, 100).percent, 15);
    assert.deepEqual(t.sent(), { percent: 30, text: "Reading and comparing on the server", busy: true });
    assert.deepEqual(t.server({ label: "Comparing with the current tree", percent: 50 }), { percent: 55, text: "Comparing with the current tree", busy: true });
    assert.equal(t.receiving(1, 2).percent, 90);
    assert.equal(t.receiving(2, 2).percent, 100);
});

test("counted steps show their count", () => {
    const t = P.tracker("save");
    t.sent();
    assert.deepEqual(t.server({ label: "Saving life events", percent: 50, done: 3500, total: 8262 }),
        { percent: 59, text: "Saving life events (3,500 of 8,262)", busy: false });
});

test("it never goes backwards, and late server news is ignored", () => {
    const t = P.tracker("save");
    t.sent();
    t.server({ label: "Saving place groups", percent: 90 });
    assert.equal(t.server({ label: "Saving people and families", percent: 10 }).text, "Saving place groups");
    assert.equal(t.sending(1, 10).percent, 90);
    t.receiving(1, 1);
    assert.equal(t.server({ label: "Saving place groups", percent: 90 }).percent, 100);
    assert.equal(t.server(null).percent, 100);
});

test("elapsed time reads simply", () => {
    assert.equal(P.clock(900), "0 s");
    assert.equal(P.clock(59999), "59 s");
    assert.equal(P.clock(65000), "1 min 05 s");
});

test("the server keeps one report per tree and id, and ignores unusable ids", async () => {
    const report = server.reporter("a", "abcdefgh-1");
    await report("Step one", 10);
    await report("Step two", 40, { done: 1, total: 2 });
    assert.deepEqual(server.read("a", "abcdefgh-1"), { label: "Step two", percent: 40, done: 1, total: 2 });
    assert.equal(server.read("b", "abcdefgh-1"), null, "another tree cannot see it");
    await server.reporter("a", "no")("Step", 1);
    await server.reporter("a", undefined)("Step", 1);
    assert.equal(server.read("a", "no"), null);
});

test("saving a tree reports the life events as it writes them, in batches", async () => {
    const stored = [], seen = [];
    const models = {
        TreeData: { updateOne: async () => {} },
        PersonalEvent: { bulkWrite: async (ops) => { stored.push(ops.length); return { upsertedCount: ops.length, matchedCount: 0 }; }, deleteMany: async () => {} },
        LocationGroups: { updateOne: async () => {} },
    };
    const events = {};
    for (let i = 0; i < 1203; i++) events["@I" + i + "@"] = { name: "p", events: [] };
    const summary = await saveTreeData("t", { individuals: {}, personalEvents: events }, async (label, percent, counts) => { seen.push([label, percent, counts && counts.done]); }, models);
    assert.deepEqual(stored, [500, 500, 203]);
    assert.deepEqual(summary.personalEvents, { total: 1203, upserted: 1203, matched: 0 });
    assert.deepEqual(seen.filter((s) => s[0] === "Saving life events").map((s) => s[2]), [0, 500, 1000, 1203]);
    assert.ok(seen.every((s, i) => i === 0 || s[1] >= seen[i - 1][1]), "percent only rises");
});
