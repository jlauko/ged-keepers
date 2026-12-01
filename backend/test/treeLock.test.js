const test = require("node:test");
const assert = require("node:assert");
const { withTreeLock, oneAtATime } = require("../lib/treeLock");

const later = (ms) => new Promise((r) => setTimeout(r, ms));
// Read, wait, write: what the routes do to the saved tree.
const append = (store, item, ms) => async () => {
    const copy = store.items.slice();
    await later(ms);
    store.items = copy.concat(item);
    return item;
};

test("two changes to one tree do not overwrite each other", async () => {
    const store = { items: [] };
    const results = await Promise.all([withTreeLock("a", append(store, 1, 20)), withTreeLock("a", append(store, 2, 1))]);
    assert.deepEqual(store.items, [1, 2]);
    assert.deepEqual(results, [1, 2]);
});

test("a failed change is reported to its caller and does not hold up the next", async () => {
    const store = { items: [] };
    const bad = withTreeLock("a", async () => { throw new Error("boom"); });
    const good = withTreeLock("a", append(store, 1, 1));
    await assert.rejects(bad, /boom/);
    await good;
    assert.deepEqual(store.items, [1]);
});

test("different trees do not wait for each other", async () => {
    const order = [];
    await Promise.all([
        withTreeLock("slow", async () => { await later(30); order.push("slow"); }),
        withTreeLock("quick", async () => { order.push("quick"); }),
    ]);
    assert.deepEqual(order, ["quick", "slow"]);
});

test("a wrapped route queues by tree, whatever the capitals, and passes errors on", async () => {
    const store = { items: [] };
    const route = oneAtATime((req) => append(store, req.item, req.ms)());
    await Promise.all([
        route({ params: { username: "Tree" }, item: 1, ms: 20 }, {}, assert.fail),
        route({ params: { username: "tree" }, item: 2, ms: 1 }, {}, assert.fail),
    ]);
    assert.deepEqual(store.items, [1, 2]);
    let passed = null;
    await oneAtATime(async () => { throw new Error("boom"); })({ params: { username: "tree" } }, {}, (e) => { passed = e; });
    assert.equal(passed.message, "boom");
});
