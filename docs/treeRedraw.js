// Where boxes go when the tree is redrawn in place after someone is added, linked or brought back: those
// already shown stay put, and the newcomers are fitted in around them. Pure (tested in
// backend/test/treeRedraw.test.js). Positions are box centres, { id: { x, y } }.
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.TreeRedraw = api;
})(typeof self !== "undefined" ? self : this, function () {

    // The smallest up or down move (0 if none is needed) that clears `group` of every box in `taken`.
    function nearestFree(group, taken, box) {
        const barred = [];   // open ranges of moves that would make two boxes overlap
        group.forEach((g) => {
            taken.forEach((t) => {
                if (Math.abs(t.x - g.x) < box.width) barred.push([t.y - g.y - box.height, t.y - g.y + box.height]);
            });
        });
        barred.sort((a, b) => a[0] - b[0]);
        let range = null;
        for (const next of barred) {
            if (range && next[0] < range[1]) range[1] = Math.max(range[1], next[1]);
            else {
                if (range && range[0] < 0 && range[1] > 0) break;
                range = next.slice();
            }
        }
        if (!range || range[0] >= 0 || range[1] <= 0) return 0;
        return range[1] <= -range[0] ? range[1] : range[0];
    }

    // A fresh layout can stack boxes: two people born close together land in the same column, as when a
    // parent and child are recorded only a few years apart. Going through `order`, each box that would
    // cover an earlier one moves the shortest way up or down. -> new positions of those that moved.
    function separate(layout, order, box) {
        const moved = {};
        const taken = [];
        new Set(order).forEach((id) => {
            const at = layout[id];
            if (!at) return;
            const shift = nearestFree([at], taken, box);
            const now = { x: at.x, y: at.y + shift };
            if (shift) moved[id] = now;
            taken.push(now);
        });
        return moved;
    }

    // kept: boxes that stay where they are. layout: a fresh layout of everyone now on the canvas.
    // links: [[id, id]] lines between them. box: { width, height } of the room a box needs.
    // remembered: where boxes were before they left the canvas.
    // -> positions for everyone in `layout` who is not in `kept`.
    function placeNewBoxes(kept, layout, links, box, remembered) {
        const placed = {};
        const settled = (id) => placed[id] || (layout[id] && kept[id]) || null;
        const taken = Object.keys(layout).filter((id) => kept[id]).map((id) => kept[id]);
        const waiting = new Set();

        // someone coming back goes to their old spot if it is still free
        Object.keys(layout).filter((id) => !kept[id]).forEach((id) => {
            const was = remembered && remembered[id];
            if (was && nearestFree([was], taken, box) === 0) {
                placed[id] = { x: was.x, y: was.y };
                taken.push(placed[id]);
            } else waiting.add(id);
        });

        const near = new Map();
        (links || []).forEach(([a, b]) => {
            [[a, b], [b, a]].forEach(([from, to]) => {
                if (!near.has(from)) near.set(from, []);
                near.get(from).push(to);
            });
        });

        // Newcomers joined to each other move as one family, keeping the shape the fresh layout gave
        // them, hung from the people they connect to.
        while (waiting.size) {
            const group = [waiting.values().next().value];
            waiting.delete(group[0]);
            const offsets = [];
            for (let i = 0; i < group.length; i++) {
                (near.get(group[i]) || []).forEach((other) => {
                    if (waiting.has(other)) { waiting.delete(other); group.push(other); return; }
                    const at = settled(other);
                    if (at) offsets.push(at.y - layout[other].y);
                });
            }
            const dy = offsets.length ? offsets.reduce((sum, n) => sum + n, 0) / offsets.length : 0;
            const wanted = group.map((id) => ({ x: layout[id].x, y: layout[id].y + dy }));
            const shift = nearestFree(wanted, taken, box);
            group.forEach((id, i) => {
                placed[id] = { x: wanted[i].x, y: wanted[i].y + shift };
                taken.push(placed[id]);
            });
        }
        return placed;
    }

    return { nearestFree: nearestFree, separate: separate, placeNewBoxes: placeNewBoxes };
});
