// The phone layout: the tree fills the screen, search sits on top, and tapping a person pulls up a card that can
// be dragged between a peek, half the screen and full. A built-in reader shows PDF documents. Viewing only.
// Loaded in <head> so the page is sized for a phone before anything is drawn. The rules at the top are pure
// (tested in backend/test/phone.test.js); styles are in phone.css; index.html calls init() and the sheet methods.
(function (root, factory) {
    const api = factory(root);
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.PhoneLayout = api;
})(typeof self !== "undefined" ? self : this, function (root) {

    // ---------------------------------------------------------------- rules
    const PEEK = 150;          // enough for the handle, a name and the dates
    const TOP_GAP = 62;        // a full card still leaves the search bar showing

    // A touch screen whose short side is phone sized. ?phone=1 or ?phone=0 in the address overrides it.
    function isPhoneDevice(env) {
        if (env.query === "1") return true;
        if (env.query === "0") return false;
        return !!env.coarse && Math.min(env.screenW, env.screenH) <= 600;
    }

    function sheetHeights(viewHeight) {
        const full = Math.max(PEEK, viewHeight - TOP_GAP);
        const half = Math.min(full, Math.max(PEEK, Math.round(viewHeight * 0.5)));
        return { peek: Math.min(PEEK, full), half: half, full: full };
    }

    // Where a dragged card settles. velocity is in pixels per millisecond, positive while it grows.
    function snapState(height, velocity, heights) {
        const aimed = height + velocity * 180;
        if (aimed < heights.peek * 0.6) return "closed";
        return ["peek", "half", "full"].reduce((best, s) =>
            Math.abs(aimed - heights[s]) < Math.abs(aimed - heights[best]) ? s : best, "peek");
    }

    // A tap on the handle: open further, or come back down from full.
    const tapState = (state) => (state === "peek" ? "half" : state === "half" ? "full" : "half");

    // The first view on a narrow screen: the root with their parents and partners if that is still readable,
    // otherwise the root, shifted so the older generation (to the right) shows. boxes: [{x, y}], the root first.
    function openingView(boxes, viewW, boxW) {
        const MIN = 0.32, MAX = 0.5;
        const xs = boxes.map((b) => b.x), ys = boxes.map((b) => b.y);
        const width = Math.max(...xs) - Math.min(...xs) + boxW;
        const fit = viewW / (width * 1.08);
        const y = (Math.min(...ys) + Math.max(...ys)) / 2;
        if (fit >= MIN) return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: y, scale: Math.min(fit, MAX) };
        return { x: boxes[0].x + Math.max(0, viewW / MIN / 2 - boxW * 0.6), y: y, scale: MIN };
    }

    // Left and right edges of whatever is not (nearly) white, as {from, to}; null for a blank page.
    function inkBounds(pixels, width, height) {
        let from = width, to = -1;
        for (let y = 0; y < height; y += 2) {
            for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4;
                if (pixels[i] < 235 || pixels[i + 1] < 235 || pixels[i + 2] < 235) {
                    if (x < from) from = x;
                    if (x > to) to = x;
                }
            }
        }
        return to < 0 ? null : { from: from, to: to + 1 };
    }

    // A phone can leave the page nudged or zoomed (typically after the keyboard closes), which would put the top
    // bar out of reach. view is the browser's visualViewport; null means the bar is fine where it is.
    function barPlace(view) {
        if (!view) return null;
        const x = Math.max(0, Math.round(view.offsetLeft)), y = Math.max(0, Math.round(view.offsetTop));
        const zoomed = view.scale > 1.01;
        return x || y || zoomed ? { x: x, y: y, width: zoomed ? Math.round(view.width) : null } : null;
    }

    // ---------------------------------------------------------------- the page
    const doc = root.document;
    let active = false;
    if (doc && root.matchMedia) {
        const query = new URLSearchParams(root.location.search).get("phone");
        active = isPhoneDevice({ query: query, coarse: root.matchMedia("(pointer: coarse)").matches,
            screenW: root.screen.width, screenH: root.screen.height });
        if (active) {
            doc.documentElement.classList.add("phone");
            const meta = doc.createElement("meta");
            meta.name = "viewport";
            // No viewport-fit=cover: the browser then keeps the whole page clear of the clock and the notch.
            meta.content = "width=device-width, initial-scale=1";
            doc.head.appendChild(meta);
        }
    }

    let hooks = {};
    let state = "closed";
    let sheet = null;
    let hinted = false;

    const el = (tag, attrs, html) => {
        const node = doc.createElement(tag);
        Object.entries(attrs || {}).forEach(([k, v]) => node.setAttribute(k, v));
        if (html !== undefined) node.innerHTML = html;
        return node;
    };
    const landscape = () => root.innerWidth > root.innerHeight;
    const heights = () => sheetHeights(root.innerHeight);

    function apply() {
        if (!sheet) return;
        sheet.dataset.state = state;
        sheet.style.height = state === "closed" ? "0px" : heights()[state] + "px";
        doc.documentElement.dataset.sheet = state;
    }

    function setState(next) {
        if (next === state) return;
        state = next;
        apply();
        if (hooks.redraw) { hooks.redraw(); root.setTimeout(hooks.redraw, 260); }
    }

    // Pixels of the tree hidden under the card (bottom) or beside it (right, in landscape), as it is now or,
    // with opening true, as it is about to be when someone is picked.
    function covered(opening) {
        let s = state;
        if (opening && (s === "closed" || s === "full")) s = "half";
        if (!active || !sheet || s === "closed") return { bottom: 0, right: 0 };
        if (landscape()) return { bottom: 0, right: sheet.offsetWidth || Math.min(380, root.innerWidth / 2) };
        return { bottom: heights()[s], right: 0 };
    }

    // Someone was picked: bring the card up (leaving a size the reader chose), starting at the top.
    function show() {
        if (!active || !sheet) return;
        sheet.scrollTop = 0;
        closeMenu();
        if (state === "closed" || state === "full") setState("half");
    }
    function hide() { if (active) setState("closed"); }

    function dragHandle(handle) {
        let start = null;
        handle.addEventListener("pointerdown", (ev) => {
            if (ev.target.closest("button") || landscape()) return;
            start = { y: ev.clientY, h: sheet.offsetHeight, t: ev.timeStamp, lastY: ev.clientY, lastT: ev.timeStamp, v: 0, moved: false };
            handle.setPointerCapture(ev.pointerId);
            sheet.classList.add("dragging");
        });
        handle.addEventListener("pointermove", (ev) => {
            if (!start) return;
            if (Math.abs(ev.clientY - start.y) > 6) start.moved = true;
            if (ev.timeStamp > start.lastT) start.v = (start.lastY - ev.clientY) / (ev.timeStamp - start.lastT);
            start.lastY = ev.clientY; start.lastT = ev.timeStamp;
            if (start.moved) sheet.style.height = Math.max(0, Math.min(heights().full, start.h + start.y - ev.clientY)) + "px";
        });
        const end = (ev) => {
            if (!start) return;
            const s = start; start = null;
            sheet.classList.remove("dragging");
            if (!s.moved) { setState(tapState(state)); return; }
            const velocity = ev.timeStamp - s.lastT > 120 ? 0 : s.v;       // held still before letting go: no fling
            const next = snapState(sheet.offsetHeight, velocity, heights());
            if (next === "closed") { dismiss(); return; }
            state = next; apply();
            if (hooks.redraw) root.setTimeout(hooks.redraw, 260);
        };
        handle.addEventListener("pointerup", end);
        handle.addEventListener("pointercancel", end);
    }

    function dismiss() {
        setState("closed");
        apply();                       // a drag may have left a height behind
        if (hooks.unpin) hooks.unpin();
    }

    // ---- keeping the top bar on screen
    let menu = null;
    function followScreen() {
        const bar = doc.getElementById("phoneBar");
        if (!bar) return;
        const place = barPlace(root.visualViewport);
        bar.style.transform = place ? "translate(" + place.x + "px, " + place.y + "px)" : "";
        bar.style.width = place && place.width ? place.width + "px" : "";
        bar.style.right = place && place.width ? "auto" : "";
        // the menu hangs from the right-hand edge, so when zoomed it moves with the right of what is visible
        const menuX = place ? place.x + (place.width ? place.width - doc.documentElement.clientWidth : 0) : 0;
        menu.style.transform = place ? "translate(" + menuX + "px, " + place.y + "px)" : "";
    }
    // After typing (signing in or searching), put the page back where it belongs.
    function settle() {
        root.setTimeout(() => {
            const typing = doc.activeElement;
            if (typing && typing.tagName === "INPUT" && typing.offsetParent !== null) return;
            root.scrollTo(0, 0);
            followScreen();
        }, 300);
    }

    // ---- the menu
    function closeMenu() { if (menu) menu.hidden = true; }
    function refreshMenu() {
        const gens = doc.getElementById("maxGenBox");
        const events = doc.getElementById("historyEventsBtn");
        const own = doc.getElementById("homeNote");       // shown by the page when the reader has chosen a home
        const reset = menu.querySelector("#phoneHomeReset");
        reset.hidden = own.hidden;
        reset.querySelector("span").textContent = doc.getElementById("homeNoteName").textContent;
        menu.querySelector("#phoneGens").textContent = gens.value;
        menu.querySelector("#phoneEvents").setAttribute("aria-pressed", String(events.classList.contains("on")));
        menu.querySelector("#phoneEvents span").textContent = events.classList.contains("on") ? "On" : "Off";
    }
    function onMenuClick(ev) {
        const hit = ev.target.closest("button");
        if (!hit) return;
        if (hit.id === "phoneHome") { closeMenu(); hide(); if (hooks.unpin) hooks.unpin(); doc.getElementById("homeRoot").click(); }
        else if (hit.id === "phoneHomeReset") { closeMenu(); doc.getElementById("resetHome").click(); }
        else if (hit.id === "phoneEvents") { doc.getElementById("historyEventsBtn").click(); refreshMenu(); }
        else if (hit.id === "phoneLogout") doc.getElementById("authButton").click();
        else if (hit.dataset.gens) {
            const box = doc.getElementById("maxGenBox");
            const next = Math.max(1, Math.min(30, Number(box.value) + Number(hit.dataset.gens)));
            if (next === Number(box.value)) return;
            box.value = next;
            box.dispatchEvent(new root.Event("change"));
            refreshMenu();
        }
    }

    // hooks: unpin() clears the picked person; redraw() redraws the tree.
    function init(given) {
        if (!active) return;
        hooks = given || {};
        sheet = doc.getElementById("rightPanel");

        const grab = el("div", { id: "sheetGrab" }, '<span class="sheetBar"></span><button type="button" id="sheetClose" aria-label="Close">&#10005;</button>');
        sheet.insertBefore(grab, sheet.firstChild);
        grab.insertBefore(doc.getElementById("infoActions"), grab.firstChild);     // beside the handle, so the name comes first
        grab.appendChild(doc.getElementById("viewActions"));                       // and at its other end
        doc.getElementById("makeRoot").innerHTML = '<i class="fa-solid fa-tree"></i> Tree from here';
        ["searchBox", "searchBoxLocation"].forEach((id) => {
            const box = doc.getElementById(id);
            box.setAttribute("spellcheck", "false");
            box.setAttribute("autocomplete", "off");
        });
        dragHandle(grab);
        grab.querySelector("#sheetClose").addEventListener("click", dismiss);

        const bar = el("div", { id: "phoneBar" });
        bar.appendChild(doc.getElementById("searchSection"));          // moving the node keeps its listeners
        const places = el("button", { type: "button", id: "phonePlaces", "aria-label": "Search by place", "aria-pressed": "false" }, '<i class="fa-solid fa-location-dot"></i>');
        const burger = el("button", { type: "button", id: "phoneMenuButton", "aria-label": "Menu" }, '<i class="fa-solid fa-bars"></i>');
        bar.appendChild(places);
        bar.appendChild(burger);
        doc.body.appendChild(bar);

        places.addEventListener("click", () => {
            const on = bar.classList.toggle("places");
            places.setAttribute("aria-pressed", String(on));
            places.setAttribute("aria-label", on ? "Search by name" : "Search by place");
            places.innerHTML = on ? '<i class="fa-solid fa-user"></i>' : '<i class="fa-solid fa-location-dot"></i>';
            doc.getElementById("suggestions").style.display = "none";
            doc.getElementById(on ? "searchBoxLocation" : "searchBox").focus();
        });
        doc.getElementById("searchBox").addEventListener("focus", () => { closeMenu(); hide(); });
        doc.getElementById("searchBoxLocation").addEventListener("focus", () => { closeMenu(); hide(); });
        doc.getElementById("suggestions").addEventListener("click", () => { if (doc.activeElement) doc.activeElement.blur(); });

        menu = el("div", { id: "phoneMenu" },
            '<button type="button" id="phoneHome"><i class="fa-solid fa-house"></i> Back to the start</button>' +
            '<button type="button" id="phoneHomeReset" hidden>Reset home (now <span></span>)</button>' +
            '<div class="phoneRow"><span>Generations</span><button type="button" data-gens="-1" aria-label="Fewer generations">&minus;</button><b id="phoneGens"></b><button type="button" data-gens="1" aria-label="More generations">+</button></div>' +
            '<button type="button" id="phoneEvents">World events: <span></span></button>' +
            '<button type="button" id="phoneLogout"><i class="fa-solid fa-right-from-bracket"></i> Log out</button>' +
            "<p>Tap a person to read about them. Pull the card up for more, or push it down to see their life on the timeline. Pinch to zoom and drag to move.</p>" +
            "<p>On a person\u2019s card, the house button makes them your starting person and the link button copies a link to them.</p>");
        menu.hidden = true;
        doc.body.appendChild(menu);
        menu.addEventListener("click", onMenuClick);
        burger.addEventListener("click", () => { menu.hidden = !menu.hidden; if (!menu.hidden) { hide(); if (hooks.unpin) hooks.unpin(); refreshMenu(); } });
        doc.getElementById("mynetwork").addEventListener("pointerdown", closeMenu);

        root.addEventListener("resize", () => { apply(); if (hooks.redraw) hooks.redraw(); });
        root.addEventListener("popstate", () => closeReader(false));
        if (root.visualViewport) ["resize", "scroll"].forEach((name) => root.visualViewport.addEventListener(name, followScreen));
        doc.addEventListener("focusout", settle);
        apply();
    }

    // A one-time line of help once the tree is on screen.
    function ready() {
        if (!active) return;
        const typing = doc.activeElement;           // the sign-in box may still hold the keyboard
        if (typing && typing.tagName === "INPUT" && typing.offsetParent === null) typing.blur();
        settle();
        if (hinted) return;
        hinted = true;
        try { if (root.localStorage.getItem("ft_phone_hint")) return; root.localStorage.setItem("ft_phone_hint", "1"); } catch (e) { /* show it */ }
        const hint = el("div", { id: "phoneHint" }, "Tap a person to read about them");
        doc.body.appendChild(hint);
        root.setTimeout(() => hint.remove(), 6000);
    }

    // ---- the document reader
    let reader = null;
    let readerRun = 0;

    function closeReader(goBack) {
        if (!reader) return;
        readerRun++;
        reader.remove();
        reader = null;
        if (goBack !== false && root.history.state && root.history.state.reader) root.history.back();
    }

    async function drawPages(pdf, body, zoom, run) {
        body.innerHTML = "";
        const width = body.clientWidth * zoom;
        const dpr = Math.min(root.devicePixelRatio || 1, 2);
        for (let n = 1; n <= pdf.numPages; n++) {
            const page = await pdf.getPage(n);
            if (run !== readerRun) return;
            const base = page.getViewport({ scale: 1 });
            // draw once, find where the ink is, then show that part at the width of the screen (margins trimmed)
            const full = el("canvas");
            const viewport = page.getViewport({ scale: (width * dpr * 1.3) / base.width });
            full.width = Math.round(viewport.width); full.height = Math.round(viewport.height);
            const ctx = full.getContext("2d", { willReadFrequently: true });
            ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, full.width, full.height);
            await page.render({ canvasContext: ctx, viewport: viewport }).promise;
            if (run !== readerRun) return;
            const ink = inkBounds(ctx.getImageData(0, 0, full.width, full.height).data, full.width, full.height) || { from: 0, to: full.width };
            const pad = Math.round(full.width * 0.025);
            const from = Math.max(0, ink.from - pad), to = Math.min(full.width, ink.to + pad);
            const shown = el("canvas");
            shown.width = Math.round(width * dpr);
            shown.height = Math.round(full.height * (shown.width / (to - from)));
            shown.style.width = width + "px";
            shown.getContext("2d").drawImage(full, from, 0, to - from, full.height, 0, 0, shown.width, shown.height);
            body.appendChild(shown);
            full.width = full.height = 0;                                 // give the memory back
        }
    }

    // url: the app's own /view address of a PDF.
    async function openPdf(url, title) {
        closeReader(false);
        const run = ++readerRun;
        reader = el("div", { id: "phoneReader", role: "dialog", "aria-modal": "true" },
            '<div class="readerHead"><button type="button" id="readerClose" aria-label="Close">&#10005;</button><span></span>' +
            '<button type="button" id="readerZoom" aria-pressed="false">Larger</button>' +
            '<a id="readerOpen" target="_blank" rel="noopener" aria-label="Open the file"><i class="fa-solid fa-up-right-from-square"></i></a></div>' +
            '<div class="readerBody"><p>Opening&hellip;</p></div>');
        reader.querySelector(".readerHead span").textContent = title || "Document";
        reader.querySelector("#readerOpen").href = url;
        doc.body.appendChild(reader);
        if (!(root.history.state && root.history.state.reader)) root.history.pushState({ reader: true }, "");   // Back closes it
        reader.querySelector("#readerClose").addEventListener("click", () => closeReader(true));
        const body = reader.querySelector(".readerBody");
        const zoomButton = reader.querySelector("#readerZoom");
        try {
            const pdf = await root.pdfjsLib.getDocument({ url: url }).promise;
            if (run !== readerRun) return;
            let zoom = 1;
            zoomButton.addEventListener("click", async () => {
                zoom = zoom === 1 ? 1.7 : 1;
                zoomButton.textContent = zoom === 1 ? "Larger" : "Fit";
                zoomButton.setAttribute("aria-pressed", String(zoom !== 1));
                await drawPages(pdf, body, zoom, ++readerRun);
            });
            await drawPages(pdf, body, zoom, run);
        } catch (err) {
            if (!reader || run !== readerRun) return;
            console.error("Could not read the document", err);
            body.innerHTML = "<p>This document could not be shown here. Use the button at the top right to open the file.</p>";
        }
    }

    return {
        active: active,
        isPhoneDevice: isPhoneDevice, sheetHeights: sheetHeights, snapState: snapState, tapState: tapState, openingView: openingView, inkBounds: inkBounds, barPlace: barPlace,
        init: init, show: show, hide: hide, covered: covered, ready: ready, openPdf: openPdf,
        state: () => state,
    };
});
