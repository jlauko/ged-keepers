const test = require("node:test");
const assert = require("node:assert");
const R = require("../../docs/treeRedraw.js");

const BOX = { width: 450, height: 120 };
const overlaps = (positions) => {
    const all = Object.entries(positions);
    const hits = [];
    all.forEach(([a, p], i) => all.slice(i + 1).forEach(([b, q]) => {
        if (Math.abs(p.x - q.x) < BOX.width && Math.abs(p.y - q.y) < BOX.height) hits.push(a + "/" + b);
    }));
    return hits;
};

test("a newcomer sits where the fresh layout puts them relative to their relative", () => {
    const kept = { dad: { x: 0, y: 1000 } };
    const layout = { dad: { x: 0, y: 0 }, kid: { x: 900, y: 140 } };
    const placed = R.placeNewBoxes(kept, layout, [["dad", "kid"]], BOX);
    assert.deepEqual(placed, { kid: { x: 900, y: 1140 } });
});

test("a newcomer steps aside, by the shorter way, rather than cover anyone", () => {
    const kept = { dad: { x: 0, y: 0 }, sis: { x: 900, y: 160 } };
    const layout = { dad: { x: 0, y: 0 }, sis: { x: 900, y: 0 }, kid: { x: 900, y: 140 } };
    const placed = R.placeNewBoxes(kept, layout, [["dad", "kid"]], BOX);
    assert.deepEqual(placed.kid, { x: 900, y: 40 });
    assert.deepEqual(overlaps(Object.assign({}, kept, placed)), []);
});

test("a stack of boxes is cleared altogether", () => {
    const taken = [0, 140, 280, 420].map((y) => ({ x: 0, y: y }));
    assert.equal(R.nearestFree([{ x: 0, y: 150 }], taken, BOX), -270, "above the top one");
    assert.equal(R.nearestFree([{ x: 0, y: 300 }], taken, BOX), 240, "below the bottom one");
    assert.equal(R.nearestFree([{ x: 450, y: 150 }], taken, BOX), 0, "the next column is free");
    assert.equal(R.nearestFree([{ x: 0, y: -120 }], taken, BOX), 0, "just touching is fine");
});

test("a returning family keeps its shape and is moved as one", () => {
    // gran and grandad come back above dad, where someone else's box now is
    const kept = { dad: { x: 900, y: 0 }, other: { x: 1800, y: -70 } };
    const layout = { dad: { x: 900, y: 500 }, gran: { x: 1800, y: 430 }, grandad: { x: 1800, y: 570 }, great: { x: 2700, y: 430 }, other: { x: 1800, y: 900 } };
    const links = [["gran", "dad"], ["grandad", "dad"], ["gran", "grandad"], ["great", "gran"]];
    const placed = R.placeNewBoxes(kept, layout, links, BOX);
    assert.equal(placed.grandad.y - placed.gran.y, 140, "the couple stay together");
    assert.equal(placed.great.y, placed.gran.y);
    assert.deepEqual(overlaps(Object.assign({}, kept, placed)), []);
});

test("someone brought back goes to their old spot when it is free", () => {
    const kept = { dad: { x: 0, y: 0 } };
    const layout = { dad: { x: 0, y: 0 }, gran: { x: 900, y: -70 } };
    const links = [["gran", "dad"]];
    assert.deepEqual(R.placeNewBoxes(kept, layout, links, BOX, { gran: { x: 900, y: 600 } }).gran, { x: 900, y: 600 });
    const crowded = Object.assign({ squatter: { x: 900, y: 600 } }, kept);
    const wider = Object.assign({ squatter: { x: 900, y: 600 } }, layout);
    assert.deepEqual(R.placeNewBoxes(crowded, wider, links, BOX, { gran: { x: 900, y: 600 } }).gran, { x: 900, y: -70 });
});

test("boxes that are no longer shown take up no room", () => {
    const kept = { dad: { x: 0, y: 0 }, gone: { x: 900, y: 0 } };
    const layout = { dad: { x: 0, y: 0 }, kid: { x: 900, y: 0 } };
    assert.deepEqual(R.placeNewBoxes(kept, layout, [["dad", "kid"]], BOX).kid, { x: 900, y: 0 });
});

test("several newcomers never land on each other, linked to nobody or not", () => {
    const layout = { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, c: { x: 100, y: 50 } };
    const placed = R.placeNewBoxes({}, layout, [], BOX);
    assert.deepEqual(Object.keys(placed).sort(), ["a", "b", "c"]);
    assert.deepEqual(overlaps(placed), []);
});

test("a fresh layout's stacked boxes are moved apart, the first one staying put", () => {
    // a parent recorded as born three years before the child: same column, half a box apart
    const layout = { child: { x: 0, y: 70 }, dad: { x: 90, y: 0 }, mum: { x: 150, y: 140 }, far: { x: 900, y: 70 } };
    const moved = R.separate(layout, ["child", "dad", "mum", "far", "child"], BOX);
    assert.deepEqual(Object.keys(moved).sort(), ["dad", "mum"]);
    assert.deepEqual(moved.dad, { x: 90, y: -50 }, "up, the shorter way");
    assert.deepEqual(moved.mum, { x: 150, y: 190 });
    assert.deepEqual(overlaps(Object.assign({}, layout, moved)), []);
});

test("a layout with room for everyone is left alone", () => {
    const layout = { a: { x: 0, y: 0 }, b: { x: 0, y: 140 }, c: { x: 450, y: 0 } };
    assert.deepEqual(R.separate(layout, ["a", "b", "c", "nobody"], BOX), {});
});
