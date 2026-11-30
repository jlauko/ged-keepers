// Mongo operations for residences and marriages entered in the app (see
// "Residences and marriages" in design/tree-editing.md). Pure rules are in
// lib/lifeEvents.js. Each entry is one TreeEdit row; the rows that are pending
// or entered are laid over TreeData.individuals.<id>.residences and the
// person's PersonalEvent, live (sync) and on every GEDCOM import.
const crypto = require("crypto");
const TreeData = require("../models/TreeData");
const PersonalEvent = require("../models/PersonalEvent");
const TreeEdit = require("../models/TreeEdit");
const T = require("./treeEdits");
const L = require("./lifeEvents");
const { EditError } = require("./editError");

const APPLIED = ["pending", "entered"]; // a row in conflict leaves Ancestry's value showing
const newEditId = () => crypto.randomBytes(8).toString("hex");
const stamp = (status, by, note) => ({ status, at: new Date().toISOString(), by: by || "", note: note || "" });
const strip = (doc) => {
  if (!doc) return doc;
  const { _id, __v, ...rest } = doc;
  return rest;
};

async function openRows(tree) {
  return TreeEdit.find({ tree, type: { $in: L.LIFE_TYPES }, status: { $in: T.OPEN_STATUSES } }).sort({ createdAt: 1 }).lean();
}
const touches = (row, ids) => L.rowPeople(row).some((id) => ids.includes(id));

async function loadPeople(tree, ids) {
  const sel = Object.fromEntries(ids.map((id) => [`individuals.${id}`, 1]));
  const doc = await TreeData.findOne({ tree }).select(sel).lean();
  const individuals = {};
  for (const id of ids) {
    const ind = doc && doc.individuals && doc.individuals[id];
    if (ind) individuals[id] = ind;
  }
  const personalEvents = {};
  for (const id of Object.keys(individuals)) {
    const pe = await PersonalEvent.findOne({ tree, personId: id }).lean();
    personalEvents[id] = { name: (pe && pe.name) || individuals[id].name || "", events: (pe && pe.events) || [] };
  }
  return { individuals, personalEvents };
}

// Rewrites the residences and timeline of `ids` from the rows now applied.
// -> { individuals, personalEvents } for those people.
async function sync(tree, ids, { restore = [] } = {}) {
  const rows = (await openRows(tree)).filter((r) => APPLIED.includes(r.status) && touches(r, ids));
  // someone sharing a marriage entry has to be rewritten with them
  const everyone = [...new Set([...ids, ...rows.flatMap(L.rowPeople), ...restore.flatMap(L.rowPeople)])];
  const all = (await openRows(tree)).filter((r) => APPLIED.includes(r.status) && touches(r, everyone));
  const data = await loadPeople(tree, everyone);
  L.applyLifeEvents(data, all, everyone, { restore });
  for (const id of Object.keys(data.individuals)) {
    await TreeData.updateOne({ tree }, { $set: { [`individuals.${id}.residences`]: data.individuals[id].residences } });
    const pe = data.personalEvents[id];
    await PersonalEvent.updateOne({ tree, personId: id }, { $set: { tree, personId: id, name: pe.name, events: pe.events } }, { upsert: true });
  }
  for (const r of all) {
    if (r.type === "addMarriage") await TreeEdit.updateOne({ tree, editId: r.editId }, { $set: { payload: r.payload } });
  }
  return data;
}

// Called whenever added people are rebuilt (their records start out empty again).
async function resyncSynthetic(tree) {
  const rows = (await openRows(tree)).filter((r) => APPLIED.includes(r.status));
  const ids = [...new Set(rows.filter((r) => L.rowPeople(r).some((id) => /^@S\d+@$/.test(id))).flatMap(L.rowPeople))];
  if (ids.length) await sync(tree, ids);
}

const common = (tree, meta) => ({
  tree,
  note: String(meta.note || "").slice(0, 1000),
  source: String(meta.source || "").slice(0, 500),
  editor: String(meta.editor || "").slice(0, 80),
});

async function insertAndSync(tree, row, ids, opts) {
  await TreeEdit.insertMany([row]);
  try {
    return await sync(tree, ids, opts);
  } catch (err) {
    await TreeEdit.deleteMany({ tree, editId: row.editId }).catch(() => {});
    await sync(tree, ids).catch(() => {});
    throw new EditError(500, "Could not save the entry, so nothing was changed: " + err.message);
  }
}

// input: { date, place, address }
async function addResidence(tree, personId, input, meta = {}) {
  const { individuals } = await loadPeople(tree, [personId]);
  const ind = individuals[personId];
  if (!ind) throw new EditError(404, `No person ${personId} in tree "${tree}".`);
  const v = L.validateResidence(input);
  if (!v.ok) throw new EditError(400, "Some values are not valid.", v.errors);
  const year = L.yearOf(v.value.date);
  const same = (ind.residences || []).find(
    (r) => L.yearOf(r.date) === year && L.townKey(r.place) === L.townKey(v.value.place) && String(r.address || "").toLowerCase() === String(v.value.address || "").toLowerCase()
  );
  if (same) throw new EditError(409, `${ind.name || personId} already has a residence there in ${year}.`);

  const row = {
    ...common(tree, meta), editId: newEditId(), type: "addResidence", personId, personName: ind.name || "", field: "residence",
    baseValue: null, before: null, after: v.value, status: "pending", payload: {}, statusHistory: [stamp("pending", meta.editor, "created")],
  };
  const data = await insertAndSync(tree, row, [personId]);
  return { edit: row, ...data, warnings: v.warnings };
}

const sameCouple = (row, a, b) =>
  row.type === "addMarriage" && ((row.personId === a && row.after.spouseId === b) || (row.personId === b && row.after.spouseId === a));

// input: { spouseId, date, place }. Also corrects a marriage already recorded.
async function addMarriage(tree, personId, input, meta = {}) {
  const spouseId = input && input.spouseId;
  if (!spouseId) throw new EditError(400, "Choose the spouse.");
  const doc = await TreeData.findOne({ tree }).select({ spousesOf: 1, families: 1 }).lean();
  const data = await loadPeople(tree, [personId, spouseId]);
  const ind = data.individuals[personId];
  const spouse = data.individuals[spouseId];
  if (!ind) throw new EditError(404, `No person ${personId} in tree "${tree}".`);
  if (!spouse) throw new EditError(404, `No person ${spouseId} in tree "${tree}".`);
  if (!(((doc && doc.spousesOf) || {})[personId] || []).includes(spouseId)) {
    throw new EditError(400, `${spouse.name || spouseId} is not listed as a spouse of ${ind.name || personId}. Link them first with Add Relative.`);
  }
  const v = L.validateMarriage(input);
  if (!v.ok) throw new EditError(400, "Some values are not valid.", v.errors);

  const prior = (await openRows(tree)).find((r) => sameCouple(r, personId, spouseId));
  const base = prior
    ? prior.baseValue
    : L.importedMarriage({ individuals: data.individuals, families: (doc && doc.families) || {}, personalEvents: data.personalEvents }, personId, spouseId);
  const backToAncestry = L.marriageMatches(v.value, base);
  if (backToAncestry && !prior) throw new EditError(409, `Ancestry already records this marriage as ${L.describeMarriage(base)}.`);

  const status = backToAncestry ? "reverted" : "pending";
  const row = {
    ...common(tree, meta), editId: newEditId(), type: "addMarriage", personId, personName: ind.name || "", field: "marriage",
    baseValue: base, before: null, after: { spouseId, spouseName: spouse.name || "", ...v.value }, status,
    payload: { replaced: {} }, statusHistory: [stamp(status, meta.editor, "created")],
  };
  if (prior) {
    await TreeEdit.updateOne(
      { tree, editId: prior.editId },
      { $set: { status: "superseded", supersededBy: row.editId }, $push: { statusHistory: stamp("superseded", meta.editor, `replaced by ${row.editId}`) } }
    );
  }
  const synced = await insertAndSync(tree, row, [personId, spouseId], { restore: prior ? [prior] : [] });
  return { edit: row, ...synced, warnings: v.warnings };
}

// Called from PUT /edits/:tree/:editId.
async function setLifeStatus(tree, edit, action, { by, note } = {}) {
  const need = (...s) => {
    if (!s.includes(edit.status)) throw new EditError(409, `Cannot ${action} an item that is "${edit.status}".`);
  };
  const set = (status, n, more = {}) =>
    TreeEdit.updateOne({ tree, editId: edit.editId }, { $set: { status, ...more }, $push: { statusHistory: stamp(status, by, n || note) } });
  const ids = L.rowPeople(edit);

  if (action === "markEntered") {
    need("pending");
    await set("entered");
  } else if (action === "markPending") {
    need("entered");
    await set("pending");
  } else if (action === "keepAncestry") {
    need("conflict");
    await set("dismissed", note || "kept Ancestry's value");
  } else if (action === "reapplyMine") {
    need("conflict");
    if (edit.conflictReason === "not-in-import") throw new EditError(409, "That person is not in the tree.");
    await set("pending", note || "re-applied over Ancestry's value", { baseValue: edit.ancestryValue || null, conflictReason: "", payload: { replaced: {} } });
    await sync(tree, ids);
  } else if (action === "revert") {
    need("pending", "entered", "conflict");
    await set("reverted", note || "taken back");
    // a row in conflict is not showing, so there is nothing of its to put back
    await sync(tree, ids, { restore: edit.status === "conflict" ? [] : [edit] });
  } else {
    throw new EditError(400, `Cannot ${action} a residence or marriage.`);
  }
  return strip(await TreeEdit.findOne({ tree, editId: edit.editId }).lean());
}

// After an added person or link is taken back: entries that hang off them go too.
async function pruneOrphans(tree, by) {
  const rows = await openRows(tree);
  if (!rows.length) return 0;
  const doc = await TreeData.findOne({ tree }).select({ individuals: 1, spousesOf: 1 }).lean();
  const people = (doc && doc.individuals) || {};
  const spouses = (doc && doc.spousesOf) || {};
  const orphan = (r) =>
    L.rowPeople(r).some((id) => !people[id] && /^@S\d+@$/.test(id)) ||
    (r.type === "addMarriage" && !(spouses[r.personId] || []).includes(r.after.spouseId));
  const gone = rows.filter(orphan);
  for (const r of gone) {
    await TreeEdit.updateOne(
      { tree, editId: r.editId },
      { $set: { status: "reverted" }, $push: { statusHistory: stamp("reverted", by, "the person or link it belonged to was removed") } }
    );
  }
  if (gone.length) await sync(tree, [...new Set(gone.flatMap(L.rowPeople))], { restore: gone });
  return gone.length;
}

// ---- GEDCOM import ----

// Reads only. addPlan (lib/additions.js) says which added people this import has
// matched and which are carried over. -> null when there is nothing open.
async function planLifeImport(tree, parsed, addPlan) {
  const rows = await openRows(tree);
  if (!rows.length) return null;
  const carried = new Set(((addPlan && addPlan.keepPersons) || []).map((p) => p.personId));
  return L.planLifeEvents(rows, parsed, (addPlan && addPlan.map) || {}, carried);
}

function summarizeLife(plan) {
  if (!plan) return null;
  const item = (p) => ({
    editId: p.row.editId,
    person: p.row.personName || p.row.personId,
    kind: p.row.type === "addMarriage" ? "marriage" : "residence",
    entry: L.describeEntry(p.row),
    ancestry: p.importedValue ? L.describeMarriage(p.importedValue) : null,
    reason: p.reason || null,
  });
  return {
    reapply: plan.filter((p) => p.outcome === "reapply").length,
    confirmed: plan.filter((p) => p.outcome === "confirmed").map(item),
    conflicts: plan.filter((p) => p.outcome === "conflict").map(item),
  };
}

// Lays the entries Ancestry still lacks over the parsed import. Mutates `parsed`.
function applyLifePlan(plan, parsed) {
  if (!plan) return;
  const rows = plan.filter((p) => p.outcome === "reapply").map((p) => p.row);
  if (!rows.length) return;
  L.applyLifeEvents(parsed, rows, [...new Set(rows.flatMap(L.rowPeople))], { fresh: true });
}

// After the new TreeData has been saved.
async function commitLife(tree, plan, by = "GEDCOM import") {
  if (!plan) return null;
  const out = { reapplied: 0, confirmed: 0, conflicts: 0 };
  for (const p of plan) {
    const { row } = p;
    const update = { $set: { personId: row.personId, after: row.after } };
    const move = (status, note, more = {}) => {
      Object.assign(update.$set, { status }, more);
      update.$push = { statusHistory: stamp(status, by, note) };
    };
    if (p.outcome === "confirmed") {
      move("confirmed", "Ancestry now has this");
      out.confirmed++;
    } else if (p.outcome === "conflict") {
      if (row.status !== "conflict" || JSON.stringify(row.ancestryValue || null) !== JSON.stringify(p.importedValue || null)) {
        move("conflict", p.reason === "not-in-import" ? "person not in this import" : "Ancestry has a different marriage record", {
          ancestryValue: p.importedValue || null, conflictReason: p.reason,
        });
      }
      out.conflicts++;
    } else {
      update.$set.payload = row.payload || {};
      if (row.status === "conflict") move("pending", "Ancestry is back to what it said before", { conflictReason: "" });
      out.reapplied++;
    }
    await TreeEdit.updateOne({ tree, editId: row.editId }, update);
  }
  return out;
}

module.exports = {
  openRows,
  sync,
  resyncSynthetic,
  addResidence,
  addMarriage,
  setLifeStatus,
  pruneOrphans,
  planLifeImport,
  summarizeLife,
  applyLifePlan,
  commitLife,
};
