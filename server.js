const express = require("express");
const fetch = require("node-fetch");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");
const { createPostings } = require("./postings");

const app = express();
const PORT = process.env.PORT || 3000;
const SAM_API_KEY = (process.env.SAM_API_KEY || "").trim();
const ANTHROPIC_API_KEY = (process.env.ANTHROPIC_API_KEY || "").trim();
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || "";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000
});
// Without this, a dropped idle connection would crash the whole app.
pool.on("error", function(err) { console.error("Database connection dropped:", err.message); });

app.use(function(req, res, next) {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});

app.use(express.json());

app.get("/health", function(_req, res) {
  res.json({ status: "ok", key: SAM_API_KEY ? "set" : "missing", anthropic: ANTHROPIC_API_KEY ? "set" : "missing" });
});

// ── LOGIN ─────────────────────────────────────────────────
// Off until DASHBOARD_PASSWORD is set in Railway. Any user name works.
app.use(function(req, res, next) {
  if (!DASHBOARD_PASSWORD) return next();
  var auth = Buffer.from((req.headers.authorization || "").replace(/^Basic /i, ""), "base64").toString();
  var given = auth.slice(auth.indexOf(":") + 1);
  var hash = function(v) { return crypto.createHash("sha256").update(v).digest(); };
  if (crypto.timingSafeEqual(hash(given), hash(DASHBOARD_PASSWORD))) return next();
  res.set("WWW-Authenticate", 'Basic realm="Dashboard", charset="UTF-8"');
  res.status(401).send("Password required");
});

app.use(express.static(path.join(__dirname, "public")));

// ── CLEARED POSTINGS (page: /postings.html) ───────────────
app.use(createPostings({ pool: pool, apiKey: ANTHROPIC_API_KEY, fetchImpl: global.fetch || fetch }));

// ── STATUSES ──────────────────────────────────────────────
app.get("/statuses", async function(req, res) {
  try {
    var result = await pool.query("SELECT id, type, status FROM statuses");
    var statuses = {};
    result.rows.forEach(function(row) { statuses[row.id] = { status: row.status, type: row.type }; });
    res.json(statuses);
  } catch(err) {
    console.error("Statuses error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post("/statuses", async function(req, res) {
  try {
    await pool.query(
      "INSERT INTO statuses (id, type, status) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET status = $3, updated_at = NOW()",
      [req.body.id, req.body.type, req.body.status]
    );
    res.json({ ok: true });
  } catch(err) {
    console.error("Save status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── OPPORTUNITIES ─────────────────────────────────────────
app.get("/opportunities/saved", async function(req, res) {
  try {
    var result = await pool.query("SELECT * FROM opportunities ORDER BY first_saved DESC");
    res.json(result.rows);
  } catch(err) {
    console.error("Load opportunities error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post("/opportunities/saved", async function(req, res) {
  try {
    var o = req.body;
    await pool.query(
      "INSERT INTO opportunities (notice_id, title, agency, naics_code, set_aside, type, response_deadline, ui_link, first_saved) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW()) ON CONFLICT (notice_id) DO UPDATE SET title=$2, agency=$3, naics_code=$4, set_aside=$5, type=$6, response_deadline=$7, ui_link=$8",
      [o.noticeId, o.title, o.agency, o.naicsCode, o.typeOfSetAsideDescription, o.type, o.responseDeadLine, o.uiLink]
    );
    res.json({ ok: true });
  } catch(err) {
    console.error("Save opportunity error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post("/opportunities/delete", async function(req, res) {
  try {
    await pool.query("DELETE FROM opportunities WHERE notice_id = $1", [req.body.id]);
    await pool.query("DELETE FROM statuses WHERE id = $1", [req.body.id]);
    res.json({ ok: true });
  } catch(err) {
    console.error("Delete opportunity error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// SAM.gov takes one NAICS code per request and limits requests per day,
// so results are kept for an hour and paging is done here.
const SAM_CACHE_MS = 60 * 60 * 1000;
const SAM_PAGE = 1000;
const samCache = new Map();

function samError(status, message, detail) {
  var err = new Error(message);
  err.status = status;
  err.detail = detail;
  return err;
}

async function fetchNaics(code, base) {
  var params = new URLSearchParams(Object.assign({}, base, { api_key: SAM_API_KEY, ncode: code, limit: String(SAM_PAGE), offset: "0" }));
  // Never log this address: it contains the API key.
  console.log("SAM.gov: requesting NAICS " + code + ", " + base.postedFrom + " to " + base.postedTo);
  var controller = new AbortController();
  var timer = setTimeout(function() { controller.abort(); }, 60000);
  var samRes, text;
  try {
    samRes = await fetch("https://api.sam.gov/opportunities/v2/search?" + params.toString(),
      { signal: controller.signal, headers: { "Accept": "application/json", "Accept-Encoding": "identity" } });
    text = await samRes.text();
  } catch(err) {
    console.error("SAM.gov: NAICS " + code + " request failed (" + err.name + ")");
    throw samError(502, "Could not reach SAM.gov. Try again in a few minutes.");
  } finally {
    clearTimeout(timer);
  }
  if (SAM_API_KEY) text = text.split(SAM_API_KEY).join("[key]");
  console.log("SAM.gov: NAICS " + code + " answered " + samRes.status);
  if (samRes.status === 404) return { rows: [], total: 0, empty404: true };
  if (!samRes.ok) {
    var detail = text.slice(0, 300);
    console.error("SAM.gov detail:", detail);
    if (samRes.status === 401 || samRes.status === 403) throw samError(502, "SAM.gov rejected the API key (" + samRes.status + "). Replace SAM_API_KEY in Railway.", detail);
    if (samRes.status === 429) throw samError(502, "SAM.gov's daily request limit is used up. Try again after it resets.", detail);
    throw samError(502, "SAM.gov error " + samRes.status, detail);
  }
  var data;
  try { data = JSON.parse(text); } catch(err) { throw samError(502, "SAM.gov sent an unreadable answer. Try again later."); }
  var rows = data.opportunitiesData || [];
  return { rows: rows, total: data.totalRecords || rows.length };
}

async function loadOpportunities(codes, base) {
  // The first request goes alone, so a rejected key costs one request and not four.
  var results = [await fetchNaics(codes[0], base)];
  results = results.concat(await Promise.all(codes.slice(1).map(function(c) { return fetchNaics(c, base); })));
  if (results.every(function(r) { return r.empty404; })) console.log("SAM.gov: 404 for every code. That means no data, or possibly a missing key.");
  var seen = new Set(), all = [], truncated = false;
  results.forEach(function(r) {
    if (r.total > r.rows.length) truncated = true;
    r.rows.forEach(function(o) {
      if (o.noticeId && seen.has(o.noticeId)) return;
      seen.add(o.noticeId);
      all.push(o);
    });
  });
  all.sort(function(a, b) { return String(b.postedDate || "").localeCompare(String(a.postedDate || "")); });
  if (truncated) console.log("SAM.gov: more than " + SAM_PAGE + " notices for a code; narrow the dates to see them all.");
  return { rows: all, truncated: truncated };
}

function getOpportunities(codes, base) {
  var key = JSON.stringify([codes, base]);
  var hit = samCache.get(key);
  if (hit && Date.now() - hit.at < SAM_CACHE_MS) return hit.promise;
  samCache.forEach(function(v, k) { if (Date.now() - v.at >= SAM_CACHE_MS) samCache.delete(k); });
  if (samCache.size >= 20) samCache.delete(samCache.keys().next().value);
  var entry = { at: Date.now(), promise: loadOpportunities(codes, base) };
  samCache.set(key, entry);
  entry.promise.catch(function() { if (samCache.get(key) === entry) samCache.delete(key); });
  return entry.promise;
}

app.get("/opportunities", async function(req, res) {
  try {
    var today = new Date();
    function fmt(d) {
      var dd = new Date(d);
      return (dd.getMonth()+1).toString().padStart(2,"0") + "/" + dd.getDate().toString().padStart(2,"0") + "/" + dd.getFullYear();
    }
    var postedFrom     = decodeURIComponent(req.query.postedFrom || fmt(today - 30 * 86400000));
    var postedTo       = decodeURIComponent(req.query.postedTo   || fmt(today));
    var naicsCode      = req.query.naicsCode      || "541512,541519,541330,541690";
    var typeOfSetAside = req.query.typeOfSetAside || "";
    var keyword        = (req.query.q             || "").toLowerCase().trim();
    var pageLimit      = Math.max(1, parseInt(req.query.limit) || 25);
    var pageOffset     = Math.max(0, parseInt(req.query.offset) || 0);
    if (!SAM_API_KEY) throw samError(503, "SAM_API_KEY is not set in Railway.");
    var codes = Array.from(new Set(String(naicsCode).split(",").map(function(c) { return c.trim(); }).filter(function(c) { return /^\d{2,6}$/.test(c); }))).slice(0, 8);
    if (!codes.length) throw samError(400, "Enter a NAICS code of up to 6 digits.");
    var base = { postedFrom: postedFrom, postedTo: postedTo };
    if (typeOfSetAside) base.typeOfSetAside = typeOfSetAside;
    var loaded = await getOpportunities(codes, base);
    var opportunities = loaded.rows;
    if (keyword) {
      var terms = keyword.split(/\s+/).filter(Boolean);
      opportunities = opportunities.filter(function(o) {
        var haystack = [o.title||"", o.fullParentPathName||"", o.naicsCode||"", o.typeOfSetAsideDescription||""].join(" ").toLowerCase();
        return terms.every(function(term) { return haystack.includes(term); });
      });
    }
    res.json({ totalRecords: opportunities.length, opportunitiesData: opportunities.slice(pageOffset, pageOffset + pageLimit), truncated: loaded.truncated });
  } catch(err) {
    console.error("Opportunities error:", err.message);
    res.status(err.status || 500).json({ error: err.message, detail: err.detail });
  }
});

// ── PRIMES ────────────────────────────────────────────────
app.get("/primes/saved", async function(req, res) {
  try {
    var result = await pool.query("SELECT * FROM primes ORDER BY first_seen DESC");
    res.json(result.rows);
  } catch(err) {
    console.error("Load primes error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post("/primes/saved", async function(req, res) {
  try {
    var p = req.body;
    var pid = p.name.trim().toLowerCase().replace(/\s+/g, "_");
    await pool.query(
      "INSERT INTO primes (id, name, reason, signals, url, award_date, first_seen) VALUES ($1,$2,$3,$4,$5,$6,NOW()) ON CONFLICT (id) DO UPDATE SET reason=$3, signals=$4, url=$5, award_date=$6",
      [pid, p.name, p.reason, JSON.stringify(p.signals || []), p.url || null, p.awardDate || null]
    );
    res.json({ ok: true });
  } catch(err) {
    console.error("Save prime error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post("/primes/delete", async function(req, res) {
  try {
    await pool.query("DELETE FROM primes WHERE id = $1", [req.body.id]);
    await pool.query("DELETE FROM statuses WHERE id = $1", [req.body.id]);
    res.json({ ok: true });
  } catch(err) {
    console.error("Delete prime error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get("/primes", async function(req, res) {
  try {
    console.log("Primes: calling Anthropic API with web search");
    var prompt = "You are a government contracting BD researcher. TriPointe Technologies is a 12-person small business specializing in cybersecurity, systems administration, application development, and data analytics. They serve as a subcontractor on defense and intelligence programs. Identify exactly 3 prime contractors for teaming outreach. They must hold OASIS, STARS III, or CIO-SP3 vehicles OR have recent defense/intelligence awards OR be hiring cleared TS/SCI cybersecurity or IT SMEs. YOU MUST RESPOND WITH ONLY A JSON ARRAY. NO OTHER TEXT. NO PREAMBLE. NO EXPLANATION. Start your response with [ and end with ]. Each object must have: id (string), name (string), reason (string), signals (array of strings), url (string or null), awardDate (string or null).";
    var controller = new AbortController();
    var timeout = setTimeout(function() { controller.abort(); }, 120000);
    var apiRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json", "Accept": "application/json", "Accept-Encoding": "identity", "x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: "claude-haiku-4-5-20251001", max_tokens: 1500, tools: [{ type: "web_search_20250305", name: "web_search" }], messages: [{ role: "user", content: prompt }] })
    });
    clearTimeout(timeout);
    var responseData = await apiRes.json();
    if (responseData.error) throw new Error(JSON.stringify(responseData.error));
    if (responseData.type === "error") throw new Error(JSON.stringify(responseData));
    var text = (responseData.content || []).filter(function(b) { return b.type === "text"; }).map(function(b) { return b.text; }).join("");
    if (!text) throw new Error("No text in response");
    var match = text.match(/\[[\s\S]*\]/);
    if (!match) throw new Error("No JSON array found in: " + text.slice(0, 200));
    var parsed = JSON.parse(match[0]);
    res.json(Array.isArray(parsed) ? parsed : []);
  } catch(err) {
    console.error("Primes error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── STARTUP ───────────────────────────────────────────────
function databaseHost() {
  try { var u = new URL(process.env.DATABASE_URL); return u.hostname + ":" + (u.port || 5432); }
  catch(err) { return "not a valid address"; }
}

async function initDatabase() {
  try {
    await pool.query("SELECT 1");
    console.log("Database connection OK");
    await pool.query("CREATE TABLE IF NOT EXISTS statuses (id TEXT PRIMARY KEY, type TEXT NOT NULL, status TEXT NOT NULL, updated_at TIMESTAMP DEFAULT NOW())");
    await pool.query("CREATE TABLE IF NOT EXISTS primes (id TEXT PRIMARY KEY, name TEXT NOT NULL, reason TEXT, signals TEXT, url TEXT, award_date TEXT, first_seen TIMESTAMP DEFAULT NOW())");
    await pool.query("CREATE TABLE IF NOT EXISTS opportunities (notice_id TEXT PRIMARY KEY, title TEXT, agency TEXT, naics_code TEXT, set_aside TEXT, type TEXT, response_deadline TEXT, ui_link TEXT, first_saved TIMESTAMP DEFAULT NOW())");
    console.log("Database ready");
  } catch(err) {
    console.error("Database init error:", err.message, "- trying again in 30 seconds");
    setTimeout(initDatabase, 30000);
  }
}

console.log("DATABASE_URL present:", !!process.env.DATABASE_URL, "- host:", databaseHost());
if (!DASHBOARD_PASSWORD) console.log("Warning: DASHBOARD_PASSWORD is not set, so anyone with the address can use this dashboard.");
app.listen(PORT, function() { console.log("Server running on port " + PORT); });
initDatabase();
