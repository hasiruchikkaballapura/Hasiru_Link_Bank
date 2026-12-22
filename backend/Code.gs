/**
 * Hasiru Link Bank: BACKEND (standalone Apps Script project, department account)
 * The page is on GitHub Pages: https://hasiruchikkaballapura.github.io/Hasiru_Link_Bank/
 * This script keeps the list of links in the Google Sheet and answers the page with JSON.
 *
 * This file lives on GitHub (repository hasiruchikkaballapura/Hasiru_Link_Bank, folder backend/).
 * Do NOT edit it in the Apps Script editor: the next update from GitHub replaces it.
 * NEVER use "New deployment": it makes a new /exec link and the page stops working.
 *
 * Project Settings > Script Properties:
 *   SHEET_ID    the Google Sheet's ID (required)
 *   TOKEN_SALT  secret words (setupAll makes them if missing); signs each gadget's pass. Changing it signs every gadget out.
 *   ACCESS_CODE optional; if filled, a new gadget must enter this code once
 *
 * Functions the owner runs by hand:
 *   setupAll     once: adds the Links, People and Projects tabs with headings
 *   refreshList  after typing straight into the Sheet, to show it at once (otherwise within 5 minutes)
 */

const APP_VERSION = '1.1';
const TZ = 'Asia/Kolkata';
const CACHE_SECONDS = 300;

const TAB = { LINKS: 'Links', PEOPLE: 'People', PROJECTS: 'Projects' };

// Columns are found by heading name, so they can be moved. Add new ones only at the end.
const HEAD = {
  Links: ['Sl. No.', 'Link / Form Name', 'Added Date', 'Type', 'Project Name', 'Link', 'Added By',
          'Registered Name', 'Person ID', 'Show', 'Entry ID'],
  People: ['Person ID', 'Registered On', 'Name', 'Phone', 'Email', 'Allowed'],
  Projects: ['Project Name']
};
const START_PROJECTS = ['Hasiru Shaale', 'Parisara Utsava', 'Roadside Plantation', 'Environmental Action',
  'Regenerative Agriculture', 'Watershed Initiative', 'Nursery', 'Garden Department', 'Common for all'];

const MAX = { name: 120, by: 60, project: 60, url: 2000, email: 120 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* ============ Entry points ============ */

function doGet() {
  return reply_(function () { return { app: 'Hasiru Link Bank', version: APP_VERSION }; });
}

function doPost(e) {
  return reply_(function () {
    let b;
    try { b = JSON.parse(e.postData.contents); } catch (err) { b = null; }
    if (!b || typeof b !== 'object') throw fail_('BAD', 'Invalid request.');
    switch (b.action) {
      case 'register': return register_(b);
      case 'list': person_(b.token); return list_();
      case 'add': return add_(person_(b.token), b.entry);
      default: throw fail_('BAD', 'Unknown action.');
    }
  });
}

function reply_(fn) {
  let out;
  try { out = { ok: true, data: fn() }; }
  catch (err) {
    // Only our own messages go to the page. Anything else is treated as "busy, try again".
    if (!err.code) console.error(err && err.stack || err);
    out = err.code ? { ok: false, code: err.code, error: err.message }
                   : { ok: false, code: 'BUSY', error: 'The list is busy. Please try again.' };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(code, message) { const e = new Error(message); e.code = code; return e; }

/* ============ People: asked once per gadget ============ */

function register_(b) {
  const name = text_(b.name, MAX.by), email = text_(b.email, MAX.email).toLowerCase();
  const phone = String(b.phone || '').replace(/[^\d+]/g, '');
  const entryId = id_(b.entryId);
  if (name.length < 2) throw fail_('BAD', 'Please enter your name.');
  if (!/^\+?\d{10,15}$/.test(phone)) throw fail_('BAD', 'Please enter a correct phone number.');
  if (!EMAIL_RE.test(email)) throw fail_('BAD', 'Please enter a correct email address.');
  checkCode_(b.code);

  return locked_(function () {
    const cache = CacheService.getScriptCache();
    const before = cache.get('reg_' + entryId);           // same request sent twice
    if (before) return { token: before };
    const t = table_(TAB.PEOPLE);
    let max = 0;
    t.rows.forEach(function (r) { max = Math.max(max, Number(String(r['Person ID']).replace(/\D/g, '')) || 0); });
    const pid = 'P-' + String(max + 1).padStart(4, '0');
    append_(t, { 'Person ID': pid, 'Registered On': new Date(), 'Name': name, 'Phone': phone, 'Email': email, 'Allowed': 'Yes' },
      ['Name', 'Phone', 'Email']);
    cache.remove('people');
    const token = pid + '.' + sign_(pid);
    cache.put('reg_' + entryId, token, 21600);
    return { token: token };
  });
}

function checkCode_(code) {
  const real = String(prop_('ACCESS_CODE') || '').trim();
  if (!real) return;
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('code_fails') || 0);
  if (fails >= 10) throw fail_('BAD', 'Too many wrong codes. Please wait 15 minutes and try again.');
  if (!String(code || '').trim()) throw fail_('CODE', 'Please enter the access code.');
  if (String(code).trim() !== real) {
    cache.put('code_fails', String(fails + 1), 900);
    throw fail_('CODE', 'That access code is not correct. Please check with your team.');
  }
}

/** Checks the gadget's pass and returns the person it belongs to. */
function person_(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || parts[1] !== sign_(parts[0])) throw fail_('AUTH', 'Please enter your details once more.');
  const cache = CacheService.getScriptCache();
  let people = JSON.parse(cache.get('people') || 'null');
  if (!people || !people[parts[0]]) {
    people = {};
    table_(TAB.PEOPLE).rows.forEach(function (r) {
      people[r['Person ID']] = [String(r['Name']), String(r['Allowed']).trim().toLowerCase() !== 'no'];
    });
    try { cache.put('people', JSON.stringify(people), CACHE_SECONDS); } catch (err) { /* too big: read it each time */ }
  }
  const p = people[parts[0]];
  if (!p) throw fail_('AUTH', 'Please enter your details once more.');
  if (!p[1]) throw fail_('BLOCKED', 'This gadget no longer has access. Please contact the office.');
  return { id: parts[0], name: p[0] };
}

function sign_(value) {
  const salt = prop_('TOKEN_SALT');
  if (!salt) throw fail_('BAD', 'Hasiru Link Bank is not set up yet (run setupAll).');
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(value, salt)).replace(/=+$/, '');
}

/* ============ The list ============ */

/** Everything the page needs in one answer. Never includes phone, email or who added a link. */
function list_() {
  const cache = CacheService.getScriptCache();
  const key = 'list_' + (prop_('DATA_VERSION') || '0');
  const saved = readBig_(cache, key);
  if (saved) return JSON.parse(saved);
  const links = [];
  table_(TAB.LINKS).rows.forEach(function (r, i) {
    const url = String(r['Link']).trim();
    if (!/^https?:\/\//i.test(url) || String(r['Show']).trim().toLowerCase() === 'no') return;
    links.push(publicRow_(r, i));
  });
  const projects = table_(TAB.PROJECTS).rows.map(function (r) { return String(r['Project Name']).trim(); }).filter(String);
  const out = { links: links, projects: projects };
  writeBig_(cache, key, JSON.stringify(out));
  return out;
}

function publicRow_(r, i) {
  const url = String(r['Link']).trim(), d = r['Added Date'];
  return {
    id: String(r['Entry ID'] || 'row-' + (i + 2)),
    n: Number(r['Sl. No.']) || i + 1,
    name: String(r['Link / Form Name']).trim() || url,
    at: d instanceof Date ? d.toISOString() : '',
    type: String(r['Type']).trim() || linkType_(url),
    project: String(r['Project Name']).trim(),
    url: url
  };
}

function add_(person, x) {
  x = x || {};
  const entryId = id_(x.id);
  const name = text_(x.name, MAX.name), by = text_(x.by, MAX.by), project = text_(x.project, MAX.project);
  const url = String(x.url || '').trim();
  // An address can't always tell an article from a web form, so the person may correct that one point.
  const auto = linkType_(url), either = ['Web Form', 'Article'];
  const type = either.indexOf(auto) >= 0 && either.indexOf(x.type) >= 0 ? x.type : auto;
  if (by.length < 2) throw fail_('BAD', 'Please enter your name.');
  if (name.length < 2) throw fail_('BAD', 'Please enter the link or form name.');
  if (!project) throw fail_('BAD', 'Please choose the project.');
  if (url.length > MAX.url || !/^https?:\/\/[^\s\/]+\.[^\s]+$/i.test(url)) throw fail_('BAD', 'Please paste a full, correct link.');

  return locked_(function () {
    const t = table_(TAB.LINKS), key = linkKey_(url);
    let max = 0, same = null, twin = null;
    t.rows.forEach(function (r, i) {
      max = Math.max(max, Number(r['Sl. No.']) || 0);
      if (r['Entry ID'] === entryId) same = publicRow_(r, i);
      if (r['Link'] && String(r['Show']).trim().toLowerCase() !== 'no' && linkKey_(String(r['Link'])) === key) twin = r;
    });
    if (same) return same;                                 // same save sent twice: recorded once
    if (twin) throw fail_('DUPLICATE', 'This link is already in the list as "' + twin['Link / Form Name'] + '".');

    // A link added offline keeps the time it was added on the gadget.
    const now = Date.now(), at = Number(x.at);
    const when = new Date(at > now - 60 * 864e5 && at <= now ? at : now);
    const row = {
      'Sl. No.': max + 1, 'Link / Form Name': name, 'Added Date': when, 'Type': type, 'Project Name': project,
      'Link': url, 'Added By': by, 'Registered Name': person.name, 'Person ID': person.id, 'Show': 'Yes', 'Entry ID': entryId
    };
    append_(t, row, ['Link / Form Name', 'Project Name', 'Link', 'Added By', 'Registered Name']);
    raiseVersion_();
    return publicRow_(row, t.rows.length);
  });
}

/** Google files get their own type; YouTube and articles are recognised; the rest is "Web Form". Same rule on the page. */
function linkType_(url) {
  const m = String(url).match(/^https?:\/\/([^\/?#:]+)([^?#]*)/i);
  if (!m) return 'Web Form';
  const host = m[1].toLowerCase(), path = m[2];
  if (host === 'forms.gle') return 'Google Form';
  if (host === 'docs.google.com') {
    if (/\/spreadsheets\//.test(path)) return 'Google Sheet';
    if (/\/document\//.test(path)) return 'Google Doc';
    if (/\/presentation\//.test(path)) return 'Google Slides';
    if (/\/forms\//.test(path)) return 'Google Form';
    if (/\/file\//.test(path)) return 'Drive File';
  }
  if (host === 'drive.google.com') return /\/folders\//.test(path) ? 'Drive Folder' : 'Drive File';
  if (/(^|\.)(youtube\.com|youtube-nocookie\.com)$|^youtu\.be$/.test(host)) return 'YouTube';
  if (isArticle_(host, path)) return 'Article';
  return 'Web Form';
}

/** A web link that looks like something to read: known reading sites, or words like /blog/ or /2026/12/ in the address. */
function isArticle_(host, path) {
  return /(^|\.)(wikipedia\.org|medium\.com|substack\.com|blogspot\.[a-z.]+|wordpress\.com|thehindu\.com|indianexpress\.com|hindustantimes\.com|deccanherald\.com|timesofindia\.indiatimes\.com|prajavani\.net|vijaykarnataka\.com|thebetterindia\.com|downtoearth\.org\.in|mongabay\.com|bbc\.com|bbc\.co\.uk|theguardian\.com|nytimes\.com|nature\.com|sciencedirect\.com|researchgate\.net)$/.test(host) && path.length > 1 ||
    /\/(articles?|blogs?|news|story|stories|posts?|wisdom)\/./i.test(path) || /\/20\d\d\/\d\d?\//.test(path);
}

/** Two addresses of the same thing give the same key. Different tabs of one Sheet count as different links. */
function linkKey_(url) {
  const u = String(url).trim();
  const f = u.match(/^https?:\/\/(?:docs|drive)\.google\.com\/.*?(?:\/d\/(?!e\/)|\/folders\/|[?&]id=)([\w-]{15,})/i);
  if (f) {
    const g = u.match(/[?#&]gid=(\d+)/);
    return 'g:' + f[1] + (g && g[1] !== '0' ? ':' + g[1] : '');
  }
  const parts = u.replace(/^https?:\/\/(www\.)?/i, '').split('#'), q = parts[0].split('?');
  const query = (q[1] || '').split('&').filter(function (p) { return p && !/^(utm_\w+|usp|si|fbclid|gclid)=/i.test(p); }).sort().join('&');
  const slash = q[0].indexOf('/'), host = (slash < 0 ? q[0] : q[0].slice(0, slash)).toLowerCase();
  return host + (slash < 0 ? '' : q[0].slice(slash)).replace(/\/+$/, '') + (query ? '?' + query : '') + (parts[1] ? '#' + parts[1] : '');
}

/* ============ Sheet helpers ============ */

function book_() {
  const id = prop_('SHEET_ID');
  if (!id) throw fail_('BAD', 'Hasiru Link Bank is not set up yet (SHEET_ID missing).');
  return SpreadsheetApp.openById(id);
}

function table_(name) {
  const sh = book_().getSheetByName(name);
  if (!sh) throw fail_('BAD', 'Hasiru Link Bank is not set up yet (run setupAll).');
  const all = sh.getDataRange().getValues();
  const head = all[0].map(function (h) { return String(h).trim(); });
  HEAD[name].forEach(function (h) {
    if (head.indexOf(h) < 0) throw fail_('BAD', 'The heading "' + h + '" is missing in the ' + name + ' tab.');
  });
  const rows = all.slice(1).map(function (r) {
    const o = {};
    head.forEach(function (h, i) { if (h) o[h] = r[i]; });
    return o;
  });
  return { sheet: sh, head: head, rows: rows };
}

/** Writes one row under the last one. Text columns stay plain text, so nothing typed can run as a formula. */
function append_(t, obj, textCols) {
  const row = t.head.map(function (h) {
    const v = obj[h] === undefined ? '' : obj[h];
    return textCols.indexOf(h) >= 0 && /^[=+\-@']/.test(v) ? "'" + v : v;
  });
  const range = t.sheet.getRange(t.rows.length + 2, 1, 1, t.head.length);
  range.setNumberFormats([t.head.map(function (h) {
    return obj[h] instanceof Date ? 'dd/MM/yyyy HH:mm' : textCols.indexOf(h) >= 0 ? '@' : 'General';
  })]);
  range.setValues([row]);
  SpreadsheetApp.flush();
}

function locked_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw fail_('BUSY', 'The list is busy. Please try again.');
  try { return fn(); } finally { lock.releaseLock(); }
}

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function raiseVersion_() { PropertiesService.getScriptProperties().setProperty('DATA_VERSION', String(Date.now())); }
function text_(v, max) { return String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); }
function id_(v) {
  const s = String(v || '');
  if (!/^[\w-]{8,64}$/.test(s)) throw fail_('BAD', 'Invalid request.');
  return s;
}

/** The server memory takes 100 KB per item, so a long list is kept in pieces. */
function writeBig_(cache, key, s) {
  const size = 30000, all = {}, n = Math.ceil(s.length / size);
  for (let i = 0; i < n; i++) all[key + '_' + i] = s.slice(i * size, (i + 1) * size);
  all[key] = String(n);
  try { cache.putAll(all, CACHE_SECONDS); } catch (err) { /* works without it, only slower */ }
}
function readBig_(cache, key) {
  const n = Number(cache.get(key) || 0);
  if (!n) return null;
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(key + '_' + i);
  const got = cache.getAll(keys);
  return keys.every(function (k) { return got[k]; }) ? keys.map(function (k) { return got[k]; }).join('') : null;
}

/* ============ Run by the owner ============ */

function setupAll() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TOKEN_SALT')) props.setProperty('TOKEN_SALT', Utilities.getUuid() + Utilities.getUuid());
  const book = book_();
  book.setSpreadsheetTimeZone(TZ);                         // so dates in the Sheet show India time
  Object.keys(HEAD).forEach(function (name) {
    const sh = book.getSheetByName(name) || book.insertSheet(name), cols = HEAD[name];
    if (sh.getLastRow() > 0) return;                       // already has content: left alone
    sh.getRange(1, 1, 1, cols.length).setValues([cols])
      .setFontWeight('bold').setBackground('#24452a').setFontColor('#ffffff').setVerticalAlignment('middle');
    sh.setFrozenRows(1);
    sh.setRowHeight(1, 34);
    cols.forEach(function (h, i) {
      sh.setColumnWidth(i + 1, { 'Sl. No.': 60, 'Link / Form Name': 260, 'Link': 320, 'Show': 70, 'Allowed': 80, 'Email': 220, 'Project Name': 200 }[h] || 140);
    });
    const yesNo = cols.indexOf(name === TAB.LINKS ? 'Show' : 'Allowed') + 1;
    if (yesNo) {
      sh.getRange(2, yesNo, sh.getMaxRows() - 1, 1)
        .setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['Yes', 'No'], true).build());
    }
    if (name === TAB.PROJECTS) sh.getRange(2, 1, START_PROJECTS.length, 1).setValues(START_PROJECTS.map(function (p) { return [p]; }));
    else sh.getRange(1, 1, sh.getMaxRows(), cols.length).createFilter();
  });
  raiseVersion_();
  console.log('Hasiru Link Bank is ready: tabs Links, People and Projects are in place.');
}

function refreshList() {
  raiseVersion_();
  CacheService.getScriptCache().remove('people');
  console.log('Done. The page shows the latest Sheet now.');
}
