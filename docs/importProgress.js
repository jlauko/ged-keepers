// The progress bar for a GEDCOM import: turns the three parts of a request (sending, the server at
// work, receiving) into one percentage that never goes backwards. Pure (tested in
// backend/test/importProgress.test.js).
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.ImportProgress = api;
})(typeof self !== "undefined" ? self : this, function () {

    // The share of the bar each part gets. Saving has little to receive.
    const PLANS = {
        preview: { send: [0, 30], server: [30, 80], receive: [80, 100], verb: "Sending the file", waiting: "Reading and comparing on the server", back: "Receiving the results" },
        save: { send: [0, 20], server: [20, 98], receive: [98, 100], verb: "Sending the tree", waiting: "Saving on the server", back: "Finishing" },
    };

    function clock(ms) {
        const s = Math.max(0, Math.floor(ms / 1000));
        return s < 60 ? s + " s" : Math.floor(s / 60) + " min " + String(s % 60).padStart(2, "0") + " s";
    }

    // kind: "preview" or "save". Each method takes news and returns what to show:
    // { percent, text, busy }; busy means work is going on with no measure of how far along it is.
    function tracker(kind) {
        const plan = PLANS[kind];
        let percent = 0, text = plan.verb, busy = false;
        const show = (range, fraction, label, isBusy) => {
            const f = Math.min(1, Math.max(0, fraction || 0));
            const next = range[0] + (range[1] - range[0]) * f;
            if (next >= percent) { percent = next; text = label; busy = !!isBusy; }
            return view();
        };
        const view = () => ({ percent: Math.round(percent), text: text, busy: busy });
        return {
            view: view,
            sending: (loaded, total) => show(plan.send, total ? loaded / total : 0, plan.verb, !total),
            sent: () => show(plan.server, 0, plan.waiting, true),
            // job: what the server reports, { label, percent, done, total }
            server: (job) => {
                if (!job || percent >= plan.server[1]) return view();
                const counted = job.total ? " (" + Number(job.done || 0).toLocaleString("en-US") + " of " + Number(job.total).toLocaleString("en-US") + ")" : "";
                return show(plan.server, (job.percent || 0) / 100, job.label + counted, !job.total);
            },
            receiving: (loaded, total) => show(plan.receive, total ? loaded / total : 0, plan.back, !total),
        };
    }

    return { tracker: tracker, clock: clock };
});
