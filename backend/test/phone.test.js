const test = require("node:test");
const assert = require("node:assert");
const P = require("../../docs/phone.js");

test("the phone layout is for small touch screens, with an override in the address", () => {
    const phone = { coarse: true, screenW: 390, screenH: 844 };
    assert.equal(P.isPhoneDevice(phone), true);
    assert.equal(P.isPhoneDevice({ coarse: true, screenW: 844, screenH: 390 }), true, "held sideways");
    assert.equal(P.isPhoneDevice({ coarse: true, screenW: 820, screenH: 1180 }), false, "a tablet");
    assert.equal(P.isPhoneDevice({ coarse: false, screenW: 390, screenH: 844 }), false, "a narrow desktop window");
    assert.equal(P.isPhoneDevice({ ...phone, query: "0" }), false);
    assert.equal(P.isPhoneDevice({ coarse: false, screenW: 2560, screenH: 1440, query: "1" }), true);
    assert.equal(P.active, false, "nothing happens outside a browser");
});

test("card sizes follow the screen", () => {
    assert.deepEqual(P.sheetHeights(844), { peek: 150, half: 422, full: 782 });
    const small = P.sheetHeights(160);
    assert.ok(small.peek <= small.half && small.half <= small.full);
});

test("a dragged card settles at the nearest size, follows a flick, and closes when pushed down", () => {
    const h = P.sheetHeights(844);
    assert.equal(P.snapState(400, 0, h), "half");
    assert.equal(P.snapState(700, 0, h), "full");
    assert.equal(P.snapState(180, 0, h), "peek");
    assert.equal(P.snapState(460, 1.5, h), "full", "flicked up");
    assert.equal(P.snapState(400, -1.4, h), "peek", "flicked down");
    assert.equal(P.snapState(60, 0, h), "closed");
    assert.equal(P.snapState(150, -1, h), "closed");
});

test("tapping the handle opens further, then comes back from full", () => {
    assert.deepEqual(["peek", "half", "full"].map(P.tapState), ["half", "full", "half"]);
});

test("the first view fits the root and near family when readable, otherwise leans toward the parents", () => {
    const close = P.openingView([{ x: 0, y: 0 }, { x: 300, y: -100 }, { x: 0, y: 100 }], 390, 450);
    assert.ok(close.scale >= 0.32 && close.scale <= 0.5);
    assert.equal(close.x, 150);
    assert.equal(close.y, 0);
    const wide = P.openingView([{ x: 0, y: 0 }, { x: 1600, y: 0 }], 390, 450);
    assert.equal(wide.scale, 0.32);
    assert.ok(wide.x > 0 && wide.x < 800);
    assert.deepEqual(P.openingView([{ x: 5, y: 7 }], 1000, 450), { x: 5, y: 7, scale: 0.5 });
});

test("the top bar follows a nudged or zoomed page and otherwise stays put", () => {
    assert.equal(P.barPlace(undefined), null);
    assert.equal(P.barPlace({ offsetLeft: 0, offsetTop: 0, scale: 1, width: 390 }), null);
    assert.equal(P.barPlace({ offsetLeft: 0, offsetTop: -20, scale: 1, width: 390 }), null, "rubber-band overscroll");
    assert.deepEqual(P.barPlace({ offsetLeft: 0, offsetTop: 47.4, scale: 1, width: 390 }), { x: 0, y: 47, width: null });
    assert.deepEqual(P.barPlace({ offsetLeft: 60, offsetTop: 90, scale: 1.5, width: 260 }), { x: 60, y: 90, width: 260 });
});

test("page margins are found from what is printed", () => {
    const width = 10, height = 4;
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
    assert.equal(P.inkBounds(pixels, width, height), null);
    [[2, 0], [7, 2]].forEach(([x, y]) => { pixels[(y * width + x) * 4] = 0; });
    assert.deepEqual(P.inkBounds(pixels, width, height), { from: 2, to: 8 });
});
