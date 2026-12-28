'use strict';
/* Finds out why the SAM.gov tab is not loading. Uses one API request.
   Run where the dashboard's variables are set:  railway run node sam-check.js */
const NAICS = '541512';
const names = ['SAM_API_KEY', 'SAM_GOV_API_KEY', 'SAMGOV_API_KEY'];
const name = names.find((n) => process.env[n]);
const mmddyyyy = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;

async function main() {
  if (!name) {
    return `No SAM key found. Looked for ${names.join(', ')}. If the dashboard uses another name, run: SAM_API_KEY=$YOUR_NAME node sam-check.js`;
  }
  const key = process.env[name].trim();
  if (key !== process.env[name]) console.log(`Note: ${name} has a stray space or line break around it. Fix that too.`);
  const to = new Date();
  const from = new Date(to.getTime() - 7 * 86400000);
  const q = new URLSearchParams({ api_key: key, postedFrom: mmddyyyy(from), postedTo: mmddyyyy(to), ncode: NAICS, limit: '1', offset: '0' });
  let res;
  try {
    res = await fetch(`https://api.sam.gov/opportunities/v2/search?${q}`, { headers: { 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(60000) });
  } catch (e) {
    return `Could not reach SAM.gov (${e.name}). Try again later. If it keeps failing, it is a network or SAM outage, not your key.`;
  }
  const text = (await res.text()).split(key).join('[key]');
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  if (res.status === 200 && body && typeof body.totalRecords !== 'undefined') {
    return `SAM.gov is working: ${body.totalRecords} notices for NAICS ${NAICS} in the last 7 days. The key is fine, so the fault is in the dashboard's own code. Send Claude the Railway log lines from a SAM refresh.`;
  }
  if (res.status === 401 || res.status === 403 || /invalid api_key|API_KEY_(INVALID|EXPIRED|MISSING)/i.test(text)) {
    return `SAM.gov rejected the key (${res.status}). It has most likely expired. Get a new one at SAM.gov > Account Details > Public API Key, then update ${name} in Railway and redeploy.`;
  }
  if (res.status === 429) return 'The key works but has used up its daily requests. Wait for the reset, or ask your SAM entity administrator for a role, which raises the limit.';
  if (res.status === 404) return 'SAM.gov answered 404. It uses that for "no data", and some developers report it for a missing key too. Generate a new key and run this again.';
  return `Unexpected answer from SAM.gov: ${res.status} ${text.slice(0, 300)}`;
}
main().then(console.log);
