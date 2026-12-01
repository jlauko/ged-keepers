// One change to a tree at a time. Every request that changes who is in a tree reads the whole saved
// tree and writes it back, so two running together can undo each other: a person just deleted comes
// back when the other request saves its older copy. The app runs as a single server, so a queue in
// memory is enough.
const tails = new Map();   // tree -> the last job queued for it

// Runs `job` after the jobs already queued for this tree. A failure does not hold up those behind it.
function withTreeLock(tree, job) {
  const done = (tails.get(tree) || Promise.resolve()).then(job);
  const tail = done.catch(() => {}).then(() => {
    if (tails.get(tree) === tail) tails.delete(tree);
  });
  tails.set(tree, tail);
  return done;
}

// Wraps a route handler for /something/:username so that it waits its turn. The handler must not
// return before it has finished writing.
const oneAtATime = (handler) => (req, res, next) =>
  withTreeLock(String(req.params.username).toLowerCase(), () => handler(req, res)).catch(next);

module.exports = { withTreeLock, oneAtATime };
