// Integration test for hand edits + GEDCOM-import reconciliation.
//   node test/integration.js                       -> in-memory models (test/fakeModels.js), no database needed
//   TEST_MONGODB_URI="mongodb+srv://.../ged-keepers-edits-test?..." node test/integration.js
//                                                  -> a THROWAWAY real database (its name must contain "test";
//                                                     it is dropped at the end). Never point this at the live one.
const assert = require("node:assert/strict");
const USE_FAKE = !process.env.TEST_MONGODB_URI;
const mongoose = require("mongoose");
if (USE_FAKE) require("./fakeModels").install(["TreeData", "PersonalEvent", "LocationGroups", "TreeEdit", "NodeInfo", "EdgeInfo"]);
const { importGedcom } = require("../gedcomImport");
const { saveTreeData } = require("../lib/saveTreeData");
const pe = require("../lib/personEdits");
const TreeData = require("../models/TreeData");
const PersonalEvent = require("../models/PersonalEvent");
const LocationGroups = require("../models/LocationGroups");
const TreeEdit = require("../models/TreeEdit");


function ged(people) {
  const lines = ["0 HEAD", "1 CHAR UTF-8"];
  for (const p of people) {
    lines.push(`0 ${p.id} INDI`, `1 NAME ${p.name}`, "1 SEX " + (p.sex || "M"));
    lines.push("1 BIRT");
    if (p.bd) lines.push(`2 DATE ${p.bd}`);
    if (p.bp) lines.push(`2 PLAC ${p.bp}`);
  }
  lines.push("0 TRLR");
  return lines.join("\n") + "\n";
}
const NY = "Buffalo, Erie, New York, USA";
const SK = "Liskova, Ruzomberok, Slovakia";
const base = [
  { id: "@I1@", name: "Pat /Smith/", bd: "1 JAN 1900", bp: NY },
  { id: "@I2@", name: "Sam /Smith/", bd: "2 FEB 1901", bp: NY },
  { id: "@I3@", name: "Kim /Smith/", bd: "3 MAR 1902", bp: NY },
  { id: "@I4@", name: "Lee /Jones/", bd: "4 APR 1903", bp: SK },
];
const T = "edits-test-tree";

(async () => {
  if (USE_FAKE) {
    console.log("using in-memory models");
  } else {
    await mongoose.connect(process.env.TEST_MONGODB_URI);
    const dbName = mongoose.connection.name;
    assert.ok(/test/i.test(dbName), `refusing to run against database "${dbName}"`);
    console.log("using throwaway database", dbName);
  }
  try {
    await saveTreeData(T, importGedcom(ged(base)));
    let lg = await LocationGroups.findOne({ tree: T }).lean();
    assert.deepEqual(lg.birth["New York"].sort(), ["@I1@", "@I2@", "@I3@"]);

    // 1. edit: Kim's birthplace to Slovakia, birth date corrected
    let r = await pe.applyPersonEdit(T, "@I3@", { birthplace: SK, birthdate: "3 mar 1903" }, { editor: "Joe", note: "census", source: "1910 census" });
    assert.equal(r.edits.length, 2);
    assert.ok(r.edits.every((e) => e.status === "pending"));
    let td = await TreeData.findOne({ tree: T }).lean();
    assert.equal(td.individuals["@I3@"].birthplace, SK);
    assert.equal(td.individuals["@I3@"].birthdate, "3 MAR 1903");
    let ev = (await PersonalEvent.findOne({ tree: T, personId: "@I3@" }).lean()).events.find((e) => e.type === "Birth");
    assert.equal(ev.startYear, 1903);
    assert.equal(ev.location, SK);
    lg = await LocationGroups.findOne({ tree: T }).lean();
    assert.equal(lg.birth["New York"], undefined, "NY group shrinks below the minimum and disappears");
    console.log("ok: live edit updates individual, event, groups, log");

    // 2. second edit to the same field supersedes the first; reverting to Ancestry's value leaves nothing open
    r = await pe.applyPersonEdit(T, "@I3@", { birthdate: "4 MAR 1903" }, { editor: "Joe" });
    let open = await pe.listEdits(T, { status: "open", personId: "@I3@" });
    assert.equal(open.filter((e) => e.field === "birthdate").length, 1);
    assert.equal(open.find((e) => e.field === "birthdate").baseValue, "3 MAR 1902");
    const sup = await TreeEdit.findOne({ tree: T, field: "birthdate", status: "superseded" }).lean();
    assert.ok(sup && sup.supersededBy);
    r = await pe.applyPersonEdit(T, "@I3@", { birthdate: "3 MAR 1902" }, { editor: "Joe", note: "changed my mind" });
    assert.equal(r.edits[0].status, "reverted");
    open = await pe.listEdits(T, { status: "open", personId: "@I3@" });
    assert.equal(open.filter((e) => e.field === "birthdate").length, 0);
    console.log("ok: supersede and revert");

    // 3. validation errors do not write anything
    await assert.rejects(pe.applyPersonEdit(T, "@I3@", { sex: "Q" }, {}), /not valid/);
    await assert.rejects(pe.applyPersonEdit(T, "@I999@", { name: "x" }, {}), /No person/);
    // unchanged value logs nothing
    r = await pe.applyPersonEdit(T, "@I3@", { name: td.individuals["@I3@"].name }, {});
    assert.equal(r.unchanged, true);
    console.log("ok: validation");

    // 4. more edits for the import scenarios
    await pe.applyPersonEdit(T, "@I1@", { birthdate: "5 JAN 1900" }, { editor: "Joe", source: "baptism" }); // Ancestry will still say 1 JAN 1900 -> reapply
    await pe.applyPersonEdit(T, "@I2@", { birthdate: "9 FEB 1901" }, { editor: "Joe" }); // Ancestry will be fixed to match -> confirmed
    await pe.applyPersonEdit(T, "@I4@", { name: "Leigh Jones" }, { editor: "Joe" }); // person 4 vanishes in the next import -> conflict (not-in-import)
    await pe.applyPersonEdit(T, "@I4@", { deathdate: "1 JAN 1970" }, { editor: "Joe" }); // likewise

    const next = base.filter((p) => p.id !== "@I4@").map((p) => ({ ...p }));
    next.find((p) => p.id === "@I2@").bd = "9 FEB 1901";
    next.push({ id: "@I5@", name: "Zed /New/", bd: "1 JAN 1950", bp: NY });
    const parsed = importGedcom(ged(next));
    const plan = await pe.planImport(T, parsed);
    const summary = pe.summarize(plan);
    assert.equal(summary.reapply, 2); // I1 birthdate and I3 birthplace: Ancestry still has the base values
    assert.equal(summary.confirmed, 1); // I2 birthdate: Ancestry now matches the edit
    assert.equal(summary.conflicts.length, 2); // I4's two edits: person not in the new import
    console.log("ok: plan", JSON.stringify({ reapply: summary.reapply, confirmed: summary.confirmed, conflicts: summary.conflicts.map((c) => c.person + ":" + c.field + ":" + c.reason) }));

    pe.applyPlan(plan, parsed);
    await saveTreeData(T, parsed);
    const res = await pe.commitPlan(T, plan);
    assert.equal(res.confirmed, 1);
    td = await TreeData.findOne({ tree: T }).lean();
    assert.equal(td.individuals["@I1@"].birthdate, "5 JAN 1900", "edit survived the import");
    assert.equal(td.individuals["@I2@"].birthdate, "9 FEB 1901");
    const confirmed = await TreeEdit.find({ tree: T, status: "confirmed" }).lean();
    assert.equal(confirmed.length, 1);
    assert.equal(confirmed[0].personId, "@I2@");
    const conflicts = await TreeEdit.find({ tree: T, status: "conflict" }).lean();
    console.log("ok: import reconciled; conflicts:", conflicts.map((c) => `${c.personId}.${c.field}(${c.conflictReason})`).join(", "));

    // 5. conflict resolution on a person that still exists: Ancestry changed I3's place after our edit
    const next2 = next.map((p) => ({ ...p }));
    next2.find((p) => p.id === "@I3@").bp = "Elsewhere, Ohio, USA";
    const parsed2 = importGedcom(ged(next2));
    const plan2 = await pe.planImport(T, parsed2);
    pe.applyPlan(plan2, parsed2);
    await saveTreeData(T, parsed2);
    await pe.commitPlan(T, plan2);
    td = await TreeData.findOne({ tree: T }).lean();
    const c3 = await TreeEdit.findOne({ tree: T, personId: "@I3@", field: "birthplace", status: "conflict" }).lean();
    assert.ok(c3, "birthplace edit is flagged as a conflict");
    assert.equal(td.individuals["@I3@"].birthplace, "Elsewhere, Ohio, USA", "Ancestry's value is kept on conflict");
    assert.equal(c3.ancestryValue, "Elsewhere, Ohio, USA");
    // re-apply mine
    await pe.setEditStatus(T, c3.editId, "reapplyMine", { by: "Joe" });
    td = await TreeData.findOne({ tree: T }).lean();
    assert.equal(td.individuals["@I3@"].birthplace, SK);
    const again = await TreeEdit.findOne({ tree: T, editId: c3.editId }).lean();
    assert.equal(again.status, "pending");
    assert.equal(again.baseValue, "Elsewhere, Ohio, USA");
    // a pending edit can be marked entered and reverted
    const e1 = (await pe.listEdits(T, { status: "pending", personId: "@I1@" }))[0];
    await pe.setEditStatus(T, e1.editId, "markEntered", { by: "Joe" });
    await assert.rejects(pe.setEditStatus(T, e1.editId, "markEntered", {}), /Cannot/);
    await pe.setEditStatus(T, e1.editId, "revert", { by: "Joe" });
    td = await TreeData.findOne({ tree: T }).lean();
    assert.equal(td.individuals["@I1@"].birthdate, "1 JAN 1900");
    console.log("ok: conflict handling, re-apply, mark entered, revert");

    // 6. phase B: audit entries are logged, kept out of the "needs attention" list, and filterable per person
    const audit = require("../lib/auditLog");
    const entries = audit.diffNodeInfo(
      { summary: "", biography: "Old", attachments: [] },
      { summary: "A line", biography: "New text", attachments: [{ name: "Census", filename: "c.pdf", uploadedAt: "t1" }] }
    );
    assert.deepEqual(entries.map((e) => e.field), ["bio-summary", "bio-biography", "attachment-added"]);
    const rows = await audit.logEntries(T, "@I1@", entries, { editor: "Joe" });
    assert.equal(rows.length, 3);
    assert.ok(rows.every((r) => r.status === "logged" && r.personName === "Pat Smith"), "person name filled in from the tree");
    const logged = await pe.listEdits(T, { status: "logged" });
    assert.equal(logged.length, 3);
    const openNow = await pe.listEdits(T, { status: "open" });
    assert.ok(openNow.every((e) => e.status !== "logged"), "audit entries never show as needing attention");
    const history = await pe.listEdits(T, { status: "all", personId: "@I1@" });
    assert.ok(history.some((e) => e.type === "field") && history.some((e) => e.type === "attachment") && history.some((e) => e.type === "bio"));
    // logQuietly must not throw even when the write fails
    const real = TreeEdit.insertMany;
    TreeEdit.insertMany = async () => { throw new Error("disk full"); };
    assert.deepEqual(await audit.logQuietly(T, "@I1@", entries, {}), []);
    TreeEdit.insertMany = real;
    // an audit entry cannot be driven through the Ancestry status actions
    await assert.rejects(pe.setEditStatus(T, rows[0].editId, "markEntered", {}), /Cannot/);
    // and a reimport ignores them
    const parsed3 = importGedcom(ged(next2));
    const plan3 = await pe.planImport(T, parsed3);
    assert.ok(plan3.every((p) => p.edit.type === "field"));
    console.log("ok: phase B audit entries");

    // 7. phase C: add people and relationships, survive and be matched by a reimport
    const NodeInfo = require("../models/NodeInfo");
    const EdgeInfo = require("../models/EdgeInfo");
    const T2 = "additions-test-tree";
    const gedF = (people, fams) => {
      const lines = ["0 HEAD", "1 CHAR UTF-8"];
      for (const p of people) {
        lines.push(`0 ${p.id} INDI`, `1 NAME ${p.name}`, `1 SEX ${p.sex}`, "1 BIRT", `2 DATE ${p.bd}`);
        if (p.bp) lines.push(`2 PLAC ${p.bp}`);
      }
      for (const f of fams) {
        lines.push(`0 ${f.id} FAM`);
        if (f.h) lines.push(`1 HUSB ${f.h}`);
        if (f.w) lines.push(`1 WIFE ${f.w}`);
        for (const c of f.c || []) lines.push(`1 CHIL ${c}`);
      }
      lines.push("0 TRLR");
      return lines.join("\n") + "\n";
    };
    const people2 = [
      { id: "@I1@", name: "Pat /Smith/", sex: "M", bd: "1 JAN 1900" },
      { id: "@I2@", name: "Sam /Jones/", sex: "F", bd: "2 FEB 1902" },
      { id: "@I3@", name: "Kim /Smith/", sex: "F", bd: "3 MAR 1925", bp: SK },
      { id: "@I4@", name: "Old /Smith/", sex: "M", bd: "4 APR 1870" },
    ];
    const fams2 = [{ id: "@F1@", h: "@I1@", w: "@I2@", c: ["@I3@"] }];
    await saveTreeData(T2, importGedcom(gedF(people2, fams2)));

    // 7a. add a child (with the other parent), a spouse, and a father for someone with no parents
    let a = await pe.addRelative(T2, { anchorId: "@I1@", relation: "child", otherParentId: "@I2@", person: { name: "Zed Smith", sex: "m", birthdate: "1 jan 1950", birthplace: SK }, editor: "Joe", source: "family bible" });
    assert.equal(a.personId, "@S1@");
    assert.equal(a.edits.length, 2);
    assert.ok(a.edits.every((e) => e.status === "pending"));
    td = await TreeData.findOne({ tree: T2 }).lean();
    assert.equal(td.individuals["@S1@"].synthetic, true);
    assert.equal(td.individuals["@S1@"].birthdate, "1 JAN 1950");
    assert.deepEqual(td.parentsOf["@S1@"], ["@I1@", "@I2@"]);
    assert.deepEqual(td.families["@F1@"].children, ["@I3@"], "Ancestry's family is untouched");
    assert.equal((await PersonalEvent.findOne({ tree: T2, personId: "@S1@" }).lean()).events[0].startYear, 1950);
    const w = await pe.addRelative(T2, { anchorId: "@S1@", relation: "spouse", person: { name: "Wen Li", sex: "F", birthdate: "1952" }, editor: "Joe" });
    assert.equal(w.personId, "@S2@");
    const el = await pe.addRelative(T2, { anchorId: "@I4@", relation: "father", person: { name: "Elder Smith" }, editor: "Joe" });
    td = await TreeData.findOne({ tree: T2 }).lean();
    assert.equal(td.individuals[el.personId].sex, "M", "a father is male");
    assert.deepEqual(td.spousesOf["@S1@"], ["@S2@"]);
    await assert.rejects(pe.addRelative(T2, { anchorId: "@I3@", relation: "mother", person: { name: "Second Mom" } }), /already has a mother/);
    await assert.rejects(pe.addRelative(T2, { anchorId: "@I3@", relation: "child", person: { name: "" } }), /not valid/);
    await assert.rejects(pe.addRelative(T2, { anchorId: "@I999@", relation: "child", person: { name: "X" } }), /No person/);
    console.log("ok: add child, spouse, father; refuses a second mother and bad input");

    // 7b. editing an added person changes its record, not a Ancestry field edit
    r = await pe.applyPersonEdit(T2, "@S1@", { birthdate: "2 JAN 1950" }, { editor: "Joe" });
    td = await TreeData.findOne({ tree: T2 }).lean();
    assert.equal(td.individuals["@S1@"].birthdate, "2 JAN 1950");
    assert.equal((await TreeEdit.findOne({ tree: T2, type: "addPerson", personId: "@S1@" }).lean()).after.birthdate, "2 JAN 1950");
    assert.equal((await TreeEdit.find({ tree: T2, type: "field" }).lean()).length, 0);
    console.log("ok: editing an added person");

    // 7c. an import that does not have them keeps them; one that does (Zed, entered by hand in Ancestry) re-keys the notes
    await NodeInfo.insertMany([{ tree: T2, nodeId: "@S1@", biography: "Zed's notes", attachments: [] }]);
    await EdgeInfo.insertMany([{ tree: T2, edgeId: "@I1@-@S1@", from: "@I1@", to: "@S1@", evidence: [{ text: "bible" }] }]);
    const zedRow = await TreeEdit.findOne({ tree: T2, type: "addPerson", personId: "@S1@" }).lean();
    await pe.setEditStatus(T2, zedRow.editId, "markEntered", { by: "Joe" });

    let parsedA = importGedcom(gedF(people2, fams2)); // unchanged Ancestry
    let planA = await pe.planAdditions(T2, parsedA);
    let sumA = pe.summarizeAdditions(planA);
    assert.equal(sumA.carried, 3);
    assert.equal(sumA.remapped.length, 0);
    pe.applyAdditionsPlan(planA, parsedA);
    await saveTreeData(T2, parsedA);
    await pe.commitAdditions(T2, planA);
    td = await TreeData.findOne({ tree: T2 }).lean();
    assert.ok(td.individuals["@S1@"] && td.individuals["@S2@"] && td.individuals[el.personId], "added people survive an import that lacks them");
    assert.deepEqual(td.parentsOf["@S1@"], ["@I1@", "@I2@"]);
    assert.ok((await LocationGroups.findOne({ tree: T2 }).lean()));
    console.log("ok: additions survive a reimport");

    const people3 = [...people2, { id: "@I20@", name: "Zed /Smith/", sex: "M", bd: "2 JAN 1950", bp: SK }];
    const fams3 = [{ id: "@F1@", h: "@I1@", w: "@I2@", c: ["@I3@", "@I20@"] }];
    let parsedB = importGedcom(gedF(people3, fams3));
    let planB = await pe.planAdditions(T2, parsedB);
    sumA = pe.summarizeAdditions(planB);
    assert.deepEqual(sumA.remapped.map((x) => [x.personId, x.nativeId]), [["@S1@", "@I20@"]]);
    assert.equal(sumA.linksConfirmed, 1, "Zed's child link is already in Ancestry's family");
    pe.applyAdditionsPlan(planB, parsedB);
    await saveTreeData(T2, parsedB);
    const cb = await pe.commitAdditions(T2, planB);
    assert.equal(cb.remapped, 1);
    td = await TreeData.findOne({ tree: T2 }).lean();
    assert.equal(td.individuals["@S1@"], undefined, "the synthetic Zed is gone");
    assert.ok(td.individuals["@S2@"].synthetic, "Wen is still hand-added");
    assert.deepEqual(td.spousesOf["@I20@"], ["@S2@"], "Wen is now Zed's spouse by Zed's Ancestry id");
    assert.equal(await NodeInfo.findOne({ tree: T2, nodeId: "@S1@" }).lean(), null);
    assert.equal((await NodeInfo.findOne({ tree: T2, nodeId: "@I20@" }).lean()).biography, "Zed's notes");
    const edge = await EdgeInfo.findOne({ tree: T2, edgeId: "@I1@-@I20@" }).lean();
    assert.ok(edge && edge.to === "@I20@" && edge.evidence.length === 1, "relationship evidence re-keyed");
    const zedAfter = await TreeEdit.findOne({ tree: T2, editId: zedRow.editId }).lean();
    assert.equal(zedAfter.status, "confirmed");
    assert.equal(zedAfter.payload.remappedTo, "@I20@");
    const links = await TreeEdit.find({ tree: T2, type: "addRelationship" }).lean();
    const childLink = links.find((l) => l.after.kind === "child");
    assert.equal(childLink.status, "confirmed");
    const spouseLink = links.find((l) => l.after.kind === "spouse");
    assert.equal(spouseLink.status, "pending");
    assert.equal(spouseLink.after.husb, "@I20@", "the spouse link now points at Zed's Ancestry id");
    console.log("ok: reimport matched Zed, re-keyed notes and evidence, confirmed the child link, kept Wen");

    // 7d. an ambiguous match is flagged; remapping by hand and 'not them' both work
    const ann = await pe.addRelative(T2, { anchorId: "@I3@", relation: "child", person: { name: "Ann Lee", birthdate: "1999" }, editor: "Joe" });
    const bob = await pe.addRelative(T2, { anchorId: "@I3@", relation: "child", person: { name: "Bob Lee", birthdate: "2001" }, editor: "Joe" });
    const people4 = [...people3, { id: "@I30@", name: "Ann /Lee/", sex: "F", bd: "1 JAN 1998" }, { id: "@I31@", name: "Ann /Lee/", sex: "F", bd: "1 JAN 1996" }, { id: "@I32@", name: "Bob Q /Lee/", sex: "M", bd: "1 JAN 2001" }];
    const parsedC = importGedcom(gedF(people4, fams3));
    const planC = await pe.planAdditions(T2, parsedC);
    const sumC = pe.summarizeAdditions(planC);
    assert.deepEqual(sumC.ambiguous.map((x) => x.person), ["Ann Lee"]);
    assert.equal(sumC.ambiguous[0].candidates.length, 2);
    assert.deepEqual(sumC.remapped.map((x) => x.person), ["Bob Lee"], "first+last name with the same birth year is confident");
    pe.applyAdditionsPlan(planC, parsedC);
    await saveTreeData(T2, parsedC);
    await pe.commitAdditions(T2, planC);
    const annRow = await TreeEdit.findOne({ tree: T2, type: "addPerson", personId: ann.personId }).lean();
    assert.equal(annRow.status, "conflict");
    assert.equal(annRow.conflictReason, "ambiguous-match");
    await pe.setEditStatus(T2, annRow.editId, "notThem", { by: "Joe" });
    assert.equal((await TreeEdit.findOne({ tree: T2, editId: annRow.editId }).lean()).status, "pending");
    const parsedD = importGedcom(gedF(people4, fams3));
    const planD = await pe.planAdditions(T2, parsedD);
    pe.applyAdditionsPlan(planD, parsedD);
    await saveTreeData(T2, parsedD);
    await pe.commitAdditions(T2, planD);
    await pe.setEditStatus(T2, annRow.editId, "remapTo", { by: "Joe", nativeId: "@I31@" });
    td = await TreeData.findOne({ tree: T2 }).lean();
    assert.equal(td.individuals[ann.personId], undefined);
    assert.equal((await TreeEdit.findOne({ tree: T2, editId: annRow.editId }).lean()).payload.remappedTo, "@I31@");
    await assert.rejects(pe.setEditStatus(T2, annRow.editId, "remapTo", { nativeId: "@I31@" }), /Cannot/);
    console.log("ok: ambiguous match flagged, 'not them', and remap by hand");

    // 7e. undo removes the person and their links
    const tmp = await pe.addRelative(T2, { anchorId: "@I4@", relation: "spouse", person: { name: "Temp Person", sex: "F" }, editor: "Joe" });
    const tmpRow = await TreeEdit.findOne({ tree: T2, type: "addPerson", personId: tmp.personId }).lean();
    await pe.setEditStatus(T2, tmpRow.editId, "revert", { by: "Joe" });
    td = await TreeData.findOne({ tree: T2 }).lean();
    assert.equal(td.individuals[tmp.personId], undefined);
    assert.equal(await PersonalEvent.findOne({ tree: T2, personId: tmp.personId }).lean(), null);
    assert.ok(!(td.spousesOf["@I4@"] || []).includes(tmp.personId));
    assert.equal((await TreeEdit.find({ tree: T2, type: "addRelationship", status: "reverted" }).lean()).length, 1);
    const reuse = await pe.addRelative(T2, { anchorId: "@I4@", relation: "spouse", person: { name: "Another Person" } });
    assert.notEqual(reuse.personId, tmp.personId, "ids are never reused");
    console.log("ok: undo");

    // 8. deleting a person: hidden and logged, restorable, held through reimports, retired once Ancestry drops them
    const { diffTreeData } = require("../lib/diffTreeData");
    const T3 = "removals-test-tree";
    const people8 = [
      { id: "@I1@", name: "Pat /Smith/", sex: "M", bd: "1 JAN 1900" },
      { id: "@I2@", name: "Sam /Jones/", sex: "F", bd: "2 FEB 1902" },
      { id: "@I3@", name: "Kim /Smith/", sex: "F", bd: "3 MAR 1925", bp: SK },
      { id: "@I4@", name: "Kit /Smith/", sex: "M", bd: "4 APR 1927" },
    ];
    const fams8 = [{ id: "@F1@", h: "@I1@", w: "@I2@", c: ["@I3@", "@I4@"] }];
    await saveTreeData(T3, importGedcom(gedF(people8, fams8)));

    // 8a. delete Kim
    let d8 = await pe.removePerson(T3, "@I3@", { editor: "Joe", note: "duplicate" });
    assert.equal(d8.removed, "person");
    assert.equal(d8.edit.status, "pending");
    td = await TreeData.findOne({ tree: T3 }).lean();
    assert.equal(td.individuals["@I3@"], undefined);
    assert.deepEqual(td.families["@F1@"].children, ["@I4@"], "her place in the family is gone, the family itself stays");
    assert.deepEqual(td.parentsOf["@I4@"], ["@I1@", "@I2@"]);
    assert.equal(td.parentsOf["@I3@"], undefined);
    assert.ok(!(td.childrenOf["@I1@"] || []).includes("@I3@"));
    assert.equal(await PersonalEvent.findOne({ tree: T3, personId: "@I3@" }).lean(), null);
    await assert.rejects(pe.removePerson(T3, "@I3@", {}), /No person/);
    await assert.rejects(pe.removePerson(T3, "@I999@", {}), /No person/);

    // 8b. restore puts everything back exactly
    await pe.setEditStatus(T3, d8.edit.editId, "revert", { by: "Joe" });
    td = await TreeData.findOne({ tree: T3 }).lean();
    assert.equal(td.individuals["@I3@"].name, "Kim Smith");
    assert.deepEqual(td.families["@F1@"].children, ["@I3@", "@I4@"], "back in her original position");
    assert.deepEqual(td.parentsOf["@I3@"], ["@I1@", "@I2@"]);
    assert.equal((await PersonalEvent.findOne({ tree: T3, personId: "@I3@" }).lean()).events[0].startYear, 1925);
    assert.equal((await TreeEdit.findOne({ tree: T3, editId: d8.edit.editId }).lean()).status, "reverted");
    console.log("ok: delete hides a person and their family place; restore puts them back");

    // 8b2. a deletion that did not stick (another change saved an older copy of the tree over it)
    const older = await TreeData.findOne({ tree: T3 }).lean();
    const lost = await pe.removePerson(T3, "@I3@", { editor: "Joe" });
    await TreeData.updateOne({ tree: T3 }, { $set: { individuals: older.individuals, families: older.families, parentsOf: older.parentsOf, childrenOf: older.childrenOf, spousesOf: older.spousesOf } });
    await PersonalEvent.deleteMany({ tree: T3, personId: "@I3@" });
    assert.ok((await TreeData.findOne({ tree: T3 }).lean()).individuals["@I3@"], "shown again, with the deletion still open");
    d8 = await pe.removePerson(T3, "@I3@", { editor: "Joe" });
    td = await TreeData.findOne({ tree: T3 }).lean();
    assert.equal(td.individuals["@I3@"], undefined, "deleting again works");
    assert.equal((await TreeEdit.findOne({ tree: T3, editId: lost.edit.editId }).lean()).status, "superseded");
    assert.equal((await TreeEdit.find({ tree: T3, type: "removePerson", status: "pending" }).lean()).length, 1, "one deletion left to do");
    await pe.setEditStatus(T3, d8.edit.editId, "revert", { by: "Joe" });
    assert.equal((await PersonalEvent.findOne({ tree: T3, personId: "@I3@" }).lean()).events[0].startYear, 1925, "life events survive it");

    // 8b3. changes sent together take turns, so neither undoes the other
    const { withTreeLock } = require("../lib/treeLock");
    const pair = await Promise.all(["@I3@", "@I4@"].map((id) => withTreeLock(T3, () => pe.removePerson(T3, id, { editor: "Joe" }))));
    td = await TreeData.findOne({ tree: T3 }).lean();
    assert.deepEqual(Object.keys(td.individuals).sort(), ["@I1@", "@I2@"]);
    for (const r of pair) await pe.setEditStatus(T3, r.edit.editId, "revert", { by: "Joe" });
    console.log("ok: a deletion that did not stick can be redone; changes take turns");

    // 8c. someone with people added in the app cannot be deleted until those go; an added person is just removed
    const kid = await pe.addRelative(T3, { anchorId: "@I1@", relation: "child", otherParentId: "@I2@", person: { name: "New Kid" }, editor: "Joe" });
    await assert.rejects(pe.removePerson(T3, "@I1@", {}), /Remove those first/);
    const gone = await pe.removePerson(T3, kid.personId, { editor: "Joe" });
    assert.equal(gone.removed, "addition");
    td = await TreeData.findOne({ tree: T3 }).lean();
    assert.equal(td.individuals[kid.personId], undefined);
    console.log("ok: refuses to orphan added people; deleting an added person removes it");

    // 8d. a reimport that still has Kim hides her again, without counting her as new
    d8 = await pe.removePerson(T3, "@I3@", { editor: "Joe" });
    await pe.setEditStatus(T3, d8.edit.editId, "markEntered", { by: "Joe" });
    let parsed8 = importGedcom(gedF(people8, fams8));
    const diff8 = await diffTreeData(T3, parsed8);
    assert.equal(diff8.individuals.added, 0, "a deleted person is not 'new'");
    assert.equal(diff8.individuals.after, 3);
    let plan8 = await pe.planRemovals(T3, parsed8);
    const sum8 = pe.summarizeRemovals(plan8);
    assert.deepEqual(sum8.hidden.map((x) => x.personId), ["@I3@"]);
    assert.deepEqual(sum8.recheck.map((x) => x.personId), ["@I3@"], "marked deleted in Ancestry, but the export still has her");
    pe.applyRemovalsPlan(plan8, parsed8);
    assert.equal(parsed8.individuals["@I3@"], undefined);
    assert.deepEqual(parsed8.families["@F1@"].children, ["@I4@"]);
    const addPlan8 = await pe.planAdditions(T3, parsed8);
    assert.equal(addPlan8, null, "nothing added in the app, and she is not mistaken for an arrival");
    await saveTreeData(T3, parsed8);
    await pe.commitRemovals(T3, plan8);
    td = await TreeData.findOne({ tree: T3 }).lean();
    assert.equal(td.individuals["@I3@"], undefined);
    assert.equal((await TreeEdit.findOne({ tree: T3, editId: d8.edit.editId }).lean()).status, "pending", "back to pending: re-check Ancestry");
    console.log("ok: reimport keeps the person hidden and asks to re-check Ancestry");

    // 8e. once Ancestry no longer has her, the deletion is confirmed
    const parsed9 = importGedcom(gedF(people8.filter((p) => p.id !== "@I3@"), [{ id: "@F1@", h: "@I1@", w: "@I2@", c: ["@I4@"] }]));
    const plan9 = await pe.planRemovals(T3, parsed9);
    assert.deepEqual(pe.summarizeRemovals(plan9).gone.map((x) => x.personId), ["@I3@"]);
    pe.applyRemovalsPlan(plan9, parsed9);
    await saveTreeData(T3, parsed9);
    await pe.commitRemovals(T3, plan9);
    assert.equal((await TreeEdit.findOne({ tree: T3, editId: d8.edit.editId }).lean()).status, "confirmed");
    assert.equal(await pe.planRemovals(T3, parsed9), null, "nothing left to hold");
    await assert.rejects(pe.setEditStatus(T3, d8.edit.editId, "revert", {}), /Cannot/);
    console.log("ok: deletion confirmed once Ancestry drops the person");

    // 9. loading a checklist of corrections: preview, then apply as ordinary pending edits
    const bulk = require("../lib/bulkEdits");
    const T4 = "bulk-test-tree";
    await saveTreeData(T4, importGedcom(gedF(people8, fams8)));
    const items9 = [
      { key: "r1", personId: "@I3@", personName: "Kim Smith", tier: "A", changes: { birthdate: "abt 1926", birthplace: null }, note: "census", source: "Kim_Smith_1925" },
      { key: "r2", personId: "@I4@", personName: "Kit Smith", tier: "B", changes: { name: "Kit Smith" } },          // already matches
      { key: "r3", personId: "@I404@", personName: "Nobody", changes: { name: "X" } },                              // not in the tree
      { key: "r4", personId: "@I1@", personName: "Pat Smith", changes: { sex: "Q" } },                              // invalid
      { key: "r5", personId: "@I2@", personName: "Somebody Else", changes: { deathdate: "1 JAN 1970" } },           // id points at a different person
    ];
    const prev9 = await bulk.previewBulk(T4, items9);
    assert.deepEqual(prev9.map((p) => p.status), ["apply", "same", "missing", "invalid", "apply"]);
    assert.equal(prev9[0].fields.find((f) => f.field === "birthdate").next, "ABOUT 1926");
    assert.equal(prev9[0].fields.find((f) => f.field === "birthplace").current, SK);
    assert.equal(prev9[4].nameMismatch, true, "the name on the checklist is not the person at that id");
    assert.equal(prev9[0].nameMismatch, false);
    assert.equal((await TreeEdit.find({ tree: T4 }).lean()).length, 0, "a preview writes nothing");
    const res9 = await bulk.applyBulk(T4, items9, { editor: "Joe" });
    assert.deepEqual(res9.applied.map((a) => a.key), ["r1", "r5"]);
    assert.deepEqual(res9.skipped.map((a) => a.key), ["r2"]);
    assert.deepEqual(res9.failed.map((a) => a.key), ["r3", "r4"]);
    const td9 = await TreeData.findOne({ tree: T4 }).lean();
    assert.equal(td9.individuals["@I3@"].birthdate, "ABOUT 1926");
    assert.equal(td9.individuals["@I3@"].birthplace, null);
    const rows9 = await TreeEdit.find({ tree: T4, personId: "@I3@", status: "pending" }).lean();
    assert.equal(rows9.length, 2);
    assert.ok(rows9.every((r) => r.source === "Kim_Smith_1925" && r.note === "census" && r.editor === "Joe"));
    const again9 = await bulk.applyBulk(T4, items9, { editor: "Joe" });
    assert.equal(again9.applied.length, 0, "loading the same checklist twice changes nothing");
    assert.deepEqual(again9.skipped.map((a) => a.key), ["r1", "r2", "r5"]);
    await assert.rejects(bulk.previewBulk(T4, []), /No items/);
    await assert.rejects(bulk.previewBulk(T4, [{ personId: "@I1@" }]), /no changes/);
    console.log("ok: checklist edits preview and load as pending edits; repeats are no-ops");

    // 10. linking two people who are already in the tree
    const T5 = "links-test-tree";
    const people10 = [
      { id: "@I1@", name: "Pat /Smith/", sex: "M", bd: "1 JAN 1900" },
      { id: "@I2@", name: "Sam /Jones/", sex: "F", bd: "2 FEB 1902" },
      { id: "@I3@", name: "Kim /Smith/", sex: "F", bd: "3 MAR 1925" },
      { id: "@I5@", name: "Lee /Park/", sex: "M", bd: "1 JAN 1950" },
      { id: "@I6@", name: "Ann /Park/", sex: "F", bd: "1 JAN 1951" },
    ];
    const fams10 = [{ id: "@F1@", h: "@I1@", w: "@I2@", c: ["@I3@"] }];
    await saveTreeData(T5, importGedcom(gedF(people10, fams10)));

    // 10a. spouses: one relationship row, no new person
    const l1 = await pe.linkExisting(T5, { anchorId: "@I5@", relation: "spouse", otherId: "@I6@", editor: "Joe", source: "marriage record" });
    assert.equal(l1.edits.length, 1);
    assert.equal((await TreeEdit.find({ tree: T5, type: "addPerson" }).lean()).length, 0);
    td = await TreeData.findOne({ tree: T5 }).lean();
    assert.deepEqual(td.spousesOf["@I5@"], ["@I6@"]);
    assert.equal(td.individuals["@I6@"].synthetic, undefined, "linking does not make anyone synthetic");

    // 10b. a child linked to a parent and the other parent
    const l2 = await pe.linkExisting(T5, { anchorId: "@I1@", relation: "child", otherId: "@I5@", otherParentId: "@I2@", editor: "Joe" });
    td = await TreeData.findOne({ tree: T5 }).lean();
    assert.deepEqual(td.parentsOf["@I5@"], ["@I1@", "@I2@"]);
    assert.deepEqual(td.families["@F1@"].children, ["@I3@"], "Ancestry's family is untouched");

    // 10c. contradictions are refused
    await assert.rejects(pe.linkExisting(T5, { anchorId: "@I1@", relation: "child", otherId: "@I5@", editor: "Joe" }), /already a child/);
    await assert.rejects(pe.linkExisting(T5, { anchorId: "@I5@", relation: "child", otherId: "@I1@", editor: "Joe" }), /ancestor/);
    await assert.rejects(pe.linkExisting(T5, { anchorId: "@I1@", relation: "father", otherId: "@I5@", editor: "Joe" }), /descendant/);
    await assert.rejects(pe.linkExisting(T5, { anchorId: "@I5@", relation: "spouse", otherId: "@I6@", editor: "Joe" }), /already a spouse/);
    await assert.rejects(pe.linkExisting(T5, { anchorId: "@I3@", relation: "father", otherId: "@I6@", editor: "Joe" }), /female/);
    await assert.rejects(pe.linkExisting(T5, { anchorId: "@I3@", relation: "father", otherId: "@I5@", editor: "Joe" }), /already has a father/);
    await assert.rejects(pe.linkExisting(T5, { anchorId: "@I1@", relation: "spouse", otherId: "@I3@", editor: "Joe" }), /ancestor and descendant/);
    await assert.rejects(pe.linkExisting(T5, { anchorId: "@I1@", relation: "child", otherId: "@I1@", editor: "Joe" }), /themselves/);
    await assert.rejects(pe.linkExisting(T5, { anchorId: "@I1@", relation: "child", otherId: "@I404@", editor: "Joe" }), /No person/);

    // 10d. a parent of a child who has none yet picks up the child's existing parent as the mate
    const l3 = await pe.linkExisting(T5, { anchorId: "@I6@", relation: "mother", otherId: "@I2@", editor: "Joe" });
    td = await TreeData.findOne({ tree: T5 }).lean();
    assert.ok(td.parentsOf["@I6@"].includes("@I2@"));

    // 10e. undo, and a person with links cannot be deleted until they go
    await assert.rejects(pe.removePerson(T5, "@I6@", {}), /Remove those first/);
    await pe.setEditStatus(T5, l1.edits[0].editId, "revert", { by: "Joe" });
    td = await TreeData.findOne({ tree: T5 }).lean();
    assert.ok(!(td.spousesOf["@I5@"] || []).includes("@I6@"));

    // 10f. once Ancestry has the relationship, the link is confirmed by the import
    const fams10b = [{ id: "@F1@", h: "@I1@", w: "@I2@", c: ["@I3@", "@I5@"] }];
    const parsed10 = importGedcom(gedF(people10, fams10b));
    const plan10 = await pe.planAdditions(T5, parsed10);
    assert.ok(plan10.satisfiedPreview.includes(l2.edits[0].editId), "the child link is already in Ancestry's family");
    pe.applyAdditionsPlan(plan10, parsed10);
    await saveTreeData(T5, parsed10);
    await pe.commitAdditions(T5, plan10);
    assert.equal((await TreeEdit.findOne({ tree: T5, editId: l2.edits[0].editId }).lean()).status, "confirmed");
    assert.equal((await TreeEdit.findOne({ tree: T5, editId: l3.edits[0].editId }).lean()).status, "pending", "a link Ancestry lacks stays pending");
    console.log("ok: linking existing people (spouse, child, mother), contradictions refused, undo, confirmed by import");

    // ---- 11. residences and marriages entered in the app ----
    const T6 = "edits-test-tree-6";
    const lifeGed = (people, fams) => {
      const lines = ["0 HEAD", "1 CHAR UTF-8"];
      for (const p of people) {
        lines.push(`0 ${p.id} INDI`, `1 NAME ${p.name}`, `1 SEX ${p.sex || "M"}`, "1 BIRT", `2 DATE ${p.bd}`);
        for (const [d, place] of p.resi || []) lines.push("1 RESI", `2 DATE ${d}`, `2 PLAC ${place}`);
      }
      for (const f of fams) {
        lines.push(`0 ${f.id} FAM`, `1 HUSB ${f.h}`, `1 WIFE ${f.w}`);
        if (f.md || f.mp) {
          lines.push("1 MARR");
          if (f.md) lines.push(`2 DATE ${f.md}`);
          if (f.mp) lines.push(`2 PLAC ${f.mp}`);
        }
      }
      lines.push("0 TRLR");
      return lines.join("\n") + "\n";
    };
    const al = { id: "@I1@", name: "Al /Stone/", bd: "1890", resi: [["1920", NY]] };
    const bea = { id: "@I2@", name: "Bea /Hill/", sex: "F", bd: "1895" };
    const cy = { id: "@I3@", name: "Cy /Reed/", bd: "1891" };
    const dot = { id: "@I4@", name: "Dot /Lane/", sex: "F", bd: "1893" };
    const fams11 = [{ id: "@F1@", h: "@I1@", w: "@I2@", md: "1915", mp: NY }, { id: "@F2@", h: "@I3@", w: "@I4@" }];
    const people11 = [al, bea, cy, dot];
    await saveTreeData(T6, importGedcom(lifeGed(people11, fams11)));
    const ind6 = async (id) => (await TreeData.findOne({ tree: T6 }).lean()).individuals[id];
    const events6 = async (id, type) => ((await PersonalEvent.findOne({ tree: T6, personId: id }).lean()) || { events: [] }).events.filter((e) => e.type === type);
    const wed6 = async (id) => (await events6(id, "Marriage")).map((e) => `${e.startYear} ${e.label}`);
    const row6 = (editId) => TreeEdit.findOne({ tree: T6, editId }).lean();

    // 11a. a residence
    const home1 = await pe.addResidence(T6, "@I1@", { date: "1930", place: SK }, { editor: "Joe", source: "census" });
    assert.deepEqual((await ind6("@I1@")).residences.map((r) => r.date), ["1920", "1930"]);
    assert.equal((await events6("@I1@", "Residence")).length, 2);
    assert.equal(home1.edit.status, "pending");
    await assert.rejects(pe.addResidence(T6, "@I1@", { date: "1930", place: SK }, {}), /already has a residence/);
    await assert.rejects(pe.addResidence(T6, "@I1@", { date: "1920", place: NY }, {}), /already has a residence/);
    await assert.rejects(pe.addResidence(T6, "@I1@", { date: "", place: NY }, {}), /not valid/);
    await assert.rejects(pe.addResidence(T6, "@I404@", { date: "1930", place: NY }, {}), /No person/);

    // 11b. a missing marriage date; only for spouses
    await assert.rejects(pe.addMarriage(T6, "@I1@", { spouseId: "@I4@", date: "1920" }, {}), /not listed as a spouse/);
    const cyWed = await pe.addMarriage(T6, "@I3@", { spouseId: "@I4@", date: "3 MAY 1912", place: NY }, { editor: "Joe" });
    assert.deepEqual(await wed6("@I3@"), ["1912 Married Dot Lane"]);
    assert.deepEqual(await wed6("@I4@"), ["1912 Married Cy Reed"]);
    assert.equal(cyWed.edit.baseValue, null);

    // 11c. correcting Ancestry's date, correcting the correction, and undo
    await assert.rejects(pe.addMarriage(T6, "@I1@", { spouseId: "@I2@", date: "1915", place: NY }, {}), /already records/);
    const first = await pe.addMarriage(T6, "@I1@", { spouseId: "@I2@", date: "1916", place: NY }, { editor: "Joe" });
    assert.deepEqual(await wed6("@I1@"), ["1916 Married Bea Hill"]);
    assert.equal(first.edit.baseValue.year, 1915);
    const second = await pe.addMarriage(T6, "@I2@", { spouseId: "@I1@", date: "1917", place: NY }, { editor: "Joe" });
    assert.equal((await row6(first.edit.editId)).status, "superseded");
    assert.equal(second.edit.baseValue.year, 1915, "the base stays Ancestry's value");
    assert.deepEqual(await wed6("@I1@"), ["1917 Married Bea Hill"]);
    assert.deepEqual(await wed6("@I2@"), ["1917 Married Al Stone"]);
    await pe.setEditStatus(T6, second.edit.editId, "revert", { by: "Joe" });
    assert.deepEqual(await wed6("@I1@"), ["1915 Married Bea Hill"]);
    assert.deepEqual(await wed6("@I2@"), ["1915 Married Al Stone"]);
    const third = await pe.addMarriage(T6, "@I1@", { spouseId: "@I2@", date: "1916", place: NY }, { editor: "Joe" });

    // 11d. editing a person leaves the entries in place; a person with entries cannot be deleted
    await pe.applyPersonEdit(T6, "@I1@", { birthdate: "1889" }, { editor: "Joe" });
    assert.deepEqual(await wed6("@I1@"), ["1916 Married Bea Hill"]);
    await assert.rejects(pe.removePerson(T6, "@I3@", {}), /Undo those first/);

    // 11e. a reimport that changes nothing keeps all three
    const reimport = async (people, fams) => {
      const parsed = importGedcom(lifeGed(people, fams));
      const editPlan = await pe.planImport(T6, parsed);
      pe.applyPlan(editPlan, parsed);
      const addPlan = await pe.planAdditions(T6, parsed);
      pe.applyAdditionsPlan(addPlan, parsed);
      const lifePlan = await pe.planLifeImport(T6, parsed, addPlan);
      const summary = pe.summarizeLife(lifePlan);
      pe.applyLifePlan(lifePlan, parsed);
      await saveTreeData(T6, parsed);
      await pe.commitPlan(T6, editPlan);
      await pe.commitAdditions(T6, addPlan);
      await pe.commitLife(T6, lifePlan);
      return summary;
    };
    let s = await reimport(people11, fams11);
    assert.equal(s.reapply, 3);
    assert.deepEqual((await ind6("@I1@")).residences.map((r) => r.date), ["1920", "1930"]);
    assert.deepEqual(await wed6("@I1@"), ["1916 Married Bea Hill"]);
    assert.deepEqual(await wed6("@I3@"), ["1912 Married Dot Lane"]);

    // 11f. Ancestry catches up on two, and disagrees about the third
    const al2 = { ...al, resi: [["1920", NY], ["1930", SK]] };
    const fams11b = [{ id: "@F1@", h: "@I1@", w: "@I2@", md: "1918", mp: NY }, { id: "@F2@", h: "@I3@", w: "@I4@", md: "3 MAY 1912", mp: NY }];
    s = await reimport([al2, bea, cy, dot], fams11b);
    assert.equal(s.confirmed.length, 2);
    assert.equal(s.conflicts.length, 1);
    assert.equal((await row6(home1.edit.editId)).status, "confirmed");
    assert.equal((await row6(cyWed.edit.editId)).status, "confirmed");
    assert.equal((await row6(third.edit.editId)).status, "conflict");
    assert.deepEqual((await ind6("@I1@")).residences.map((r) => r.date), ["1920", "1930"], "no duplicate residence");
    assert.deepEqual(await wed6("@I1@"), ["1918 Married Bea Hill"], "Ancestry's value shows during a conflict");

    // 11g. re-apply mine, which then survives the same export; then keep Ancestry's on a fresh conflict
    await pe.setEditStatus(T6, third.edit.editId, "reapplyMine", { by: "Joe" });
    assert.deepEqual(await wed6("@I1@"), ["1916 Married Bea Hill"]);
    s = await reimport([al2, bea, cy, dot], fams11b);
    assert.equal(s.reapply, 1);
    assert.deepEqual(await wed6("@I2@"), ["1916 Married Al Stone"]);
    await reimport([al2, bea, cy, dot], [{ ...fams11b[0], md: "1919" }, fams11b[1]]);
    await pe.setEditStatus(T6, third.edit.editId, "keepAncestry", { by: "Joe" });
    assert.equal((await row6(third.edit.editId)).status, "dismissed");
    assert.deepEqual(await wed6("@I1@"), ["1919 Married Bea Hill"]);

    // 11h. entries on a person added in the app survive rebuilds, then follow them to their Ancestry id
    const added = await pe.addRelative(T6, { anchorId: "@I3@", relation: "spouse", person: { name: "Eve Moss", sex: "F", birthdate: "1900" }, editor: "Joe" });
    const eve = added.personId;
    const eveWed = await pe.addMarriage(T6, "@I3@", { spouseId: eve, date: "1925" }, { editor: "Joe" });
    const eveHome = await pe.addResidence(T6, eve, { date: "1927", place: NY }, { editor: "Joe" });
    await pe.applyPersonEdit(T6, eve, { birthplace: SK }, { editor: "Joe" });
    assert.equal((await ind6(eve)).residences.length, 1);
    assert.deepEqual(await wed6(eve), ["1925 Married Cy Reed"]);
    assert.ok((await wed6("@I3@")).includes("1925 Married Eve Moss"));
    s = await reimport([al2, bea, cy, dot], fams11b);
    assert.equal((await ind6(eve)).residences.length, 1);
    assert.deepEqual(await wed6(eve), ["1925 Married Cy Reed"]);

    const eveNative = { id: "@I9@", name: "Eve /Moss/", sex: "F", bd: "1900" };
    s = await reimport([al2, bea, cy, dot, eveNative], [...fams11b, { id: "@F3@", h: "@I3@", w: "@I9@" }]);
    assert.equal((await ind6("@I9@")).residences.length, 1, "the residence moved to the Ancestry person");
    assert.deepEqual(await wed6("@I9@"), ["1925 Married Cy Reed"]);
    assert.equal((await row6(eveWed.edit.editId)).after.spouseId, "@I9@");
    assert.equal((await row6(eveHome.edit.editId)).personId, "@I9@");

    // 11i. taking back an added person takes their marriage with them
    const fay = (await pe.addRelative(T6, { anchorId: "@I1@", relation: "spouse", person: { name: "Fay Ng", sex: "F" }, editor: "Joe" }));
    const fayWed = await pe.addMarriage(T6, "@I1@", { spouseId: fay.personId, date: "1940" }, { editor: "Joe" });
    await pe.removePerson(T6, fay.personId, { editor: "Joe" });
    assert.equal((await row6(fayWed.edit.editId)).status, "reverted");
    assert.deepEqual(await wed6("@I1@"), ["1918 Married Bea Hill"]);
    console.log("ok: residences and marriages: add, correct, undo, reimport, conflicts, added people");

    console.log("\nALL INTEGRATION CHECKS PASSED");
  } finally {
    if (!USE_FAKE) {
      if (/test/i.test(mongoose.connection.name)) await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  }
})().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
