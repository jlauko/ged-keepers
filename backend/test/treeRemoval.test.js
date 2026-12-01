const test = require("node:test");
const assert = require("node:assert");
const R = require("../../docs/treeRemoval.js");
const O = require("../lib/overlay");

// Invented people: Gran + Grandad -> Dad; Dad + Mum -> Kid, Sis; Kid + Partner -> Baby
const families = () => ({
    F1: { husb: "grandad", wife: "gran", children: ["dad"] },
    F2: { husb: "dad", wife: "mum", children: ["kid", "sis"] },
    F3: { husb: "kid", wife: "partner", children: ["baby"] },
});
const tree = () => {
    const individuals = {};
    ["grandad", "gran", "dad", "mum", "kid", "sis", "partner", "baby", "loner"].forEach((id) => { individuals[id] = { name: id }; });
    return Object.assign({ individuals: individuals, families: families() }, R.mapsFrom(families()));
};

test("the page's copy of the tree matches what the server saves after a deletion", () => {
    ["dad", "mum", "kid", "baby", "loner"].forEach((id) => {
        const server = tree();
        O.removePerson(server, id);
        const page = R.withoutPerson(tree(), id);
        assert.deepEqual(page.individuals, server.individuals, id);
        assert.deepEqual(page.families, server.families, id);
        assert.deepEqual(page.parents_of, server.parentsOf, id);
        assert.deepEqual(page.children_of, server.childrenOf, id);
        assert.deepEqual(page.spouses_of, server.spousesOf, id);
    });
});

test("deleting does not change the data it was given", () => {
    const data = tree();
    R.withoutPerson(data, "dad");
    assert.deepEqual(data, tree());
});

test("after a deletion the reader stays with the relative nearest the starting person", () => {
    assert.equal(R.neighbourToKeep(tree(), "dad", "kid"), "kid", "an ancestor: their child on the way down");
    assert.equal(R.neighbourToKeep(tree(), "gran", "kid"), "dad", "a grandparent: their child");
    assert.equal(R.neighbourToKeep(tree(), "baby", "dad"), "kid", "a descendant: their parent");
    assert.equal(R.neighbourToKeep(tree(), "partner", "kid"), "kid", "a partner");
});

test("deleting the starting person moves toward the home person", () => {
    assert.equal(R.neighbourToKeep(tree(), "dad", "dad", "sis"), "sis", "the child who leads home, not the first one");
    assert.equal(R.neighbourToKeep(tree(), "dad", "dad", "gran"), "gran", "home is up the tree");
    assert.equal(R.neighbourToKeep(tree(), "kid", "kid", "loner"), "baby", "no way home: a child first");
});

test("with no way home it is a child, then a partner, then a parent", () => {
    assert.equal(R.neighbourToKeep(tree(), "kid", "kid"), "baby");
    assert.equal(R.neighbourToKeep(tree(), "mum", "mum"), "kid");
    assert.equal(R.neighbourToKeep(tree(), "baby", "baby"), "kid");
    assert.equal(R.neighbourToKeep(tree(), "loner", "loner"), null);
    assert.equal(R.neighbourToKeep(tree(), "loner", "kid"), "kid", "no relatives: back to the starting person");
});
