// How far a long request has got, so the page can show it. The page makes up an id, sends it with
// the request, and asks about that id while it waits. Kept in memory only (one server, and nothing
// here matters once the request has answered).
const KEEP_MS = 10 * 60 * 1000;
const MAX_JOBS = 200;
const jobs = new Map();   // "tree id" -> { label, percent, done, total, at }

const validId = (id) => typeof id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(id);

function prune(now) {
  for (const [key, job] of jobs) if (now - job.at > KEEP_MS) jobs.delete(key);
  while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value);
}

// -> report(label, percent, { done, total }). Does nothing without a usable id. `percent` is how
// far through the server's part of the work this is. Resolves after letting waiting requests be
// answered, so that a step is visible before a long piece of work holds the server up.
function reporter(tree, id) {
  const key = validId(id) ? `${tree} ${id}` : null;
  return async function report(label, percent, counts) {
    if (!key) return;
    const now = Date.now();
    jobs.set(key, { label, percent, done: (counts || {}).done, total: (counts || {}).total, at: now });
    prune(now);
    await new Promise((r) => setImmediate(r));
  };
}

function read(tree, id) {
  const job = validId(id) ? jobs.get(`${tree} ${id}`) : null;
  if (!job) return null;
  const { at, ...seen } = job;
  return seen;
}

module.exports = { reporter, read };
