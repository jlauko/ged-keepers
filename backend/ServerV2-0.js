
// Load backend/.env for local dev if the file and package are present.
// On Render, env vars are injected directly and dotenv is not required.
try { require('dotenv').config(); } catch (_) { /* dotenv optional */ }

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const r2 = require('./r2Client');

const CACHE_FILE = "./geoCache.json";

// ---------------- AUTH CONFIG ----------------
// JWT_SECRET - required. Signs/verifies session tokens.
//
// Per-tree credentials live in backend/trees.json (a Render Secret File, never
// committed), keyed by tree name (the users/<name>/ folder):
//   { "lauko": { "viewHash": "<bcrypt>", "adminHash": "<bcrypt>" }, ... }
// Manage it with:  node scripts/set-tree-password.js <tree> <view|admin>
//
// Legacy fallback: if trees.json has no entry for ADMIN_USERNAME (default
// "lauko"), the ADMIN_PASSWORD / VIEW_PASSWORD env vars still unlock that one
// tree. Drop the env vars once trees.json covers every tree.
const bcrypt = require('bcryptjs');

const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const VIEW_PASSWORD = process.env.VIEW_PASSWORD;
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || "lauko").toLowerCase();
const TOKEN_TTL = "30d";
const TREES_FILE = path.join(__dirname, "trees.json");

if (!JWT_SECRET) {
  console.error("FATAL: JWT_SECRET is not set. Refusing to start.");
  process.exit(1);
}

// Constant-time string compare that does not leak length via early return.
function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) {
    // still burn a comparison to keep timing roughly constant
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

// Load trees.json + fold in the env-var fallback tree. Re-run on boot only.
function loadTrees() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(TREES_FILE, "utf8"));
    if (!raw || typeof raw !== "object") raw = {};
  } catch (e) {
    if (e.code !== "ENOENT") console.warn("trees.json unreadable:", e.message);
  }
  const trees = {};
  for (const [k, v] of Object.entries(raw)) trees[k.toLowerCase()] = v;
  if (!trees[ADMIN_USERNAME] && (ADMIN_PASSWORD || VIEW_PASSWORD)) {
    trees[ADMIN_USERNAME] = { envFallback: true };
  }
  return trees;
}

const TREES = loadTrees();
const TREE_NAMES = Object.keys(TREES);
if (TREE_NAMES.length === 0) {
  console.warn("WARNING: no trees configured (no trees.json, no ADMIN_PASSWORD/VIEW_PASSWORD) - nobody can log in.");
} else {
  console.log(`Trees configured: ${TREE_NAMES.join(", ")}`);
}

// Returns "admin" | "viewer" | null for a (tree, password) pair.
async function authenticateTree(tree, password) {
  const entry = TREES[String(tree || "").toLowerCase()];
  if (!entry || !password) return null;
  if (entry.envFallback) {
    if (ADMIN_PASSWORD && safeEqual(password, ADMIN_PASSWORD)) return "admin";
    if (VIEW_PASSWORD && safeEqual(password, VIEW_PASSWORD)) return "viewer";
    return null;
  }
  if (entry.adminHash && await bcrypt.compare(password, entry.adminHash)) return "admin";
  if (entry.viewHash && await bcrypt.compare(password, entry.viewHash)) return "viewer";
  return null;
}

// Pull a JWT from the Authorization header, or a ?token= query param (needed
// for <img src> / download links that can't set headers). Returns the decoded
// payload or null.
function decodeToken(req) {
  const header = req.headers.authorization || "";
  let token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token && req.query && req.query.token) token = String(req.query.token);
  if (!token) return null;
  try { return jwt.verify(token, JWT_SECRET); } catch (e) { return null; }
}

// A token is only valid for its own tree (the :username in the route).
function tokenMatchesTree(decoded, treeName) {
  return !treeName || decoded.username === String(treeName).toLowerCase();
}

// A tree the server serves = one that has credentials configured.
function isKnownTree(name) {
  return typeof name === "string" &&
    Object.prototype.hasOwnProperty.call(TREES, name.toLowerCase());
}

// Reduce a client-supplied filename to a bare basename with no path parts.
// Returns null if nothing safe is left.
function safeFilename(name) {
  if (typeof name !== "string" || !name) return null;
  const base = path.basename(name);
  if (!base || base === "." || base === ".." ) return null;
  if (/[\/\\\0]/.test(base)) return null;
  return base;
}

// R2 object key for an attachment: users/<tree>/<sub>/<file>.
// Returns null if the tree or filename is unsafe.  sub is "files" or "thumbnails".
function r2Key(tree, sub, filename) {
  if (!isKnownTree(tree)) return null;
  const clean = safeFilename(filename);
  if (!clean) return null;
  return `users/${tree.toLowerCase()}/${sub}/${clean}`;
}

// Stream an R2 object to the response. `disposition` = "attachment" forces a
// download; anything else serves inline.
async function streamR2ToResponse(res, key, { disposition, downloadName } = {}) {
  const obj = await r2.getObject(key);
  // Buffer it (attachments are <=25 MB) - avoids depending on the exact stream
  // type the SDK returns, which varies by runtime.
  const bytes = Buffer.from(await obj.Body.transformToByteArray());
  if (obj.ContentType) res.set("Content-Type", obj.ContentType);
  res.set("Content-Length", String(bytes.length));
  // Short cache: attachments are keyed by name, so a delete + re-upload of the
  // same name is an edit - don't let a stale copy linger for long.
  res.set("Cache-Control", "private, max-age=300");
  if (obj.ETag) res.set("ETag", obj.ETag);
  if (disposition === "attachment") {
    res.set("Content-Disposition",
      `attachment; filename="${(downloadName || "download").replace(/"/g, "")}"`);
  }
  res.end(bytes);
}

// Middleware: any valid session (viewer or admin) for this tree.
function requireView(req, res, next) {
  const decoded = decodeToken(req);
  if (!decoded) return res.status(401).json({ error: "Authentication required" });
  if (!tokenMatchesTree(decoded, req.params.username)) {
    return res.status(403).json({ error: "Token does not match this tree" });
  }
  req.user = decoded;
  next();
}

// Middleware: an admin session for this tree (mutating routes).
function requireAdmin(req, res, next) {
  const decoded = decodeToken(req);
  if (!decoded) return res.status(401).json({ error: "Authentication required" });
  if (decoded.role !== "admin") {
    return res.status(403).json({ error: "Editor access required" });
  }
  if (!tokenMatchesTree(decoded, req.params.username)) {
    return res.status(403).json({ error: "Token does not match this tree" });
  }
  req.user = decoded;
  next();
}
let geoCache = {}; // in-memory cache for geocoding results

const app = express();
app.set("trust proxy", true); // Render terminates TLS at its proxy; honour X-Forwarded-Proto
app.use(express.json({limit: '50mb'})); // for parsing application/json with larger payloads

const allowedOrigins = [
  "http://localhost:8000",
  "https://jlauko.github.io"
];

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (allowedOrigins.includes(origin)) {
    res.header("Access-Control-Allow-Origin", origin);
  }

  res.header("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }

  next();
});

// ---------------------------------------------
// ------ AUTH ROUTES -------------------------
// ---------------------------------------------
// Viewing a tree needs its view password; editing needs the admin password.
// Either exchanges here for a signed JWT scoped to that tree.
// NOTE: the GitHub repo is public, so family data must never be committed to it
// (see .gitignore). The data lives in MongoDB and is only served through these
// authenticated routes.
app.post("/auth/login", async (req, res) => {
    const { username, password } = req.body || {};
    if (TREE_NAMES.length === 0) {
        return res.status(503).json({ error: "Login is not configured" });
    }
    const tree = (username || ADMIN_USERNAME).toLowerCase();
    const role = await authenticateTree(tree, password);
    if (!role) {
        return res.status(401).json({ error: "Invalid credentials" });
    }
    const token = jwt.sign({ role, username: tree }, JWT_SECRET, { expiresIn: TOKEN_TTL });
    console.log(`Backend: ${role} logged in for tree:`, tree);
    res.json({ token, role, username: tree });
});

// Lets the frontend check whether a stored token is still valid on load.
app.get("/auth/verify", requireView, (req, res) => {
    res.json({ ok: true, role: req.user.role, username: req.user.username });
});
function requireR2(req, res, next) {
    if (!r2.configured) return res.status(503).json({ error: "Attachment storage is not configured" });
    next();
}

// PDFs get a .jpg thumbnail; everything else shares one name.
function thumbFilenameFor(fileName) {
    if (path.extname(fileName).toLowerCase() === '.pdf') {
        return path.basename(fileName, path.extname(fileName)) + '.jpg';
    }
    return fileName;
}

// --------- Serve an attachment (from R2, streamed through here) ----------
app.get("/download/:username/:filename", requireView, requireR2, async (req, res) => {
    const key = r2Key(req.params.username, "files", req.params.filename);
    if (!key) return res.status(400).json({ error: "Bad request" });
    try {
        await streamR2ToResponse(res, key, {
            disposition: "attachment",
            downloadName: safeFilename(req.params.filename),
        });
    } catch (err) {
        if (r2.isNotFound(err)) return res.status(404).send("File not found");
        console.error(`R2 download error for ${key}:`, err.name, "-", err.message,
            err.$metadata ? JSON.stringify(err.$metadata) : "");
        res.status(500).send("Error");
    }
});

// --------- Serve an attachment inline (for the "open/preview" eye icon) ----------
// Same object as /download, but without Content-Disposition: attachment, so
// the browser renders it in the tab (PDF viewer, image, video) instead of
// forcing a save-to-disk prompt.
app.get("/view/:username/:filename", requireView, requireR2, async (req, res) => {
    const key = r2Key(req.params.username, "files", req.params.filename);
    if (!key) return res.status(400).json({ error: "Bad request" });
    try {
        await streamR2ToResponse(res, key);
    } catch (err) {
        if (r2.isNotFound(err)) return res.status(404).send("File not found");
        console.error(`R2 view error for ${key}:`, err.name, "-", err.message,
            err.$metadata ? JSON.stringify(err.$metadata) : "");
        res.status(500).send("Error");
    }
});

app.get("/thumbnail/:username/:filename", requireView, requireR2, async (req, res) => {
    const key = r2Key(req.params.username, "thumbnails", req.params.filename);
    if (!key) return res.status(400).json({ error: "Bad request" });
    try {
        await streamR2ToResponse(res, key);
    } catch (err) {
        if (r2.isNotFound(err)) return res.status(404).send("Thumbnail not found");
        console.error(`R2 thumbnail error for ${key}:`, err.name, "-", err.message,
            err.$metadata ? JSON.stringify(err.$metadata) : "");
        res.status(500).send("Error");
    }
});

// --------- Delete an attachment (file + thumbnail) from R2 ----------
app.delete("/delete/:username/:filename", requireAdmin, requireR2, async (req, res) => {
    const clean = safeFilename(req.params.filename);
    const fileKey = r2Key(req.params.username, "files", req.params.filename);
    if (!clean || !fileKey) return res.status(400).json({ error: "Bad request" });
    // The frontend knows the real thumbnail name (its extension varies); fall
    // back to a guess if it didn't send one.
    const thumbName = req.query.thumb || thumbFilenameFor(clean);
    const thumbKey = r2Key(req.params.username, "thumbnails", thumbName);
    try {
        await r2.deleteObject(fileKey);
        if (thumbKey) await r2.deleteObject(thumbKey).catch(e => {
            if (!r2.isNotFound(e)) throw e;   // missing thumb is fine
        });
        await auditLog.logQuietly(req.params.username.toLowerCase(), "(file storage)", [{
            type: "attachment", field: "file-deleted", before: { filename: clean, thumbnail: thumbName }, after: null,
        }], { editor: req.query.editor || req.user.username });
        res.json({ success: true, message: "File and thumbnail deleted" });
    } catch (err) {
        console.error("delete error:", err.message);
        res.status(500).json({ success: false, message: "Error deleting file", error: err.message });
    }
});

const nodeRepo = require("./nodeRepo");
const TreeData = require("./models/TreeData");
const PersonalEvent = require("./models/PersonalEvent");
const LocationGroups = require("./models/LocationGroups");
const { importGedcom } = require("./gedcomImport");
const { saveTreeData } = require("./lib/saveTreeData");
const { diffTreeData } = require("./lib/diffTreeData");
const { diffLocationGroups } = require("./lib/diffLocationGroups");
const personEdits = require("./lib/personEdits");
const { validateMarriage, describeEntry, describeMarriage } = require("./lib/lifeEvents");
const bulkEdits = require("./lib/bulkEdits");
const auditLog = require("./lib/auditLog");
const { oneAtATime } = require("./lib/treeLock");   // routes that rewrite the saved tree take turns
const progress = require("./lib/progress");         // how far a GEDCOM import has got
// ---------------------------------------------------------
// ---------------- EVIDENCE INFORMATION ROUTES ----------------
// ---------------------------------------------------------    
// ------------------------------------------
// ------- Save Evidence info (whole file) to file -----------
// ------------------------------------------
app.put("/edgeInfo/:username", requireAdmin, async (req, res) => {
    const username = req.params.username;
    const { data } = req.body;
    if (!data) return res.status(400).json({ error: "Missing data" });

    try {
        await nodeRepo.saveEdgeInfo(username, data);
        console.log("updated edge info successful: ", username);
        res.json({success: true});
    } catch (err) {
        res.status(500).json({ success: false, message: "Error saving edge info" });
    }
});
// ------------------------------------------
// ------- Get Evidence info from Mongo -----------
// ------------------------------------------
app.get("/edgeInfo/:username", requireView, async (req, res) => {
  const username = req.params.username;
  try {
    const info = await nodeRepo.getEdgeInfo(username);
    res.json(info);
  } catch (err) {
    res.status(500).json({ success: false, message: "Error reading edge info" });
  }
});
// ------------------------------------------
// ------- Save one edge's evidence to Mongo -----------
// ------------------------------------------
app.put("/edgeInfo/:username/edges/:edgeId", requireAdmin, async (req, res) => {
    const { username, edgeId } = req.params;
    const { data } = req.body;
    if (!data) return res.status(400).json({ error: "Missing data" });

    try {
        const updated = await nodeRepo.updateEdge(username, edgeId, data);
        console.log("update successful: ", username, " ", edgeId);
        res.json({ success: true, edge: updated });
    } catch (err) {
        res.status(500).json({ success: false, message: "Error saving edge info" });
    }
});

// ---------------------------------------------------------
// ---------------- NODE INFORMATION ROUTES ----------------
// ---------------------------------------------------------    

// ------------------------------------------
// ------- Get Nodeinfo from file -----------
// ------------------------------------------
app.get("/nodeInfo/:username", requireView, async (req, res) => {
  const username = req.params.username;
  try {
    const info = await nodeRepo.getNodeInfo(username);
    res.json(info);
  } catch (err) {
    res.status(500).json({ success: false, message: "Error reading node info" });
  }
});
// ------------------------------------------
// ------- Save Nodeinfo to Mongo -----------
// ------------------------------------------
app.put("/nodeInfo/:username/nodes/:nodeId", requireAdmin, async (req, res) => {
    const { username, nodeId } = req.params;
    const { data, editor } = req.body;
    if (!data) return res.status(400).json({ error: "Missing data" });

    try {
        const existing = await nodeRepo.getNode(username, nodeId);
        const updated = await nodeRepo.updateNode(username, nodeId, data);
        console.log("update successful: ", username, " ", nodeId);
        // Phase B audit trail (bio text, attachments): best-effort, never blocks the save.
        await auditLog.logQuietly(username.toLowerCase(), nodeId, auditLog.diffNodeInfo(existing, data), { editor: editor || req.user.username });
        res.json({ success: true, node: updated });
    } catch (err) {
        res.status(500).json({ success: false, message: "Error saving node info" });
    }
});
// ------------------------------------------
// ------- Save Nodeinfo (whole file) to Mongo -----------
// ------------------------------------------
app.put("/nodeInfo/:username", requireAdmin, async (req, res) => {
    const username = req.params.username;
    const { data, editor } = req.body;
    if (!data) return res.status(400).json({ error: "Missing data" });

    try {
        const beforeIds = await nodeRepo.listNodeIds(username);
        await nodeRepo.saveNodeInfo(username, data);
        console.log("updated node info successful: ", username);
        const afterIds = Object.keys(data);
        const removed = beforeIds.filter((id) => !afterIds.includes(id));
        await auditLog.logQuietly(username.toLowerCase(), "(all people)", [{
            type: "bio", field: "node-info-bulk-save",
            before: { people: beforeIds.length },
            after: { people: afterIds.length, removed: removed.slice(0, 200), removedCount: removed.length },
        }], { editor: editor || req.user.username });
        res.json({success: true});
    } catch (err) {
        res.status(500).json({ success: false, message: "Error saving node info" });
    }
});
// ------------------------------------------
// ------- Delete Nodeinfo from Mongo -----------
// ------------------------------------------
app.delete("/nodeInfo/:username/:nodeId", requireAdmin, async (req, res) => {
    const { username, nodeId } = req.params;
    try {
        const existing = await nodeRepo.getNode(username, nodeId);
        await nodeRepo.deleteNode(username, nodeId);
        console.log("delete successful: ", username, " ", nodeId);
        if (existing) {
            await auditLog.logQuietly(username.toLowerCase(), nodeId, [{
                type: "bio", field: "node-info-deleted",
                before: {
                    summary: existing.summary || "", biography: existing.biography || "", facts: existing.facts || [],
                    attachments: (existing.attachments || []).map((a) => ({ filename: a.filename || null, name: a.name || null })),
                },
                after: null,
            }], { editor: req.query.editor || req.user.username });
        }
        res.json({ success: true, message: "Node deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: "Error deleting node" });
    }
});

// ------------ end node info routes ------------

// ------------------------------------------------------------
// ---------------- CLUSTER INFORMATION ROUTES ----------------
// ------------------------------------------------------------
let clusterInformation = {};
let clusterInfoPath;

function saveClusterInformation() {
    try {
        fs.writeFileSync(clusterInfoPath, JSON.stringify(clusterInformation, null, 2), 'utf8');
        console.log("Cluster information saved to file");
    } catch (err) {
        console.error("Error saving clusterInformation.json:", err);
    }
}

// ---------------------------------------
// ------ Upload Attachments -------------
// ---------------------------------------

// What we accept as an attachment. Keeps HTML/SVG/scripts out of a directory
// that gets served back to browsers.
const ALLOWED_UPLOAD_MIME = new Set([
    "image/jpeg", "image/png", "image/gif", "image/webp",
    "application/pdf",
    "video/mp4", "video/quicktime",
]);
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// Files are held in memory and pushed straight to R2 (no local disk).
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 2 },
    fileFilter: (req, file, cb) => {
        if (!ALLOWED_UPLOAD_MIME.has(file.mimetype)) {
            return cb(new Error(`Unsupported file type: ${file.mimetype}`));
        }
        cb(null, true);
    }
});

// Run multer and turn its errors (bad type, too big, bad name) into 400s
// instead of letting them fall through to a 500.
function uploadAttachmentFields(req, res, next) {
    const mw = upload.fields([
        { name: 'artifact', maxCount: 1 },
        { name: 'thumbnail', maxCount: 1 }
    ]);
    mw(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.message || "Upload rejected" });
        next();
    });
}

// Upload route: puts the artifact (and optional thumbnail) into R2 and returns
// the /download + /thumbnail URLs the frontend should store.
app.post(
    '/uploadAttachment/:username',
    requireAdmin,
    requireR2,
    uploadAttachmentFields,
    async (req, res) => {
        try {
            const tree = req.params.username.toLowerCase();
            const artifact = req.files?.artifact?.[0];
            const thumbnail = req.files?.thumbnail?.[0];

            if (!artifact) return res.status(400).json({ error: "No artifact uploaded." });

            const artifactName = safeFilename(artifact.originalname);
            if (!artifactName) return res.status(400).json({ error: "Bad filename" });
            await r2.putObject(`users/${tree}/files/${artifactName}`, artifact.buffer, artifact.mimetype);

            let thumbName = null;
            if (thumbnail) {
                const t = safeFilename(thumbnail.originalname);
                if (t) {
                    thumbName = t;
                    await r2.putObject(`users/${tree}/thumbnails/${thumbName}`, thumbnail.buffer, thumbnail.mimetype);
                }
            }

            await auditLog.logQuietly(tree, (req.body && req.body.nodeId) || "(file storage)", [{
                type: "attachment", field: "file-uploaded",
                before: null,
                after: { filename: artifactName, mimeType: artifact.mimetype, bytes: artifact.size, thumbnail: thumbName },
            }], { editor: (req.body && req.body.editor) || req.user.username });

            const baseUrl = `${req.protocol}://${req.get("host")}`;
            res.json({
                filename: artifactName,
                mimeType: artifact.mimetype,
                fileUrl: `${baseUrl}/download/${tree}/${encodeURIComponent(artifactName)}`,
                thumbUrl: thumbName ? `${baseUrl}/thumbnail/${tree}/${encodeURIComponent(thumbName)}` : null,
            });
        } catch (err) {
            console.error("Upload failed:", err);
            res.status(500).json({ error: "Upload failed" });
        }
    }
);

// Attachment bytes are served only through /download and /thumbnail (both from
// R2). There is no static file mount - PDF thumbnails are made on the frontend.

// ---------------------------------------
// ---------- get all cluster info -------
// ---------------------------------------
app.get("/clusterInfo/:username", requireView, (req, res) => {
    const username = req.params.username;
    clusterInfoPath = path.join(__dirname, "users", username, "clusterinformation.json");

    console.log("Fetching cluster information from:", username, "from file:", clusterInfoPath);
    try { 
        const data = fs.readFileSync(clusterInfoPath, "utf8"); 
        clusterInformation = JSON.parse(data); 
        res.json(JSON.parse(data)); 
    } catch (err) { 
        res.status(404).json({ success: false, message: "Cluster information not found" }); 
    }
});
// ---------------------------------------
// ---- save new cluster info ------------
// ---------------------------------------
app.post('/clusterInfo', requireAdmin, (req, res) => {
    const { clusterID, data } = req.body;
    if (!clusterID || !data) {
        return res.status(400).json({ error: 'Missing clusterID or data' });
    }
    
    clusterInformation[clusterID] = data;
    saveClusterInformation();
    res.json({ success: true, message: 'Cluster information saved' });
});
// ------------ end cluster info routes ------------

// ---------------------------------------------------------
// ---------------- GEDCOM IMPORT ROUTES --------------------
// ---------------------------------------------------------
// Two-step (preview, then confirm) rather than upload-and-apply in one
// shot - preserves the human-review-before-it's-live property a git diff
// used to give when this was a local `.bat` + manual commit, just moved
// into the app. Preview parses the upload and returns a diff summary plus
// the full parsed payload; nothing is written until confirm sends that same
// payload back. No server-side pending-import state needed.
const gedUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        if (!/\.ged$/i.test(file.originalname || "")) {
            return cb(new Error("Expected a .ged file"));
        }
        cb(null, true);
    },
});

function gedUploadField(req, res, next) {
    const mw = gedUpload.single("gedFile");
    mw(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.message || "Upload rejected" });
        next();
    });
}

app.post("/importGedcom/:username/preview", requireAdmin, gedUploadField, async (req, res) => {
    const tree = req.params.username.toLowerCase();
    if (!req.file) return res.status(400).json({ error: "No .ged file uploaded." });

    let gedText;
    try {
        gedText = req.file.buffer.toString("utf8");
    } catch (err) {
        return res.status(400).json({ error: "Could not read the uploaded file as text." });
    }
    const charMatch = gedText.match(/\n1 CHAR (\S+)/);
    if (charMatch && charMatch[1].toUpperCase() !== "UTF-8") {
        return res.status(400).json({
            error: `This file declares "${charMatch[1]}" encoding, not UTF-8 - re-export as UTF-8 before importing.`,
        });
    }

    const report = progress.reporter(tree, req.query.progress);
    await report("Reading the file", 0);

    let parsed;
    try {
        parsed = importGedcom(gedText);
    } catch (err) {
        console.error("GEDCOM parse failed:", err);
        return res.status(400).json({ error: `Could not parse this .ged file: ${err.message}` });
    }

    try {
        await report("Comparing with the current tree", 55);
        const summary = await diffTreeData(tree, parsed);
        summary.locationGroups = await diffLocationGroups(tree, parsed);
        await report("Checking the changes made in this app", 80);
        summary.edits = personEdits.summarize(await personEdits.planImport(tree, parsed));
        summary.additions = personEdits.summarizeAdditions(await personEdits.planAdditions(tree, parsed));
        summary.removals = personEdits.summarizeRemovals(await personEdits.planRemovals(tree, parsed));
        summary.lifeEvents = personEdits.summarizeLife(await personEdits.planLifeImport(tree, parsed, await personEdits.planAdditions(tree, parsed)));

        // Best-effort archive of the raw upload to R2, so there's a durable
        // copy of the source file without depending on git. Not fatal if
        // R2 isn't configured or the put fails - the import can proceed.
        if (r2.configured) {
            const archiveName = `${Date.now()}-${safeFilename(req.file.originalname) || "import.ged"}`;
            r2.putObject(`users/${tree}/gedcom-imports/${archiveName}`, req.file.buffer, "text/plain")
                .catch((err) => console.error("GEDCOM archive to R2 failed (non-fatal):", err.message));
        }

        res.json({ success: true, summary, data: parsed });
    } catch (err) {
        console.error("GEDCOM preview failed:", err);
        res.status(500).json({ error: "Error comparing against the current tree." });
    }
});

// How far the preview or save carrying ?progress=<id> has got (null when nothing is known of it).
app.get("/importGedcom/:username/progress/:id", requireAdmin, (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ job: progress.read(req.params.username.toLowerCase(), req.params.id) });
});

app.post("/importGedcom/:username/confirm", requireAdmin, oneAtATime(async (req, res) => {
    const tree = req.params.username.toLowerCase();
    const { data } = req.body;
    if (!data) return res.status(400).json({ error: "Missing data" });

    const report = progress.reporter(tree, req.query.progress);
    try {
        await report("Applying the changes made in this app", 0);
        // Hand edits made in the app are re-applied over the fresh import (or
        // retired, or flagged) before it replaces TreeData - see design/tree-editing.md.
        const plan = await personEdits.planImport(tree, data);
        personEdits.applyPlan(plan, data);
        // People and relationships added in the app are laid over the import
        // (or matched to the person Ancestry now has) - see lib/additions.js.
        // People deleted in the app stay hidden until Ancestry drops them.
        const removePlan = await personEdits.planRemovals(tree, data);
        personEdits.applyRemovalsPlan(removePlan, data);
        const addPlan = await personEdits.planAdditions(tree, data);
        personEdits.applyAdditionsPlan(addPlan, data);
        // Residences and marriages entered here go on last: they may belong to added people.
        const lifePlan = await personEdits.planLifeImport(tree, data, addPlan);
        personEdits.applyLifePlan(lifePlan, data);
        const summary = await saveTreeData(tree, data, report);
        await report("Updating Ancestry updates", 94);
        summary.edits = await personEdits.commitPlan(tree, plan);
        summary.removals = await personEdits.commitRemovals(tree, removePlan);
        summary.additions = await personEdits.commitAdditions(tree, addPlan);
        summary.lifeEvents = await personEdits.commitLife(tree, lifePlan);
        console.log("GEDCOM import confirmed for", tree, JSON.stringify(summary));
        res.json({ success: true, summary });
    } catch (err) {
        console.error("GEDCOM import confirm failed:", err);
        res.status(500).json({ error: "Error saving the imported tree." });
    }
}));


// -------------------------------------------------
// ---- Hand edits to a person's core fields -------
// ---- (design/tree-editing.md, phase A) ----------
// -------------------------------------------------
function sendEditError(res, err, what) {
    if (err instanceof personEdits.EditError) {
        return res.status(err.status).json({ error: err.message, details: err.details });
    }
    console.error(what, err);
    res.status(500).json({ error: what });
}

app.put("/person/:username/:personId", requireAdmin, oneAtATime(async (req, res) => {
    const tree = req.params.username.toLowerCase();
    const { changes, note, source, editor } = req.body || {};
    try {
        const result = await personEdits.applyPersonEdit(tree, req.params.personId, changes, {
            note, source, editor: editor || req.user.username,
        });
        res.json({ success: true, ...result });
    } catch (err) {
        sendEditError(res, err, "Error saving the edit");
    }
}));

// A marriage date given while adding or linking a spouse is checked before
// anything is written, then saved as its own entry (see POST /lifeEvents).
const wantsMarriage = (relation, m) => relation === "spouse" && !!m && !!(String(m.date || "").trim() || String(m.place || "").trim());
function checkMarriage(relation, marriage) {
    if (!wantsMarriage(relation, marriage)) return;
    const v = validateMarriage(marriage);
    if (!v.ok) throw new personEdits.EditError(400, "The marriage details are not valid, so nothing was saved.", v.errors);
}
async function addMarriageWithLink(tree, relation, anchorId, spouseId, marriage, meta, result) {
    if (!wantsMarriage(relation, marriage)) return;
    try {
        await personEdits.addMarriage(tree, anchorId, { spouseId, date: marriage.date, place: marriage.place }, meta);
    } catch (err) {
        result.warnings = [...(result.warnings || []), { field: "marriage", warning: `The spouse was saved, but not the marriage: ${err.message}` }];
    }
}

// A residence or a marriage, with its date: { type: "residence"|"marriage",
// personId, spouseId (marriage), date, place, address (residence), ... }.
app.post("/lifeEvents/:username", requireAdmin, oneAtATime(async (req, res) => {
    const tree = req.params.username.toLowerCase();
    const { type, personId, spouseId, date, place, address, note, source, editor } = req.body || {};
    try {
        if (type !== "residence" && type !== "marriage") throw new personEdits.EditError(400, 'type must be "residence" or "marriage".');
        if (!personId) throw new personEdits.EditError(400, "Choose the person.");
        const meta = { note, source, editor: editor || req.user.username };
        const result = type === "residence"
            ? await personEdits.addResidence(tree, personId, { date, place, address }, meta)
            : await personEdits.addMarriage(tree, personId, { spouseId, date, place }, meta);
        res.json({ success: true, ...result });
    } catch (err) {
        sendEditError(res, err, "Error saving the entry");
    }
}));

// Add a child / father / mother / spouse (a new person plus the link to an existing one).
app.post("/additions/:username", requireAdmin, oneAtATime(async (req, res) => {
    const tree = req.params.username.toLowerCase();
    const { anchorId, relation, person, otherParentId, marriage, note, source, editor } = req.body || {};
    try {
        const meta = { note, source, editor: editor || req.user.username };
        checkMarriage(relation, marriage);
        const result = await personEdits.addRelative(tree, { anchorId, relation, person, otherParentId, ...meta });
        await addMarriageWithLink(tree, relation, anchorId, result.personId, marriage, meta, result);
        res.json({ success: true, ...result });
    } catch (err) {
        sendEditError(res, err, "Error adding the person");
    }
}));

// Load many field corrections at once (e.g. a research Tree-Fix checklist) as ordinary
// pending edits: preview what each would do, then apply the chosen ones. See lib/bulkEdits.js.
app.post("/person/:username/bulk/preview", requireAdmin, async (req, res) => {
    const tree = req.params.username.toLowerCase();
    try {
        res.json({ success: true, items: await bulkEdits.previewBulk(tree, (req.body || {}).items) });
    } catch (err) {
        sendEditError(res, err, "Error previewing the checklist edits");
    }
});
app.post("/person/:username/bulk", requireAdmin, oneAtATime(async (req, res) => {
    const tree = req.params.username.toLowerCase();
    const { items, editor } = req.body || {};
    try {
        res.json({ success: true, ...(await bulkEdits.applyBulk(tree, items, { editor: editor || req.user.username })) });
    } catch (err) {
        sendEditError(res, err, "Error loading the checklist edits");
    }
}));

// Delete a person: one added in this app is removed outright; one from Ancestry
// is hidden and logged as "delete in Ancestry" (can be restored until confirmed).
app.delete("/person/:username/:personId", requireAdmin, oneAtATime(async (req, res) => {
    const tree = req.params.username.toLowerCase();
    const { note, source, editor } = req.body || {};
    try {
        const result = await personEdits.removePerson(tree, req.params.personId, {
            note, source, editor: editor || req.user.username,
        });
        res.json({ success: true, ...result });
    } catch (err) {
        sendEditError(res, err, "Error deleting the person");
    }
}));

// Link two people who are already in the tree ("otherId is the <relation> of anchorId").
app.post("/additions/:username/link", requireAdmin, oneAtATime(async (req, res) => {
    const tree = req.params.username.toLowerCase();
    const { anchorId, relation, otherId, otherParentId, marriage, note, source, editor } = req.body || {};
    try {
        const meta = { note, source, editor: editor || req.user.username };
        checkMarriage(relation, marriage);
        const result = await personEdits.linkExisting(tree, { anchorId, relation, otherId, otherParentId, ...meta });
        await addMarriageWithLink(tree, relation, anchorId, otherId, marriage, meta, result);
        res.json({ success: true, ...result });
    } catch (err) {
        sendEditError(res, err, "Error linking the people");
    }
}));

app.get("/edits/:username", requireAdmin, async (req, res) => {
    const tree = req.params.username.toLowerCase();
    try {
        const edits = await personEdits.listEdits(tree, {
            status: req.query.status, personId: req.query.personId, limit: req.query.limit,
        });
        res.json({ success: true, edits });
    } catch (err) {
        sendEditError(res, err, "Error reading the edit log");
    }
});

const FIELD_LABELS = {
    name: "Name", sex: "Sex", birthdate: "Birth date", birthplace: "Birth place",
    deathdate: "Death date", deathplace: "Death place",
};
function csvCell(v) {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
// The to-do list for correcting Ancestry: what to change, from what, and why.
app.get("/edits/:username/export.csv", requireAdmin, async (req, res) => {
    const tree = req.params.username.toLowerCase();
    try {
        const edits = await personEdits.listEdits(tree, { status: req.query.status || "open", limit: 5000 });
        const head = ["Person", "Person id", "Field", "Change FROM (Ancestry's value)", "Change TO", "Source / note", "Edited by", "Date", "Status", "Ancestry now says (conflicts)"];
        const lines = [head.map(csvCell).join(",")];
        for (const e of edits) {
            if (e.type === "addPerson" || e.type === "addRelationship") {
                // additions: nothing to change FROM; the "TO" column says what to add in Ancestry
                const a = e.after || {};
                const text = e.type === "addPerson"
                    ? `Add person: ${a.name || ""}${a.sex ? ` (${a.sex})` : ""}; born ${[a.birthdate, a.birthplace].filter(Boolean).join(", ") || "unknown"}; died ${[a.deathdate, a.deathplace].filter(Boolean).join(", ") || "unknown/not recorded"}. ${(e.payload && e.payload.summary) || ""}`
                    : `Link: ${(e.payload && e.payload.summary) || ""}`;
                lines.push([
                    e.personName, e.personId, e.type === "addPerson" ? "New person" : "New relationship", "", text,
                    [e.source, e.note].filter(Boolean).join(" - "), e.editor,
                    e.createdAt ? new Date(e.createdAt).toISOString().slice(0, 10) : "", e.status, "",
                ].map(csvCell).join(","));
                continue;
            }
            if (e.type === "addResidence" || e.type === "addMarriage") {
                const marriage = e.type === "addMarriage";
                lines.push([
                    e.personName, e.personId, marriage ? "Marriage" : "New residence",
                    marriage ? describeMarriage(e.baseValue) : "",
                    marriage ? `Married ${describeEntry(e)}` : `Add residence: ${describeEntry(e)}`,
                    [e.source, e.note].filter(Boolean).join(" - "), e.editor,
                    e.createdAt ? new Date(e.createdAt).toISOString().slice(0, 10) : "", e.status, describeMarriage(e.ancestryValue),
                ].map(csvCell).join(","));
                continue;
            }
            if (e.type === "removePerson") {
                const b = e.before || {};
                const text = `Delete this person from Ancestry: ${b.name || e.personName}${b.sex ? ` (${b.sex})` : ""}; born ${[b.birthdate, b.birthplace].filter(Boolean).join(", ") || "unknown"}; died ${[b.deathdate, b.deathplace].filter(Boolean).join(", ") || "unknown/not recorded"}.`;
                lines.push([
                    e.personName, e.personId, "Delete person", "", text,
                    [e.source, e.note].filter(Boolean).join(" - "), e.editor,
                    e.createdAt ? new Date(e.createdAt).toISOString().slice(0, 10) : "", e.status, "",
                ].map(csvCell).join(","));
                continue;
            }
            lines.push([
                e.personName, e.personId, FIELD_LABELS[e.field] || e.field, e.baseValue, e.after,
                [e.source, e.note].filter(Boolean).join(" - "), e.editor,
                e.createdAt ? new Date(e.createdAt).toISOString().slice(0, 10) : "", e.status, e.ancestryValue,
            ].map(csvCell).join(","));
        }
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${tree}-ancestry-updates.csv"`);
        res.send("\ufeff" + lines.join("\r\n") + "\r\n");
    } catch (err) {
        sendEditError(res, err, "Error exporting the edit log");
    }
});

app.put("/edits/:username/:editId", requireAdmin, oneAtATime(async (req, res) => {
    const tree = req.params.username.toLowerCase();
    const { action, note, editor, nativeId } = req.body || {};
    try {
        const edit = await personEdits.setEditStatus(tree, req.params.editId, action, { by: editor || req.user.username, note, nativeId });
        res.json({ success: true, edit });
    } catch (err) {
        sendEditError(res, err, "Error updating the edit");
    }
}));

// -------------------------------------------------
// ---------- Get Family Tree Settings -------------
// -------------------------------------------------
app.get("/FamilyInfo/:username", requireView, async (req, res) => {
    const username = req.params.username;
    console.log("Fetching family information from Mongo for:", username);
    try {
        const doc = await TreeData.findOne({ tree: username }).lean();
        if (!doc) return res.status(404).json({ success: false, message: "Family info not found" });
        res.json({
            individuals: doc.individuals || {},
            families: doc.families || {},
            parents_of: doc.parentsOf || {},
            children_of: doc.childrenOf || {},
            spouses_of: doc.spousesOf || {},
        });
    } catch (err) {
        res.status(500).json({ success: false, message: "Error reading family info" });
    }
});

// -------------------------------------------------
// ---------- Load Color Group Settings -------------
// -------------------------------------------------
app.get("/ColorInfo/:username", requireView, (req, res) => {
    const username = req.params.username;
    const ColorInfoPath = path.join(__dirname, "users", username, "GED", "birthLocationColors.json");

    console.log("Fetching Color information from:", username, "from file:", ColorInfoPath);
    try { 
        const data = fs.readFileSync(ColorInfoPath, "utf8"); 
        res.json(JSON.parse(data)); 
    } catch (err) { 
        res.status(404).json({ success: false, message: "Cluster information not found" }); 
    }
});
// -------------------------------------------------
// ---------- Historical Events -------------
// -------------------------------------------------
app.get("/HistoricalEvents/:username", requireView, (req, res) => {
    const username = req.params.username;
    const Path = path.join(__dirname, "users", username, "GED", "HistoricalEvents.json");

    console.log("Fetching Historical Event information from:", username, "from file:", Path);
    try { 
        const data = fs.readFileSync(Path, "utf8"); 
        res.json(JSON.parse(data)); 
    } catch (err) { 
        res.status(404).json({ success: false, message: "Historical Event information not found" }); 
    }
});
// -------------------------------------------------
// ---------- Personal History Events -------------
// -------------------------------------------------
app.get("/PersonalHistoryEvents/:username", requireView, async (req, res) => {
    const username = req.params.username;
    console.log("Fetching Personal History Event information from Mongo for:", username);
    try {
        const docs = await PersonalEvent.find({ tree: username }).lean();
        const result = {};
        for (const doc of docs) {
            result[doc.personId] = { personId: doc.personId, name: doc.name, events: doc.events };
        }
        res.json(result);
    } catch (err) {
        res.status(500).json({ success: false, message: "Error reading personal history events" });
    }
});
// -------------------------------------------------
// ---------- Off Line Events -------------
// -------------------------------------------------
app.get("/OffLineEvents/:username", requireView, (req, res) => {
    const username = req.params.username;
    const Path = path.join(__dirname, "users", username, "GED", "offlineHistoricalEvents.json");

    console.log("Fetching Off Line Events information from:", username, "from file:", Path);
    try { 
        const data = fs.readFileSync(Path, "utf8"); 
        res.json(JSON.parse(data)); 
    } catch (err) { 
        res.status(404).json({ success: false, message: "Off Line Events information not found" }); 
    }
});
// -------------------------------------------------
// ---------- Birth Location Groups -------------
// -------------------------------------------------
app.get("/BirthLocationGroups/:username", requireView, async (req, res) => {
    const username = req.params.username;
    console.log("Fetching Birth Location Groups information from Mongo for:", username);
    try {
        const doc = await LocationGroups.findOne({ tree: username }).lean();
        if (!doc) return res.status(404).json({ success: false, message: "Birth Location Groups information not found" });
        res.json(doc.birth || {});
    } catch (err) {
        res.status(500).json({ success: false, message: "Error reading birth location groups" });
    }
});
// -------------------------------------------------
// ---------- Death Location Groups -------------
// -------------------------------------------------
app.get("/DeathLocationGroups/:username", requireView, async (req, res) => {
    const username = req.params.username;
    console.log("Fetching Death Location Groups information from Mongo for:", username);
    try {
        const doc = await LocationGroups.findOne({ tree: username }).lean();
        if (!doc) return res.status(404).json({ success: false, message: "Death Location Groups information not found" });
        res.json(doc.death || {});
    } catch (err) {
        res.status(500).json({ success: false, message: "Error reading death location groups" });
    }
});
// -------------------------------------------------
// ---------- GeoCode Calls -------------
// -------------------------------------------------
app.post("/api/geocode", requireView, async (req, res) => {

    const attempts = req.body.attempts;
    console.log("Geocoding attempts:", attempts);
    for (const query of attempts) {
        // -- if the query has already been geocoded and is in the cache, return the cached result --
        // ----------------------------------------------------------------------
        if (geoCache[query]) {
            console.log(`Cache hit for query: ${query} -> lat: ${geoCache[query].lat}, lon: ${geoCache[query].lon}`);
           return res.json(geoCache[query]);
        }

        // -- if not in cache, call the geocoding API --
        const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}`;
        const response = await fetch(url, {
            headers: {
                "User-Agent": "FamilyTreeMigrationMap/1.0"
            }
        });

        if (!response.ok) 
        {
            console.log(`Failed to geocode query: ${query}`);
            continue;
        }

        const results = await response.json();

        if (results.length > 0) {
            console.log(`Geocoding successful for query: ${query} -> lat: ${results[0].lat}, lon: ${results[0].lon}`);
            geoCache[query] = { lat: parseFloat(results[0].lat), lon: parseFloat(results[0].lon), usedQuery: query };
            saveCache();
            return res.json({
                lat: parseFloat(results[0].lat),
                lon: parseFloat(results[0].lon),
                usedQuery: query
            });
        }
    }

    res.status(404).json({ error: "Location not found" });
});
// -------------------------------------------------
// ---------- Save GeoCode Cache -------------
// -------------------------------------------------
function saveCache() {
    try {
        fs.writeFileSync(
            CACHE_FILE,
            JSON.stringify(geoCache, null, 2)
        );
    } catch (err) {
        console.error("Failed to save geoCache:", err);
    }
}
function loadCache() {
// Load cache on startup
    try {
        if (fs.existsSync(CACHE_FILE)) {
            geoCache = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
            console.log(`Loaded ${Object.keys(geoCache).length} cached locations`);
        }
    } catch (err) {
        console.error("Failed to load geoCache:", err);
    }
}
// Start the server -------------------------------------
const PORT = process.env.PORT || 4000;
// Load cache and start server
loadCache();
require("./db").connect()
    .then(() => {
        app.listen(PORT, () => {
            console.log(`GED Keepers server running on port ${PORT}`);
        });
    })
    .catch((err) => {
        console.error("FATAL: could not connect to MongoDB:", err.message);
        process.exit(1);
    });
