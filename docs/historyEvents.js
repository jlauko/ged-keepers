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

    // ---- Lifetime view: one person's years against the world's events.

    function yearOf(dateString) {
        const m = String(dateString || "").match(/\b(1\d{3}|20\d{2})\b/);
        return m ? parseInt(m[1], 10) : null;
    }

    // person: { birthdate, deathdate } (GEDCOM date strings). Returns null without a birth year, else
    // { birth, end, status: "died" | "living" | "unknown", approx, approxEnd }. With no death recorded, someone born within
    // the last 100 years is treated as living; anyone older gets an open-ended span of 70 years.
    function lifeFrom(person, nowYear) {
        if (!person) return null;
        const birth = yearOf(person.birthdate);
        if (birth == null || birth > nowYear) return null;
        const death = yearOf(person.deathdate);
        const rough = /\b(ABT|ABOUT|BEF|BEFORE|AFT|AFTER|BET|BETWEEN|CAL|CALCULATED|EST|ESTIMATED)\b/i;
        const approx = rough.test(String(person.birthdate));
        if (death != null && death >= birth) return { birth: birth, end: death, status: "died", approx: approx, approxEnd: rough.test(String(person.deathdate)) };
        const recorded = String(person.deathdate || "").trim() !== "";
        if (!recorded && nowYear - birth <= 100) return { birth: birth, end: nowYear, status: "living", approx: approx, approxEnd: false };
        return { birth: birth, end: Math.min(birth + 70, nowYear), status: "unknown", approx: approx, approxEnd: false };
    }

    // How old the person was during an event, or null if it fell outside their life. Ages come from calendar
    // years, so they can be out by one; an approximate birth date is marked with "~".
    function ageNote(event, life) {
        if (!life || event.endYear < life.birth || event.startYear > life.end) return null;
        const q = life.approx ? "~" : "";
        const from = Math.max(event.startYear, life.birth) - life.birth;
        const to = Math.min(event.endYear, life.end) - life.birth;
        if (event.startYear === event.endYear) return "age " + q + from;
        if (event.startYear < life.birth) return to === 0 ? "year of birth" : "to age " + q + to;
        if (from === to) return "age " + q + from;
        return "age " + q + from + "\u2013" + to;
    }

    // events: [{ label, short?, startYear, endYear, importance }]   (short = the name drawn on the strip)
    // opts: { pxPerYear, maxLanes (default 3), measure(text) -> pixel width, minBar (default 4), gap (default 6),
    //         maxImportance (default from pxPerYear), life (from lifeFrom: focus on one person) }
    // Returns [{ event, lane, showLabel, point, text, note, inLife }], placed independently of where the user has
    // panned to (positions are computed relative to the year axis), so an event keeps its lane while scrolling.
    // With a life: events inside it come first, show one zoom level earlier and carry the person's age; outside it
    // only the major events remain (drawn faded by the caller).
    function layout(events, opts) {
        const pxPerYear = opts.pxPerYear;
        const maxLanes = opts.maxLanes || 3;
        const minBar = opts.minBar || 4;
        const gap = opts.gap == null ? 6 : opts.gap;
        const measure = opts.measure || function (s) { return s.length * 6; };
        const maxImp = opts.maxImportance || maxImportanceFor(pxPerYear);

        const life = opts.life || null;

        const wanted = (events || [])
            .filter(function (e) {
                if (!e || !Number.isFinite(e.startYear) || !Number.isFinite(e.endYear)) return false;
                const imp = e.importance || 3;
                if (!life) return imp <= maxImp;
                if (ageNote(e, life) == null) return imp === 1;
                return Math.max(1, imp - 1) <= maxImp;
            })
            .map(function (e) {
                const note = life ? ageNote(e, life) : null;
                const text = (e.short || e.label || "") + (note ? " \u00b7 " + note : "");
                const point = e.startYear === e.endYear;
                // Screen x grows as years go back; use -year * pxPerYear as the shared axis.
                const right = -e.startYear * pxPerYear;                    // older edge (right side)
                const left = -(e.endYear + 1) * pxPerYear;                 // newer edge (left side)
                const centre = -(e.startYear + 0.5) * pxPerYear;
                const labelW = measure(text) + 6;
                let from, to, showLabel = true;
                if (point) {
                    from = centre - 5;
                    to = centre + 5 + labelW;
                } else {
                    const bar = Math.max(right - left, minBar);
                    from = left;
                    to = left + Math.max(bar, labelW);
                }
                return { event: e, point: point, from: from, to: to, showLabel: showLabel, dur: e.endYear - e.startYear, text: text, note: note, inLife: note != null };
            })
            .sort(function (a, b) {
                return (b.inLife - a.inLife) || (a.event.importance || 3) - (b.event.importance || 3) || b.dur - a.dur || b.event.startYear - a.event.startYear;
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
                    placed.push({ event: w.event, lane: l, showLabel: w.showLabel, point: w.point, text: w.text, note: w.note, inLife: w.inLife });
                    return;
                }
            }
        });
        return placed;
    }

    return { COLORS: COLORS, categoryColor: categoryColor, maxImportanceFor: maxImportanceFor, layout: layout, yearOf: yearOf, lifeFrom: lifeFrom, ageNote: ageNote };
});
