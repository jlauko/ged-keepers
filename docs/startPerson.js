// Who the tree opens on and where Home goes: links to one person, and each reader's own starting person
// (remembered by their browser). Pure; tested in backend/test/startPerson.test.js.
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.StartPerson = api;
})(typeof self !== "undefined" ? self : this, function () {

    const TREE = /^[a-z0-9_-]{1,64}$/;
    const BARE_ID = /^[A-Za-z0-9_-]{1,64}$/;       // an individual's id without its @ signs

    const bare = (id) => String(id || "").trim().replace(/^@|@$/g, "");
    const cleanName = (name) => String(name || "").replace(/\//g, "").replace(/\s+/g, " ").trim();

    function nameOf(data, id) {
        const person = data && data.individuals && data.individuals[id];
        return person ? cleanName(person.name) || "an unnamed person" : "";
    }

    // A link carries the tree's name and the person's id after the "#", never a name; the part after "#" is not
    // sent to the web host. Whoever opens it still has to log in.
    function linkTo(page, tree, personId) {
        const base = String(page).split("#")[0].split("?")[0];
        return base + "#tree=" + encodeURIComponent(tree) + "&person=" + encodeURIComponent(bare(personId));
    }

    // {tree, personId} from the part of an address after "#", or null when it is not a link to a person.
    function readLink(hash) {
        const query = new URLSearchParams(String(hash || "").replace(/^#/, ""));
        const person = bare(query.get("person"));
        if (!BARE_ID.test(person)) return null;
        const tree = String(query.get("tree") || "").trim().toLowerCase();
        return { tree: TREE.test(tree) ? tree : "", personId: "@" + person + "@" };
    }

    // Where Home goes: the reader's own choice while that person is in the tree, otherwise the tree's default
    // (by id, then by name, then anyone, so that some tree is always drawn). lost: a choice that cannot be found.
    // except: someone who is about to leave the tree.
    function homeFor(data, chosen, defaults, except) {
        const people = (data && data.individuals) || {};
        const here = (id) => !!id && id !== except && !!people[id];
        if (here(chosen)) return { id: chosen, own: true, lost: false };
        const ids = Object.keys(people);
        const id = here(defaults.id) ? defaults.id
            : ids.find((i) => i !== except && people[i].name === defaults.name) || ids.find((i) => i !== except) || null;
        return { id: id, own: false, lost: !!chosen && chosen !== except };
    }

    // What to remember when someone is set as home: nothing at all for the tree's own default.
    const toRemember = (id, defaultId) => (id && id !== defaultId ? id : null);

    // What the tree opens on. {rootId, pinId, message}: a person from a link is also picked out.
    function opening(data, home, link, tree) {
        const start = { rootId: home.id, pinId: null, message: "" };
        const instead = "so this opened on " + nameOf(data, home.id) + ".";
        if (link && link.tree && link.tree !== tree) {
            start.message = 'That link is for the "' + link.tree + '" family tree, ' + instead;
        } else if (link && data.individuals[link.personId]) {
            start.rootId = start.pinId = link.personId;
        } else if (link) {
            start.message = "The person in that link is no longer in the tree, " + instead;
        } else if (home.lost) {
            start.message = "Your home person is no longer in the tree, " + instead;
        }
        return start;
    }

    return { linkTo: linkTo, readLink: readLink, homeFor: homeFor, toRemember: toRemember, opening: opening, nameOf: nameOf };
});
