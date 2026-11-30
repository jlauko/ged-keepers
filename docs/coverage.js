// Research coverage: which ancestors have a Short Bio, which have only other material, and which have
// nothing yet, generation by generation. Pure functions (no DOM, no canvas), tested in Node
// (backend/test/coverage.test.js). The panel and the box colouring are in index.html.
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.Coverage = api;
})(typeof self !== "undefined" ? self : this, function () {

    const SHORT_BIO = "short bio";
    const filled = (v) => typeof v === "string" && v.trim() !== "";
    const attachmentsOf = (info) => (info && Array.isArray(info.attachments) ? info.attachments.filter(Boolean) : []);
    const isShortBio = (a) => String(a.name || "").trim().toLowerCase() === SHORT_BIO;

    // What a person's saved information holds, in words (the Short Bio itself is not listed).
    function materialOf(info) {
        const list = attachmentsOf(info).filter((a) => !isShortBio(a)).map((a) => String(a.name || a.filename || "attachment").trim());
        if (info && filled(info.biography)) list.push("biography text");
        if (info && Array.isArray(info.facts) && info.facts.some(filled)) list.push("key facts");
        if (info && filled(info.summary)) list.push("short description");
        return list;
    }

    // "bio": has an attachment named exactly Short Bio; "docs": something else; "none": nothing.
    function statusOf(info) {
        if (attachmentsOf(info).some(isShortBio)) return "bio";
        return materialOf(info).length ? "docs" : "none";
    }

    function ordinal(n) {
        const tens = n % 100, ones = n % 10;
        if (tens >= 11 && tens <= 13) return n + "th";
        return n + (ones === 1 ? "st" : ones === 2 ? "nd" : ones === 3 ? "rd" : "th");
    }

    function generationLabel(gen) {
        if (gen === 1) return "Parents";
        if (gen === 2) return "Grandparents";
        if (gen === 3) return "Great-grandparents";
        return ordinal(gen - 2) + " great-grandparents";
    }

    const yearOf = (date) => {
        const m = String(date || "").match(/\b(1\d{3}|20\d{2})\b/);
        return m ? Number(m[1]) : null;
    };

    // No death recorded and born within the last hundred years.
    function maybeLiving(person, nowYear) {
        if (!person || filled(person.deathdate) || filled(person.deathplace)) return false;
        const born = yearOf(person.birthdate);
        return born !== null && born > nowYear - 100;
    }

    // Ancestors of one person, one list per generation, father's side in the order the family records give.
    // Someone reachable by two routes counts once, in the nearer generation.
    function ancestorsByGeneration(rootId, parentsOf, individuals, maxGen) {
        const limit = maxGen || 40;
        const seen = new Set([rootId]);
        const out = [];
        let frontier = [rootId];
        for (let gen = 1; gen <= limit && frontier.length; gen++) {
            const next = [];
            frontier.forEach((id) => {
                (parentsOf[id] || []).forEach((p) => {
                    if (individuals[p] && !seen.has(p)) { seen.add(p); next.push(p); }
                });
            });
            if (next.length) out.push({ gen: gen, ids: next });
            frontier = next;
        }
        return out;
    }

    function summarize(rootId, data, nodeInfo, nowYear) {
        const individuals = (data && data.individuals) || {};
        const info = nodeInfo || {};
        const year = nowYear || new Date().getFullYear();
        const totals = { people: 0, bio: 0, docs: 0, none: 0 };
        const rows = ancestorsByGeneration(rootId, (data && data.parents_of) || {}, individuals).map((g) => {
            const counts = { bio: 0, docs: 0, none: 0 };
            const people = g.ids.map((id) => {
                const person = individuals[id];
                const status = statusOf(info[id]);
                counts[status]++;
                totals[status]++;
                totals.people++;
                return {
                    id: id, name: person.name || "(no name)", status: status,
                    born: yearOf(person.birthdate), died: yearOf(person.deathdate),
                    living: maybeLiving(person, year), material: materialOf(info[id]),
                };
            });
            // places: how many ancestors a generation has room for (2, 4, 8 ...)
            return { gen: g.gen, label: generationLabel(g.gen), places: Math.pow(2, g.gen), counts: counts, people: people };
        });
        return { rows: rows, totals: totals };
    }

    return { statusOf: statusOf, materialOf: materialOf, generationLabel: generationLabel, maybeLiving: maybeLiving, ancestorsByGeneration: ancestorsByGeneration, summarize: summarize };
});
