/* Cleared postings tab. Uses the dashboard's own card, badge and button styles.
   Loads the first time the tab is opened, and searches only when asked. */
(function () {
  "use strict";
  var root = document.getElementById("tab-postings");
  if (!root) return;

  var PAGE = 25;
  var rows = [], last = null, filter = "All", showPass = false, page = 0, opened = false, polling = false;
  var LABEL = { New: "Unreviewed", Watching: "Watching", Pursuing: "Pursuing", Pass: "Pass" };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function button(cls, text, onClick) {
    var b = el("button", cls, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  // Search
  var bar = el("div", "search-bar");
  var focus = el("input");
  focus.type = "text";
  focus.maxLength = 200;
  focus.placeholder = "Optional focus for a new search (e.g. Splunk in Chantilly)";
  focus.setAttribute("aria-label", "Focus for a new search");
  var go = button("", "Find new postings", startSearch);
  focus.addEventListener("keydown", function (e) { if (e.key === "Enter" && !go.disabled) startSearch(); });
  bar.append(focus, go);

  // Filters
  var toolbar = el("div", "toolbar");
  var filters = el("div", "filters");
  ["All", "Net new", "Watching", "Pursuing"].forEach(function (f) {
    var b = button("filter-btn" + (f === "All" ? " active" : ""), f, function () {
      filter = f;
      page = 0;
      filters.querySelectorAll("[data-f]").forEach(function (x) { x.classList.toggle("active", x.dataset.f === f); });
      draw();
    });
    b.dataset.f = f;
    filters.append(b);
  });
  var passBtn = button("filter-btn", "Pass: hidden", function () {
    showPass = !showPass;
    page = 0;
    passBtn.textContent = showPass ? "Pass: visible" : "Pass: hidden";
    passBtn.style.background = showPass ? "#FDECEA" : "";
    draw();
  });
  passBtn.style.color = passBtn.style.borderColor = "#A32D2D";
  filters.append(passBtn);
  var tools = el("div", "search-bar");
  tools.style.marginBottom = "0";
  var match = el("select");
  match.setAttribute("aria-label", "Skill match");
  [["", "Any skill match"], ["Strong", "Strong match"], ["Possible", "Possible match"], ["Weak", "Weak match"]].forEach(function (o) {
    var opt = el("option", "", o[1]);
    opt.value = o[0];
    match.append(opt);
  });
  match.addEventListener("change", function () { page = 0; draw(); });
  tools.append(match);
  toolbar.append(filters, tools);

  var stamp = el("div", "timestamp");
  var status = el("div");
  status.setAttribute("role", "status");
  var list = el("div");
  var pager = el("div", "pagination");
  var prev = button("page-btn", "← Previous", function () { page--; draw(); root.scrollIntoView(); });
  var info = el("span", "page-info");
  var next = button("page-btn", "Next →", function () { page++; draw(); root.scrollIntoView(); });
  pager.append(prev, info, next);
  var foot = el("div", "footer-note", "Vacancies that require TS/SCI with a polygraph. Searches run only when you click, and add only postings not already on file. Confirm each one is still open before acting on it.");
  root.append(bar, toolbar, stamp, status, list, pager, foot);

  function say(text, kind) {
    status.replaceChildren();
    if (text) status.append(el("div", "msg msg-" + (kind || "info"), text));
  }
  function api(url, method, body) {
    return fetch(url, body ? { method: method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined)
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) { var e = new Error(j.error || "Server returned " + r.status); e.status = r.status; throw e; }
          return j;
        });
      });
  }
  function date(s) {
    var p = s.split("-").map(Number);
    return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  function isNew(p) { return !!last && last.status === "done" && p.scan_id === last.id; }

  function showScan() {
    var running = !!last && last.status === "running";
    go.disabled = running;
    go.textContent = running ? "Searching..." : "Find new postings";
    go.style.opacity = running ? "0.5" : "";
    if (!last) { stamp.textContent = "No search run yet. Showing your starting list."; say(""); return; }
    if (running) { say("⏳ Searching for new postings. This can take a few minutes, and you can leave this page."); return; }
    stamp.textContent = "Last search: " + new Date(last.finished_at).toLocaleString();
    if (last.status === "failed") { say("The last search failed: " + last.error, "error"); return; }
    var known = last.known_count + " already on file.";
    say(last.new_count ? last.new_count + (last.new_count === 1 ? " new posting. " : " new postings. ") + known : "Nothing new this time. " + known);
  }

  function draw() {
    var shown = rows.filter(function (p) {
      if (p.status === "Pass" && !showPass) return false;
      if (filter === "Net new" && !isNew(p)) return false;
      if ((filter === "Watching" || filter === "Pursuing") && p.status !== filter) return false;
      return !match.value || p.skill_match === match.value;
    });
    var pages = Math.max(1, Math.ceil(shown.length / PAGE));
    page = Math.min(Math.max(page, 0), pages - 1);
    list.replaceChildren();
    shown.slice(page * PAGE, (page + 1) * PAGE).forEach(function (p) { list.append(card(p)); });
    if (!shown.length) list.append(el("p", "msg-empty", "No postings match this filter."));
    pager.style.display = pages > 1 ? "" : "none";
    prev.disabled = page === 0;
    next.disabled = page >= pages - 1;
    info.textContent = "Page " + (page + 1) + " of " + pages + " (" + shown.length + " postings)";
  }

  function card(p) {
    var box = el("div", "card"), head = el("div", "card-header"), left = el("div"), right = el("div", "card-actions");
    left.style.flex = "1";
    left.style.minWidth = "0";
    left.append(el("p", "card-title", p.title), el("p", "card-agency", p.firm + " · " + (p.location || "Location not stated")));
    var badges = el("div", "badges");
    if (isNew(p)) badges.append(el("span", "badge badge-purple", "Net new"));
    badges.append(el("span", "badge " + ({ Strong: "badge-green", Possible: "badge-orange" }[p.skill_match] || "badge-saved"), p.skill_match + " match"));
    badges.append(el("span", "badge badge-blue", p.polygraph === "Type not stated" ? "Polygraph, type not stated" : p.polygraph + " polygraph"));
    left.append(badges, el("p", "card-meta", p.posted_on ? "Posted " + date(p.posted_on) : "Posting date not stated"));
    if (p.notes) left.append(el("p", "card-meta", p.notes));

    var sel = el("select");
    sel.setAttribute("aria-label", "Status of " + p.title + " at " + p.firm);
    Object.keys(LABEL).forEach(function (s) {
      var o = el("option", "", LABEL[s]);
      o.value = s;
      sel.append(o);
    });
    sel.value = p.status;
    sel.addEventListener("change", function () {
      var want = sel.value;
      sel.disabled = true;
      api("/api/postings/" + p.id, "PATCH", { status: want }).then(function () {
        p.status = want;
        draw();
      }).catch(function (e) {
        sel.disabled = false;
        sel.value = p.status;
        say("Status not saved: " + e.message, "error");
      });
    });
    right.append(sel);
    if (/^https?:\/\//i.test(p.url)) {
      var a = el("a", "sam-link", "View posting →");
      a.href = p.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      right.append(a);
    }
    head.append(left, right);
    box.append(head);
    return box;
  }

  function load() {
    return api("/api/postings").then(function (d) {
      rows = d.postings;
      last = d.lastScan;
      showScan();
      draw();
      if (last && last.status === "running") poll(last.id);
    });
  }
  function poll(id) {
    if (polling) return;
    polling = true;
    (function check() {
      api("/api/postings/scans/" + id).then(function (d) {
        if (d.scan.status === "running") { setTimeout(check, 4000); return; }
        polling = false;
        page = 0;
        return load();
      }).catch(function () { polling = true; setTimeout(check, 10000); });
    })();
  }
  function startSearch() {
    go.disabled = true;
    api("/api/postings/scan", "POST", { focus: focus.value }).then(load).catch(function (e) {
      if (e.status === 409) return load();
      go.disabled = false;
      say(e.message, "error");
    });
  }

  window.openPostings = function () {
    if (opened) return;
    opened = true;
    say("Loading postings...");
    load().catch(function (e) { opened = false; say("Error loading postings: " + e.message, "error"); });
  };
  if (location.hash === "#postings") window.switchTab("postings");
})();
