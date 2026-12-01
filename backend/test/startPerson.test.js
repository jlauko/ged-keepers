const test = require("node:test");
const assert = require("node:assert");
const S = require("../../docs/startPerson.js");

// invented people
const data = { individuals: {
    "@I1@": { name: "Ada /Example/" },
    "@I2@": { name: "Ben Example" },
    "@S3@": { name: "Cora Example" }
} };
const defaults = { id: "@I1@", name: "Ada /Example/" };

test("a link carries only the tree and the id, and drops the rest of the address", () => {
    const url = S.linkTo("https://example.test/tree/index.html?fresh=1#old", "sample", "@I2@");
    assert.equal(url, "https://example.test/tree/index.html#tree=sample&person=I2");
    assert.deepEqual(S.readLink(url.slice(url.indexOf("#"))), { tree: "sample", personId: "@I2@" });
});

test("people added in the app can be linked to", () => {
    assert.deepEqual(S.readLink("#tree=sample&person=S3"), { tree: "sample", personId: "@S3@" });
});

test("addresses that are not links to a person are ignored", () => {
    ["", "#", "#top", "#tree=sample", "#person=", "#person=a%20b", "#person=<x>"].forEach((hash) =>
        assert.equal(S.readLink(hash), null, hash));
    assert.equal(S.readLink(undefined), null);
});

test("a link's tree name is tidied, and a bad one is left out", () => {
    assert.equal(S.readLink("#tree=Sample&person=I2").tree, "sample");
    assert.equal(S.readLink("#tree=..%2Fx&person=I2").tree, "");
    assert.equal(S.readLink("#person=%40I2%40").personId, "@I2@");
});

test("Home is the reader's own choice, else the tree's default", () => {
    assert.deepEqual(S.homeFor(data, "@I2@", defaults), { id: "@I2@", own: true, lost: false });
    assert.deepEqual(S.homeFor(data, null, defaults), { id: "@I1@", own: false, lost: false });
});

test("a choice that is no longer in the tree falls back, and says so", () => {
    assert.deepEqual(S.homeFor(data, "@I9@", defaults), { id: "@I1@", own: false, lost: true });
});

test("a tree without the default id uses the name, then anyone", () => {
    assert.equal(S.homeFor(data, null, { id: "@I9@", name: "Ben Example" }).id, "@I2@");
    assert.equal(S.homeFor(data, null, { id: "@I9@", name: "Nobody" }).id, "@I1@");
    assert.equal(S.homeFor({ individuals: {} }, null, defaults).id, null);
});

test("someone about to leave the tree is not offered as home", () => {
    assert.deepEqual(S.homeFor(data, "@I2@", defaults, "@I2@"), { id: "@I1@", own: false, lost: false });
    assert.equal(S.homeFor(data, null, defaults, "@I1@").id, "@I2@");
});

test("choosing the default person forgets any choice", () => {
    assert.equal(S.toRemember("@I2@", "@I1@"), "@I2@");
    assert.equal(S.toRemember("@I1@", "@I1@"), null);
    assert.equal(S.toRemember(null, "@I1@"), null);
});

const home = { id: "@I2@", own: true, lost: false };

test("with no link the tree opens on home, with nobody picked out", () => {
    assert.deepEqual(S.opening(data, home, null, "sample"), { rootId: "@I2@", pinId: null, message: "" });
});

test("a link opens on its person and picks them out", () => {
    const start = S.opening(data, home, { tree: "sample", personId: "@S3@" }, "sample");
    assert.deepEqual(start, { rootId: "@S3@", pinId: "@S3@", message: "" });
    assert.equal(S.opening(data, home, { tree: "", personId: "@S3@" }, "sample").pinId, "@S3@");
});

test("a link to someone who has gone opens on home and explains", () => {
    const start = S.opening(data, home, { tree: "sample", personId: "@I9@" }, "sample");
    assert.equal(start.rootId, "@I2@");
    assert.equal(start.pinId, null);
    assert.match(start.message, /no longer in the tree, so this opened on Ben Example\./);
});

test("a link for another tree is not followed, even if the id exists here", () => {
    const start = S.opening(data, home, { tree: "other", personId: "@I1@" }, "sample");
    assert.equal(start.rootId, "@I2@");
    assert.match(start.message, /"other" family tree/);
});

test("a lost home person is reported", () => {
    const lost = S.homeFor(data, "@I9@", defaults);
    assert.match(S.opening(data, lost, null, "sample").message, /home person is no longer in the tree, so this opened on Ada Example\./);
});
