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

    // A parent's children, read from the family records themselves, so that dates corrected or children added in the
    // app show at once (the stored life events are only rebuilt by a GEDCOM import). Returns
    // { events: ChildBirth milestones, undated: names with no birth year, outside: names dated outside this life }.
    // A child born the year after the parent's death still counts.
    function childMilestones(childIds, individuals, life) {
        const out = { events: [], undated: [], outside: [] };
        if (!life) return out;
        (childIds || []).forEach(function (id) {
            const child = individuals && individuals[id];
            if (!child) return;
            const name = child.name || "name unknown";
            const year = yearOf(child.birthdate);
            if (year == null) { out.undated.push(name); return; }
            if (year < life.birth || year > life.end + 1) { out.outside.push(name + " (" + year + ")"); return; }
            out.events.push({ type: "ChildBirth", id: id, startYear: year, label: "Child: " + name });
        });
        return out;
    }

    // A person's marriages: WHO comes from the family records (so removed links disappear and renamed or added
    // spouses are current); WHEN comes from the stored Marriage events, because the family records hold no date.
    // The two spouses' events for one marriage carry the same year and place, which ties them together whatever
    // the names now say; an identical name is the fallback. Returns { events, undated, outside } like childMilestones.
    function marriageMilestones(personId, spouseIds, individuals, eventsById, life) {
        const out = { events: [], undated: [], outside: [] };
        if (!life) return out;
        const plain = function (s) {
            return String(s || "").toLowerCase().replace(/[.,'"()]/g, " ").replace(/\b(jr|sr|ii|iii|iv)\b/g, " ").replace(/\s+/g, " ").trim();
        };
        const marriagesOf = function (id) {
            const rec = eventsById && eventsById[id];
            return ((rec && rec.events) || []).filter(function (e) { return e && e.type === "Marriage"; });
        };
        const mine = marriagesOf(personId);
        const used = mine.map(function () { return false; });
        const spouses = (spouseIds || []).filter(function (id) { return individuals && individuals[id]; });
        const found = spouses.map(function () { return -1; });
        const claim = function (test) {
            spouses.forEach(function (id, s) {
                if (found[s] >= 0) return;
                const i = mine.findIndex(function (e, k) { return !used[k] && test(e, id); });
                if (i >= 0) { found[s] = i; used[i] = true; }
            });
        };
        const sameRecord = function (e, id) {
            return marriagesOf(id).some(function (o) { return o.startYear === e.startYear && (o.location || "") === (e.location || ""); });
        };
        const sameName = function (e, id) { return plain(String(e.label || "").replace(/^Married\s+/, "")) === plain(individuals[id].name); };
        claim(function (e, id) { return sameRecord(e, id) && sameName(e, id); });
        claim(sameRecord);
        claim(sameName);
        const place = function (name, event, label) {
            if (!event || !Number.isFinite(event.startYear)) { out.undated.push(name); return; }
            if (event.startYear < life.birth || event.startYear > life.end + 1) { out.outside.push(name + " (" + event.startYear + ")"); return; }
            out.events.push({ type: "Marriage", startYear: event.startYear, label: label });
        };
        spouses.forEach(function (id, s) {
            const name = individuals[id].name || "name unknown";
            place(name, found[s] >= 0 ? mine[found[s]] : null, "Married " + name);
        });
        // a recorded marriage whose other partner was never named
        mine.forEach(function (e, k) {
            if (!used[k] && /^Married\s+Unknown$/i.test(e.label || "")) place("Unknown spouse", e, e.label);
        });
        return out;
    }

    // ---- Residences: the towns someone lived in, for the row under the life bar.

    // The town in a recorded place such as "40 Maple Ave., Syracuse Ward 1, Onondaga, New York, USA".
    // Street addresses and ward or district numbers are skipped. Returns "" when no town is given.
    function townOf(place) {
        const street = /^\d+\s|\b(avenue|ave|street|road|rd|drive|lane|boulevard|blvd|court|terrace)\.?(\s*(north|south|east|west))?\s*\.?$|\bst\.?$/i;
        const district = /^((assembly|election|enumeration)\s+)?(ward|district|precinct|ed)\b[\s\d-]*$|^\d+(st|nd|rd|th)\s+(ward|district)$/i;
        const notAPlace = /\b(hospital|railroad board|social security)\b/i;   // record sources, not homes
        const parts = String(place || "").split(",");
        for (let i = 0; i < parts.length; i++) {
            // "Syracuse;EastSyracuse": directory entries naming two places; keep the more specific one.
            let p = parts[i].split(";").reduce(function (a, b) { return b.trim().length > a.length ? b.trim() : a; }, "");
            p = p.replace(/([a-z])([A-Z])/g, function (m, a, b, at, whole) {
                return /\b(Ma?c)$/.test(whole.slice(0, at + 1)) ? m : a + " " + b;
            });
            if (district.test(p.trim())) continue;                      // a ward or district on its own
            p = p.replace(/^\d+(st|nd|rd|th)\s+ward\s+(of\s+)?/i, "")
                .replace(/\s+((assembly|election|enumeration)\s+)?(ward|district|precinct)\s*\d+.*$/i, "")
                .replace(/\s*\([^)]*\).*$/, "")                          // "Kingston (Town/Ville)"
                .replace(/\s+/g, " ").replace(/^[\s.]+|[\s.]+$/g, "");
            if (!p || street.test(p) || district.test(p) || notAPlace.test(p)) continue;
            return p;
        }
        return "";
    }

    // person: { residences: [{ date, place, address }], birthdate, birthplace, deathdate, deathplace }.
    // Returns { segments: [{ town, from, to, first, last, records: [{ year, kind, text }] }], undated }:
    // consecutive records from the same town make one segment. from/to are positions in years: a segment runs from
    // its first record to the next segment's first record (the last one to just after its own last record), since
    // records are snapshots and the day of a move is not known. Several towns in one year share that year.
    function residenceSegments(person, life) {
        const out = { segments: [], undated: 0 };
        if (!person || !life) return out;
        const records = [];
        const add = function (year, kind, text, town, order) {
            records.push({ year: year, kind: kind, text: text, town: town, order: order });
        };
        if (townOf(person.birthplace)) add(life.birth, "Born", person.birthplace, townOf(person.birthplace), -1);
        (person.residences || []).forEach(function (r, i) {
            const text = [r.address, r.place].filter(Boolean).join(", ");
            if (!text) return;
            const year = yearOf(r.date);
            if (year == null) { out.undated++; return; }
            if (year < life.birth || year > life.end + 1) return;
            add(year, "Residence", text, townOf(r.place) || townOf(r.address), i);
        });
        if (life.status === "died" && townOf(person.deathplace)) add(life.end, "Died", person.deathplace, townOf(person.deathplace), 1e9);
        records.sort(function (a, b) { return a.year - b.year || a.order - b.order; });

        const key = function (t) { return t.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]/g, ""); };
        // the same town, or a short form of it ("Syr" for Syracuse)
        const same = function (a, b) {
            const x = key(a), y = key(b);
            return x === y || (x.length <= 4 && y.indexOf(x) === 0) || (y.length <= 4 && x.indexOf(y) === 0);
        };
        let waiting = [];                       // street-only records before any town is known
        records.forEach(function (r) {
            const rec = { year: r.year, kind: r.kind, text: r.text };
            const cur = out.segments[out.segments.length - 1];
            if (!r.town) {                      // no town named: it belongs with the town already current
                if (cur) { cur.records.push(rec); cur.last = r.year; } else waiting.push(rec);
                return;
            }
            if (cur && same(cur.town, r.town)) {
                cur.records.push(rec);
                cur.last = r.year;
                if (r.town.length > cur.town.length) cur.town = r.town;
                return;
            }
            const first = waiting.length ? waiting[0].year : r.year;
            out.segments.push({ town: r.town, first: first, last: r.year, records: waiting.concat([rec]) });
            waiting = [];
        });

        // positions: segments that start in the same year split it between them
        const segs = out.segments;
        for (let i = 0; i < segs.length;) {
            let j = i;
            while (j < segs.length && segs[j].first === segs[i].first) j++;
            for (let k = i; k < j; k++) segs[k].from = segs[k].first + (k - i) / (j - i);
            i = j;
        }
        segs.forEach(function (s, i) {
            const next = segs[i + 1];
            s.to = next ? next.from : Math.min(Math.max(s.last, s.from) + 1, life.end + 1);
        });
        // Past the last record the town is carried on, marked as an assumption: to the death of someone
        // who has died, to this year for the living. Not when no death is recorded (no telling how long
        // they lived), and not from a birthplace alone.
        const final = segs[segs.length - 1];
        if (final && life.status !== "unknown" && final.to < life.end + 1
            && final.records.some(function (r) { return r.kind === "Residence"; })) {
            const living = life.status === "living";
            final.carried = {
                to: life.end + 1,
                years: "assumed " + final.last + "\u2013" + (living ? "today" : (life.approxEnd ? "about " : "") + life.end),
                note: "No record after " + final.last + ". Shown on to " + (living ? "today" : "their death") + " as an assumption.",
            };
        }
        return out;
    }

    // The milestones drawn on a person's life bar, in time order. ownEvents are the person's own events
    // ({ type, label, startYear }); birth and death are added from the life if the events do not carry them.
    // children (childMilestones) and marriages (marriageMilestones), when given, replace those among ownEvents.
    const MILESTONE_ORDER = { Birth: 0, Arrival: 1, Marriage: 2, ChildBirth: 3, Death: 4 };

    function milestonesFor(ownEvents, life, children, marriages) {
        if (!life) return [];
        const out = [];
        const seen = {};
        (children || []).concat(marriages || []).forEach(function (m) { out.push({ type: m.type, year: m.startYear, label: m.label }); });
        (ownEvents || []).forEach(function (e) {
            if (!e || !Number.isFinite(e.startYear)) return;
            if ((children && e.type === "ChildBirth") || (marriages && e.type === "Marriage")) return;
            const type = e.type === "Immigration" ? "Arrival" : e.type;
            if (!Object.prototype.hasOwnProperty.call(MILESTONE_ORDER, type)) return;
            if (type === "Birth" || type === "Death") {
                if (seen[type] || (type === "Death" && life.status !== "died")) return;
                seen[type] = true;
                // Birth and death sit at the ends of the bar, whatever year the event record carries.
                out.push({ type: type, year: type === "Birth" ? life.birth : life.end, label: e.label || (type === "Birth" ? "Born" : "Died") });
                return;
            }
            if (e.startYear < life.birth || e.startYear > life.end) return;
            // The same arrival is often recorded twice (arrival and immigration); other repeats are exact copies.
            const key = type === "Arrival" ? type + e.startYear : type + e.startYear + (e.label || "");
            if (seen[key]) return;
            seen[key] = true;
            out.push({ type: type, year: e.startYear, label: e.label || type });
        });
        if (!seen.Birth) out.push({ type: "Birth", year: life.birth, label: "Born" });
        if (!seen.Death && life.status === "died") out.push({ type: "Death", year: life.end, label: "Died" });
        return out.sort(function (a, b) { return a.year - b.year || MILESTONE_ORDER[a.type] - MILESTONE_ORDER[b.type]; });
    }

    // Places icons along a line so none overlap, each as near its true position as possible. xs are the wanted
    // centres; step is the least distance between centres; [min, max] bounds the centres. Returns the centres in
    // the order given. Crowded neighbours share their average position and fan out evenly around it.
    function spread(xs, step, min, max) {
        const order = xs.map(function (x, i) { return { x: x, i: i }; }).sort(function (a, b) { return a.x - b.x || a.i - b.i; });
        function start(c) {
            let s = c.sum / c.items.length - (c.items.length - 1) * step / 2;
            if (max != null) s = Math.min(s, max - (c.items.length - 1) * step);
            if (min != null) s = Math.max(s, min);
            return s;
        }
        const groups = [];
        order.forEach(function (o) {
            groups.push({ items: [o], sum: o.x });
            while (groups.length > 1) {
                const last = groups[groups.length - 1], prev = groups[groups.length - 2];
                if (start(prev) + prev.items.length * step <= start(last)) break;
                prev.items = prev.items.concat(last.items);
                prev.sum += last.sum;
                groups.pop();
            }
        });
        const out = new Array(xs.length);
        groups.forEach(function (c) {
            const s = start(c);
            c.items.forEach(function (o, k) { out[o.i] = s + k * step; });
        });
        return out;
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

    return { COLORS: COLORS, categoryColor: categoryColor, maxImportanceFor: maxImportanceFor, layout: layout, yearOf: yearOf, lifeFrom: lifeFrom, ageNote: ageNote, milestonesFor: milestonesFor, childMilestones: childMilestones, marriageMilestones: marriageMilestones, townOf: townOf, residenceSegments: residenceSegments, spread: spread };
});
