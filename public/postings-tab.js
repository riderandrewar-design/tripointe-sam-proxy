/* Cleared Postings tab. Renders into <div id="cleared-postings"></div>.
   All text is set with textContent and all handlers with addEventListener,
   so odd characters in job titles cannot break the page. */
(function () {
  'use strict';
  const root = document.getElementById('cleared-postings');
  if (!root) return;

  const CSS = `
  #cleared-postings{color:inherit;font:inherit}
  #cleared-postings .cp-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 12px}
  #cleared-postings input,#cleared-postings select,#cleared-postings button{font:inherit;font-size:14px;padding:7px 10px;border:1px solid #8a94a6;border-radius:6px;background:transparent;color:inherit}
  #cleared-postings select option{color:#111;background:#fff}
  #cleared-postings .cp-focus{flex:1 1 240px;min-width:0}
  #cleared-postings .cp-go{background:#1d4ed8;border-color:#1d4ed8;color:#fff;font-weight:600;cursor:pointer}
  #cleared-postings .cp-go:disabled{opacity:.6;cursor:default}
  #cleared-postings :focus-visible{outline:2px solid #3b82f6;outline-offset:2px}
  #cleared-postings .cp-msg{min-height:1.4em;margin:0 0 12px;font-size:14px}
  #cleared-postings .cp-msg.err{color:#dc2626;font-weight:600}
  #cleared-postings .cp-wrap{overflow-x:auto}
  #cleared-postings table{border-collapse:collapse;width:100%;font-size:14px}
  #cleared-postings th,#cleared-postings td{text-align:left;vertical-align:top;padding:9px 10px;border-bottom:1px solid rgba(138,148,166,.35)}
  #cleared-postings th{font-size:13px;white-space:nowrap}
  #cleared-postings td.cp-job{min-width:240px}
  #cleared-postings td a{color:inherit;font-weight:600;text-decoration:underline;text-underline-offset:2px}
  #cleared-postings .cp-note{display:block;font-size:13px;opacity:.8;margin-top:2px}
  #cleared-postings .cp-new{display:inline-block;margin-right:6px;padding:1px 6px;border-radius:4px;background:#15803d;color:#fff;font-size:12px;font-weight:600}
  #cleared-postings .cp-nowrap{white-space:nowrap}`;

  const el = (tag, props = {}, kids = []) => {
    const n = Object.assign(document.createElement(tag), props);
    kids.forEach((k) => n.append(k));
    return n;
  };
  const select = (label, options) => {
    const s = el('select');
    s.setAttribute('aria-label', label);
    options.forEach(([v, t]) => s.append(el('option', { value: v, textContent: t })));
    return s;
  };

  document.head.append(el('style', { textContent: CSS }));
  const focus = el('input', { className: 'cp-focus', type: 'text', maxLength: 200, placeholder: 'Optional focus, e.g. Splunk in Chantilly' });
  focus.setAttribute('aria-label', 'Search focus');
  const go = el('button', { className: 'cp-go', type: 'button', textContent: 'Find new postings' });
  const msg = el('p', { className: 'cp-msg' });
  msg.setAttribute('role', 'status');
  const find = el('input', { type: 'search', placeholder: 'Filter this list' });
  find.setAttribute('aria-label', 'Filter this list');
  const show = select('Show', [['active', 'All but passed'], ['latest', 'Latest search only'], ['Watching', 'Watching'], ['Pursuing', 'Pursuing'], ['Pass', 'Passed'], ['all', 'Everything']]);
  const match = select('Skill match', [['', 'Any skill match'], ['Strong', 'Strong'], ['Possible', 'Possible'], ['Weak', 'Weak']]);
  const count = el('span', { className: 'cp-nowrap' });
  const body = el('tbody');
  const head = el('tr', {}, ['Vacancy', 'Firm', 'Location', 'Match', 'Polygraph', 'Posted', 'Status'].map((t) => {
    const h = el('th', { textContent: t }); h.scope = 'col'; return h;
  }));
  root.append(
    el('div', { className: 'cp-bar' }, [focus, go]), msg,
    el('div', { className: 'cp-bar' }, [find, show, match, count]),
    el('div', { className: 'cp-wrap' }, [el('table', {}, [el('thead', {}, [head]), body])]));

  let rows = [];
  let last = null;

  const say = (text, isError) => { msg.textContent = text; msg.classList.toggle('err', !!isError); };
  async function api(url, opts) {
    const r = await fetch(url, opts);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status });
    return j;
  }
  const day = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };

  function describe(s) {
    if (!s) return 'No search run yet. This list starts with the postings you already reviewed.';
    if (s.status === 'running') return 'Searching. This can take a few minutes, and you can leave this page.';
    if (s.status === 'failed') return `The last search failed: ${s.error}`;
    const when = new Date(s.finished_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const n = s.new_count === 1 ? '1 new posting' : `${s.new_count} new postings`;
    return `Last search ${when}: ${s.new_count ? n : 'nothing new'}. ${s.known_count} already on file.`;
  }

  function draw() {
    const q = find.value.trim().toLowerCase();
    const list = rows.filter((p) => {
      if (show.value === 'active' && p.status === 'Pass') return false;
      if (show.value === 'latest' && !(last && p.scan_id === last.id)) return false;
      if (STATUS.includes(show.value) && p.status !== show.value) return false;
      if (match.value && p.skill_match !== match.value) return false;
      return !q || [p.firm, p.title, p.location, p.notes].join(' ').toLowerCase().includes(q);
    });
    count.textContent = `${list.length} of ${rows.length}`;
    body.replaceChildren(...list.map(line));
    if (!list.length) {
      const td = el('td', { colSpan: 7, textContent: 'No postings match these filters.' });
      body.append(el('tr', {}, [td]));
    }
  }

  const STATUS = ['New', 'Watching', 'Pursuing', 'Pass'];
  function line(p) {
    const job = el('td', { className: 'cp-job' });
    if (last && last.status === 'done' && p.scan_id === last.id) job.append(el('span', { className: 'cp-new', textContent: 'Net new' }));
    if (/^https?:\/\//i.test(p.url)) job.append(el('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', textContent: p.title }));
    else job.append(p.title);
    if (p.notes) job.append(el('span', { className: 'cp-note', textContent: p.notes }));
    const pick = select(`Status of ${p.title} at ${p.firm}`, STATUS.map((s) => [s, s]));
    pick.value = p.status;
    pick.addEventListener('change', async () => {
      const before = p.status;
      pick.disabled = true;
      try {
        await api(`/api/postings/${p.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: pick.value }) });
        p.status = pick.value;
        draw();
      } catch (e) {
        pick.value = before;
        say(`Status not saved: ${e.message}`, true);
      }
      pick.disabled = false;
    });
    return el('tr', {}, [job,
      el('td', { textContent: p.firm }), el('td', { textContent: p.location || 'Not stated' }),
      el('td', { textContent: p.skill_match }), el('td', { textContent: p.polygraph }),
      el('td', { className: 'cp-nowrap', textContent: p.posted_on ? day(p.posted_on) : 'Not stated' }), el('td', {}, [pick])]);
  }

  async function load() {
    const d = await api('/api/postings');
    rows = d.postings;
    last = d.lastScan;
    const running = !!last && last.status === 'running';
    go.disabled = running;
    go.textContent = running ? 'Searching…' : 'Find new postings';
    say(describe(last), !!last && last.status === 'failed');
    draw();
    if (running) setTimeout(() => poll(last.id), 4000);
  }

  let polling = null;
  async function poll(id) {
    if (polling && polling !== id) return;
    polling = id;
    try {
      const { scan } = await api(`/api/postings/scans/${id}`);
      if (scan.status === 'running') { setTimeout(() => poll(id), 4000); return; }
      polling = null;
      await load();
    } catch (e) {
      setTimeout(() => poll(id), 10000); // brief network loss: keep checking
    }
  }

  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      await api('/api/postings/scan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ focus: focus.value }) });
      await load();
    } catch (e) {
      if (e.status === 409) { await load().catch(() => {}); return; }
      go.disabled = false;
      say(e.message, true);
    }
  });
  focus.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !go.disabled) go.click(); });
  find.addEventListener('input', draw);
  show.addEventListener('change', draw);
  match.addEventListener('change', draw);
  load().catch((e) => say(`Could not load postings: ${e.message}`, true));
})();
