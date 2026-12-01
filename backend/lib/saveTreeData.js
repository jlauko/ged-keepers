// Writes a full parsed tree - the same shape gedcomImport.importGedcom()
// returns (individuals/families/parentsOf/childrenOf/spousesOf/
// personalEvents/birthLocationGroups/deathLocationGroups) - into Mongo,
// replacing whatever was there for this tree. Shared by the CLI migration
// script (backend/scripts/migrate-treedata-to-mongo.js, reading from the
// old JSON files) and the in-app import confirm route (reading straight
// from a freshly-parsed .ged upload) so there's one write path, not two.
const TreeData = require("../models/TreeData");
const PersonalEvent = require("../models/PersonalEvent");
const LocationGroups = require("../models/LocationGroups");

const BATCH = 500;   // life events written at a time, so progress can be reported between batches

// report(label, percent, { done, total }) is told how far the save has got (see lib/progress.js).
async function saveTreeData(tree, parsed, report = async () => {}, models = { TreeData, PersonalEvent, LocationGroups }) {
  const summary = { tree };

  await report("Saving people and families", 10);
  await models.TreeData.updateOne(
    { tree },
    {
      $set: {
        tree,
        individuals: parsed.individuals || {},
        families: parsed.families || {},
        parentsOf: parsed.parentsOf || {},
        childrenOf: parsed.childrenOf || {},
        spousesOf: parsed.spousesOf || {},
      },
    },
    { upsert: true }
  );
  summary.individuals = Object.keys(parsed.individuals || {}).length;
  summary.families = Object.keys(parsed.families || {}).length;

  const events = parsed.personalEvents || {};
  const personIds = Object.keys(events);
  if (personIds.length > 0) {
    const ops = personIds.map((personId) => ({
      updateOne: {
        filter: { tree, personId },
        update: { $set: { tree, personId, name: events[personId].name || "", events: events[personId].events || [] } },
        upsert: true,
      },
    }));
    const counts = { total: personIds.length, upserted: 0, matched: 0 };
    for (let done = 0; done < ops.length; done += BATCH) {
      await report("Saving life events", 25 + Math.round((60 * done) / ops.length), { done, total: ops.length });
      const result = await models.PersonalEvent.bulkWrite(ops.slice(done, done + BATCH));
      counts.upserted += result.upsertedCount;
      counts.matched += result.matchedCount;
    }
    await report("Saving life events", 85, { done: ops.length, total: ops.length });
    summary.personalEvents = counts;
  }
  await models.PersonalEvent.deleteMany({ tree, personId: { $nin: personIds } });

  await report("Saving place groups", 88);
  await models.LocationGroups.updateOne(
    { tree },
    { $set: { tree, birth: parsed.birthLocationGroups || {}, death: parsed.deathLocationGroups || {} } },
    { upsert: true }
  );
  summary.birthGroups = Object.keys(parsed.birthLocationGroups || {}).length;
  summary.deathGroups = Object.keys(parsed.deathLocationGroups || {}).length;

  return summary;
}

module.exports = { saveTreeData };
