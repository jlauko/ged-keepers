// World-events strip for the timeline: which events to show at a given zoom, and how to stack them
// into a few thin lanes so they never pile up. Pure functions (no DOM, no canvas), so the rules can be
// tested in Node (backend/test/historyEvents.test.js). The drawing itself is in index.html.
//
// Years run right to left on the tree (older on the right), so an event spanning startYear..endYear
// covers the year interval [startYear, endYear + 1) and its label starts at its left (newer) edge.
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.HistoryEvents = api;
})(typeof self !== "undefined" ? self : this, function () {

    // Muted fills so the strip stays background context behind the people boxes.
    const COLORS = {
        "War": [205, 92, 92],
        "Conflict": [205, 92, 92],
        "Leader": [128, 130, 160],
        "Invention/Exploration": [80, 140, 205],
        "Economy": [205, 150, 60],
        "Disaster": [155, 105, 175],
        "Migration": [70, 155, 115],
        "Society": [95, 165, 175],
    };
    const FALLBACK = [140, 140, 140];

    function categoryColor(category, alpha) {
        const c = COLORS[category] || FALLBACK;
        return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + (alpha == null ? 0.55 : alpha) + ")";
    }

    // How much detail fits at this zoom. pxPerYear = screen pixels per calendar year.
    // Importance 1 is always shown; 2 once a year is wide enough; 3 only when zoomed in close.
    function maxImportanceFor(pxPerYear) {
        if (pxPerYear < 0.9) return 1;
        if (pxPerYear < 2.2) return 2;
        return 3;
    }

    // events: [{ label, short?, startYear, endYear, importance }]   (short = the name drawn on the strip)
    // opts: { pxPerYear, maxLanes (default 3), measure(text) -> pixel width, minBar (default 4), gap (default 6),
    //         maxImportance (default from pxPerYear) }
    // Returns [{ event, lane, showLabel, point }], placed independently of where the user has panned to
    // (positions are computed relative to the year axis), so an event keeps its lane while scrolling.
    function layout(events, opts) {
        const pxPerYear = opts.pxPerYear;
        const maxLanes = opts.maxLanes || 3;
        const minBar = opts.minBar || 4;
        const gap = opts.gap == null ? 6 : opts.gap;
        const measure = opts.measure || function (s) { return s.length * 6; };
        const maxImp = opts.maxImportance || maxImportanceFor(pxPerYear);

        const wanted = (events || [])
            .filter(function (e) { return e && Number.isFinite(e.startYear) && Number.isFinite(e.endYear) && (e.importance || 3) <= maxImp; })
            .map(function (e) {
                const point = e.startYear === e.endYear;
                // Screen x grows as years go back; use -year * pxPerYear as the shared axis.
                const right = -e.startYear * pxPerYear;                    // older edge (right side)
                const left = -(e.endYear + 1) * pxPerYear;                 // newer edge (left side)
                const centre = -(e.startYear + 0.5) * pxPerYear;
                const labelW = measure(e.short || e.label || "") + 6;
                let from, to, showLabel = true;
                if (point) {
                    from = centre - 5;
                    to = centre + 5 + labelW;
                } else {
                    const bar = Math.max(right - left, minBar);
                    from = left;
                    to = left + Math.max(bar, labelW);
                }
                return { event: e, point: point, from: from, to: to, showLabel: showLabel, dur: e.endYear - e.startYear };
            })
            .sort(function (a, b) {
                return (a.event.importance || 3) - (b.event.importance || 3) || b.dur - a.dur || b.event.startYear - a.event.startYear;
            });

        // A major event (importance 1) may use one extra lane rather than disappear, so the big moments always show.
        const lanes = [];
        for (let i = 0; i < maxLanes + 1; i++) lanes.push([]);
        const placed = [];
        wanted.forEach(function (w) {
            const limit = (w.event.importance || 3) === 1 ? maxLanes + 1 : maxLanes;
            for (let l = 0; l < limit; l++) {
                const clash = lanes[l].some(function (o) { return w.from < o.to + gap && o.from < w.to + gap; });
                if (!clash) {
                    lanes[l].push(w);
                    placed.push({ event: w.event, lane: l, showLabel: w.showLabel, point: w.point });
                    return;
                }
            }
        });
        return placed;
    }

    return { COLORS: COLORS, categoryColor: categoryColor, maxImportanceFor: maxImportanceFor, layout: layout };
});
