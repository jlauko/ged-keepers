// What the page does to its own copy of the tree when a person is deleted, so that it can redraw in place
// instead of reloading. Pure (tested in backend/test/treeRemoval.test.js); mirrors removePerson in
// backend/lib/overlay.js. `data` is FamilyInfo: { individuals, families, parents_of, children_of, spouses_of }.
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.TreeRemoval = api;
})(typeof self !== "undefined" ? self : this, function () {

    function mapsFrom(families) {
        const parents_of = {}, children_of = {}, spouses_of = {};
        const add = (map, key, value) => {
            const list = (map[key] = map[key] || []);
            if (!list.includes(value)) list.push(value);
        };
        Object.values(families).forEach((fam) => {
            const couple = [fam.husb, fam.wife].filter(Boolean);
            (fam.children || []).filter(Boolean).forEach((child) => {
                parents_of[child] = parents_of[child] || [];
                couple.forEach((p) => { add(parents_of, child, p); add(children_of, p, child); });
            });
            if (couple.length === 2) { add(spouses_of, fam.husb, fam.wife); add(spouses_of, fam.wife, fam.husb); }
        });
        return { parents_of: parents_of, children_of: children_of, spouses_of: spouses_of };
    }

    // The tree without one person. The data passed in is left as it was.
    function withoutPerson(data, id) {
        const individuals = Object.assign({}, data.individuals);
        delete individuals[id];
        const families = {};
        Object.entries(data.families || {}).forEach(([famId, fam]) => {
            const copy = Object.assign({}, fam);
            if (copy.husb === id) copy.husb = null;
            if (copy.wife === id) copy.wife = null;
            if ((copy.children || []).includes(id)) copy.children = copy.children.filter((c) => c !== id);
            families[famId] = copy;
        });
        return Object.assign({ individuals: individuals, families: families }, mapsFrom(families));
    }

    const relativesIn = (maps, id) => [].concat(maps.children_of[id] || [], maps.spouses_of[id] || [], maps.parents_of[id] || []);

    // Whom to stay with once `id` is gone: the relative of theirs nearest to the person the tree is drawn from
    // (rootId), so the reader is left where they were. When the person going is rootId, nearest to the tree's
    // home person instead; failing that a child, else a partner, else a parent (null if they had none).
    function neighbourToKeep(data, id, rootId, homeId) {
        const relatives = relativesIn(mapsFrom(data.families || {}), id).filter((r) => r !== id && data.individuals[r]);
        const from = id === rootId ? homeId : rootId;
        const after = withoutPerson(data, id);
        const steps = new Map(after.individuals[from] ? [[from, 0]] : []);
        const queue = Array.from(steps.keys());
        for (let i = 0; i < queue.length; i++) {
            relativesIn(after, queue[i]).forEach((next) => {
                if (steps.has(next)) return;
                steps.set(next, steps.get(queue[i]) + 1);
                queue.push(next);
            });
        }
        let best = null;
        relatives.forEach((r) => { if (steps.has(r) && (best === null || steps.get(r) < steps.get(best))) best = r; });
        if (best !== null) return best;
        return id === rootId ? relatives[0] || null : rootId;
    }

    return { mapsFrom: mapsFrom, withoutPerson: withoutPerson, neighbourToKeep: neighbourToKeep };
});
