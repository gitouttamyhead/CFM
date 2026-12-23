/**
 * Click-through tests for the shared insight listing (insights-list.js) and
 * detail (insight-detail.js) pages across all 10 HTML entry points.
 *
 * Uses an in-memory Firestore + TinyMCE stub — no network, no real data.
 * Run: npm run test:e2e:insights
 */
const assert = require('assert');
const { launch } = require('./e2e/harness');
const { buildSearchDoc, searchDocId } = require('../search-index');

const DOC_ID_SENTINEL = '__name__';

function buildFirebaseStub(seed, role) {
  return `
(function () {
  var store = ${JSON.stringify(seed)};
  var role = ${JSON.stringify(role || 'admin')};
  var user = { uid: 'u1', email: 'test@example.com', displayName: 'Tester' };
  var seq = 100;
  var DOC_ID = ${JSON.stringify(DOC_ID_SENTINEL)};

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function applyUpdate(existing, patch) {
    var next = Object.assign({}, existing);
    Object.keys(patch).forEach(function (k) {
      var val = patch[k];
      if (val && val.__op === 'arrayUnion') {
        var cur = Array.isArray(next[k]) ? next[k].slice() : [];
        val.items.forEach(function (x) { if (cur.indexOf(x) < 0) cur.push(x); });
        next[k] = cur;
      } else if (val && val.__op === 'arrayRemove') {
        var arr = Array.isArray(next[k]) ? next[k].slice() : [];
        next[k] = arr.filter(function (x) { return val.items.indexOf(x) < 0; });
      } else if (val && val.__op === 'serverTimestamp') {
        next[k] = Date.now();
      } else if (val && val.__op === 'increment') {
        next[k] = (next[k] || 0) + val.n;
      } else {
        next[k] = val;
      }
    });
    return next;
  }

  function makeDocSnap(id, data) {
    return {
      id: id,
      exists: data !== undefined,
      data: function () { return data === undefined ? undefined : clone(data); }
    };
  }

  function isInsightCol(name) {
    return name === 'insights' || name === 'gospelInsights' || name === 'otherInsights' || name === 'insightSearch';
  }
  function canEdit() { return role === 'admin' || role === 'editor'; }
  function denied() {
    var err = new Error('Missing or insufficient permissions.');
    err.code = 'permission-denied';
    return Promise.reject(err);
  }

  function makeQuery(collName, filters, order, lim, afterId) {
    return {
      where: function (field, op, value) {
        return makeQuery(collName, filters.concat([{ field: field, op: op, value: value }]), order, lim, afterId);
      },
      orderBy: function (field, dir) {
        return makeQuery(collName, filters, { field: field, dir: dir || 'asc' }, lim, afterId);
      },
      limit: function (n) {
        return makeQuery(collName, filters, order, n, afterId);
      },
      startAfter: function (docSnap) {
        return makeQuery(collName, filters, order, lim, docSnap && docSnap.id);
      },
      get: function () {
        // Mirror strict firestore.rules: non-editors must filter to status == 'published'.
        if (isInsightCol(collName) && !canEdit()) {
          var hasPublishedFilter = filters.some(function (f) {
            return f.field === 'status' && f.op === '==' && f.value === 'published';
          });
          if (!hasPublishedFilter) return denied();
        }
        var coll = store[collName] || {};
        var rows = Object.keys(coll).map(function (id) { return { id: id, data: coll[id] }; });
        filters.forEach(function (f) {
          rows = rows.filter(function (r) {
            var v = f.field === DOC_ID ? r.id : r.data[f.field];
            if (f.op === '==') return v === f.value;
            if (f.op === 'in') return Array.isArray(f.value) && f.value.indexOf(v) >= 0;
            return true;
          });
        });
        if (order) {
          rows.sort(function (a, b) {
            var av = a.data[order.field] || 0;
            var bv = b.data[order.field] || 0;
            return order.dir === 'desc' ? bv - av : av - bv;
          });
        }
        if (afterId) {
          var idx = rows.findIndex(function (r) { return r.id === afterId; });
          if (idx >= 0) rows = rows.slice(idx + 1);
        }
        if (typeof lim === 'number') rows = rows.slice(0, lim);
        var docs = rows.map(function (r) { return makeDocSnap(r.id, r.data); });
        return Promise.resolve({
          empty: docs.length === 0,
          docs: docs,
          forEach: function (cb) { docs.forEach(cb); }
        });
      }
    };
  }

  window.__store = store;
  window.firebase = {
    apps: [],
    firestore: {
      FieldPath: { documentId: function () { return DOC_ID; } },
      FieldValue: {
        serverTimestamp: function () { return { __op: 'serverTimestamp' }; },
        increment: function (n) { return { __op: 'increment', n: n }; },
        arrayUnion: function () { return { __op: 'arrayUnion', items: Array.prototype.slice.call(arguments) }; },
        arrayRemove: function () { return { __op: 'arrayRemove', items: Array.prototype.slice.call(arguments) }; }
      }
    }
  };
  window.db = {
    collection: function (name) {
      if (!store[name]) store[name] = {};
      var q = makeQuery(name, [], null, null, null);
      q.doc = function (id) {
        return {
          id: id,
          get: function () {
            if (name === 'users' && id === user.uid) {
              return Promise.resolve(makeDocSnap(id, { role: role, name: 'Tester', email: user.email }));
            }
            var data = store[name][id];
            if (isInsightCol(name) && !canEdit() && data && data.status !== 'published') {
              return denied();
            }
            return Promise.resolve(makeDocSnap(id, data));
          },
          set: function (data) {
            store[name][id] = applyUpdate({}, data);
            return Promise.resolve();
          },
          update: function (patch) {
            store[name][id] = applyUpdate(store[name][id] || {}, patch);
            return Promise.resolve();
          },
          delete: function () {
            delete store[name][id];
            return Promise.resolve();
          }
        };
      };
      q.add = function (data) {
        var id = 'new-' + (++seq);
        store[name][id] = applyUpdate({}, data);
        return Promise.resolve({ id: id });
      };
      return q;
    }
  };
  window.storage = {};
  window.auth = {
    currentUser: user,
    onAuthStateChanged: function (cb) { setTimeout(function () { cb(user); }, 0); return function () {}; },
    signOut: function () { return Promise.resolve(); }
  };
})();
`;
}

const TINYMCE_STUB = `
(function () {
  var instances = {};
  window.tinymce = {
    init: function (cfg) {
      var id = (cfg.selector || '').replace(/^#/, '');
      var content = '';
      var editor = {
        getContent: function () { return content; },
        setContent: function (html) { content = html || ''; },
        remove: function () { delete instances[id]; },
        on: function (ev, cb) { if (ev === 'init') setTimeout(cb, 0); }
      };
      instances[id] = editor;
      if (cfg.setup) cfg.setup(editor);
    },
    get: function (id) { return instances[id] || null; }
  };
})();
`;

async function openPage(h, urlPath, seed, role) {
  const page = await h.newPage({
    firebaseStub: buildFirebaseStub(seed || {}, role || 'admin'),
    onRoute: (route, url) => {
      const clean = url.split('?')[0];
      if (clean.endsWith('/app-config.js')) {
        route.fulfill({ contentType: 'application/javascript', body: 'window.TINYMCE_API_KEY="stub";' });
        return true;
      }
      if (clean.endsWith('/tinymce-loader.js') || /cdn\.tiny\.cloud/.test(url)) {
        route.fulfill({ contentType: 'application/javascript', body: TINYMCE_STUB });
        return true;
      }
      if (/dompurify/.test(url)) {
        route.fulfill({ contentType: 'application/javascript', body: 'window.DOMPurify={sanitize:function(s){return String(s);}};' });
        return true;
      }
      return false;
    },
  });
  page.on('dialog', (d) => d.accept());
  await page.goto(h.baseUrl + urlPath);
  return page;
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function noErrors(page) {
  assert.deepStrictEqual(page.consoleErrors, [], 'uncaught page errors');
  assert.deepStrictEqual(page.badResponses, [], '404/500 responses from local server');
}

function withSearchIndex(seed) {
  const next = JSON.parse(JSON.stringify(seed || {}));
  next.insightSearch = next.insightSearch || {};
  ['insights', 'gospelInsights', 'otherInsights'].forEach((coll) => {
    Object.entries(next[coll] || {}).forEach(([id, data]) => {
      next.insightSearch[searchDocId(coll, id)] = buildSearchDoc({
        sourceCollection: coll,
        sourceId: id,
        data,
      });
    });
  });
  return next;
}

async function waitForSearchReady(page) {
  await page.waitForSelector('#searchInput', { timeout: 5000 });
  await page.waitForFunction(() => {
    const status = document.getElementById('searchStatus');
    return status && status.textContent === '';
  }, null, { timeout: 5000 });
}

const SAMPLE_SEED = {
  insights: {
    'ot-main': {
      title: 'Malachi Overview',
      content: '<p>Main body</p>',
      summary: 'Short summary',
      tags: ['malachi', 'tithing'],
      category: 'Old Testament',
      status: 'published',
      created: 2000,
      viewCount: 12,
      lastViewedAt: 2500,
      relatedTo: null,
      relatedInsights: ['ot-sub'],
    },
    'ot-sub': {
      title: 'Windows of Heaven',
      content: '<p>Sub body</p>',
      tags: ['tithing'],
      category: 'Scripture', // matches real detail-page behavior: fetched by ID chunk
      status: 'published',
      created: 1500,
      relatedTo: 'ot-main',
    },
    'nt-main': {
      title: 'Matthew 1',
      content: '<p>NT body</p>',
      tags: ['nt'],
      category: 'New Testament',
      status: 'published',
      created: 1000,
      relatedTo: null,
      relatedInsights: [],
    },
  },
  gospelInsights: {
    'g-main': {
      title: 'Grace',
      content: '<p>Grace body</p>',
      tags: ['grace'],
      category: 'Gospel Topics',
      status: 'published',
      created: 2000,
      relatedTo: null,
    },
    'g-sub': {
      title: 'Grace & Works',
      content: '<p>Sub grace</p>',
      tags: ['grace'],
      category: 'Gospel Topics',
      status: 'published',
      created: 1000,
      relatedTo: 'g-main',
    },
  },
  otherInsights: {
    'o-main': {
      title: 'Study Habits',
      content: '<p>Other body</p>',
      tags: ['study'],
      category: 'Other',
      status: 'published',
      created: 1000,
      relatedTo: null,
    },
  },
};

function makeDraftSeed() {
  const s = JSON.parse(JSON.stringify(SAMPLE_SEED));
  s.insights['ot-main'].relatedInsights.push('ot-sub-draft');
  s.insights['ot-sub-draft'] = {
    title: 'Upcoming Sub Draft',
    content: '<p>Not ready yet</p>',
    tags: ['tithing'],
    category: 'Scripture',
    status: 'draft',
    created: 2100,
    relatedTo: 'ot-main',
  };
  s.insights['ot-draft'] = {
    title: 'Future Week Draft',
    content: '<p>Secret draft</p>',
    summary: 'WIP',
    tags: ['future'],
    category: 'Old Testament',
    status: 'draft',
    created: 3000,
    updatedAt: 3200,
    viewCount: 99,
    lastViewedAt: 3100,
    relatedTo: null,
    relatedInsights: ['ot-draft-child-pub'],
  };
  s.insights['ot-draft-child-pub'] = {
    title: 'Child Of Draft Parent',
    content: '<p>Attached to a draft parent</p>',
    tags: ['future'],
    category: 'Old Testament',
    status: 'published',
    created: 4000,
    relatedTo: 'ot-draft',
  };
  return s;
}

test('Scripture listing renders main insight and fetches relatedInsights child by ID', async (h) => {
  const page = await openPage(h, '/old-testament.html', SAMPLE_SEED, 'admin');
  await page.waitForSelector('.main-insight');
  const text = await page.innerText('#insights-list');
  assert.match(text, /Malachi Overview/);
  assert.match(text, /Windows of Heaven/);
  assert.doesNotMatch(text, /Matthew 1/, 'should filter to Old Testament category');
  noErrors(page);
});

test('Gospel & Other listings link children via relatedTo', async (h) => {
  const page = await openPage(h, '/gospel.html', SAMPLE_SEED, 'admin');
  await page.waitForSelector('.main-insight');
  const text = await page.innerText('#insights-list');
  assert.match(text, /Grace/);
  assert.match(text, /Grace & Works/);
  const href = await page.getAttribute('.main-insight .insight-link', 'href');
  assert.strictEqual(href, 'insight-gospel.html?id=g-main&collection=gospelInsights');
  noErrors(page);
});

test('All 7 listing pages load without errors for regular users and hide admin controls', async (h) => {
  const pages = [
    '/old-testament.html',
    '/new-testament.html',
    '/book-of-mormon.html',
    '/doctrine-and-covenants.html',
    '/pearl-of-great-price.html',
    '/gospel.html',
    '/other.html',
  ];
  for (const p of pages) {
    const page = await openPage(h, p, SAMPLE_SEED, 'user');
    await page.waitForSelector('.container');
    await page.waitForTimeout(150);
    assert.strictEqual(await page.isVisible('#addInsightBtn'), false, p + ': add button visible to user');
    assert.strictEqual(await page.locator('.insight-actions').count(), 0, p + ': actions visible to user');
    noErrors(page);
  }
});

test('Edit reloads title, summary, tags (fixed insightSections bug), and content', async (h) => {
  const page = await openPage(h, '/old-testament.html', SAMPLE_SEED, 'admin');
  await page.waitForSelector('.main-insight');
  await page.click('.main-insight button[data-action="edit"]');
  await page.waitForSelector('#insightModal[style*="block"]');
  await page.waitForTimeout(50);
  assert.strictEqual(await page.inputValue('#insightTitle'), 'Malachi Overview');
  assert.strictEqual(await page.inputValue('#insightSummary'), 'Short summary');
  assert.strictEqual(await page.inputValue('#insightTags'), 'malachi, tithing');
  const body = await page.evaluate(() => window.tinymce.get('quillEditor').getContent());
  assert.strictEqual(body, '<p>Main body</p>');

  await page.fill('#insightTitle', 'Malachi Updated');
  await page.click('#insightForm button[type="submit"]');
  await page.waitForTimeout(150);
  assert.match(await page.innerText('#insights-list'), /Malachi Updated/);
  noErrors(page);
});

test('Add main insight and add related insight both persist and render', async (h) => {
  const page = await openPage(h, '/other.html', SAMPLE_SEED, 'editor');
  await page.waitForSelector('.main-insight');
  await page.click('#addInsightBtn');
  await page.waitForTimeout(50);
  await page.fill('#insightTitle', 'New Note');
  await page.fill('#insightTags', 'alpha, beta');
  await page.evaluate(() => window.tinymce.get('quillEditor').setContent('<p>Hello</p>'));
  await page.click('#insightForm button[type="submit"]');
  await page.waitForTimeout(150);
  assert.match(await page.innerText('#insights-list'), /New Note/);
  const newSearch = await page.evaluate(() => {
    const insight = Object.entries(window.__store.otherInsights).find(([, d]) => d.title === 'New Note');
    const search = insight && window.__store.insightSearch['otherInsights_' + insight[0]];
    return search || null;
  });
  assert.ok(newSearch, 'saving a main insight should upsert insightSearch');
  assert.strictEqual(newSearch.searchText, 'Hello');
  assert.strictEqual(newSearch.status, 'published');

  await page.click('.main-insight button[data-action="add-related"][data-id="o-main"]');
  await page.waitForTimeout(50);
  await page.fill('#insightTitle', 'Child Note');
  await page.evaluate(() => window.tinymce.get('quillEditor').setContent('<p>Child</p>'));
  await page.click('#insightForm button[type="submit"]');
  await page.waitForTimeout(150);
  assert.match(await page.innerText('#insights-list'), /Child Note/);
  const parent = await page.evaluate(() => window.__store.otherInsights['o-main']);
  assert.strictEqual(parent.relatedInsights.length, 1);
  const childSearch = await page.evaluate(() => {
    const child = Object.entries(window.__store.otherInsights).find(([, d]) => d.title === 'Child Note');
    return child ? window.__store.insightSearch['otherInsights_' + child[0]] : null;
  });
  assert.ok(childSearch, 'saving a related insight should upsert insightSearch');
  assert.strictEqual(childSearch.relatedTo, 'o-main');
  noErrors(page);
});

test('Delete related insight removes child and updates parent relatedInsights', async (h) => {
  const page = await openPage(h, '/old-testament.html', SAMPLE_SEED, 'admin');
  await page.waitForSelector('.sub-insights-list');
  await page.click('.sub-insights-list button[data-action="delete"][data-id="ot-sub"]');
  await page.waitForTimeout(150);
  assert.doesNotMatch(await page.innerText('#insights-list'), /Windows of Heaven/);
  const state = await page.evaluate(() => ({
    child: window.__store.insights['ot-sub'],
    parentRefs: window.__store.insights['ot-main'].relatedInsights,
  }));
  assert.strictEqual(state.child, undefined);
  assert.deepStrictEqual(state.parentRefs, []);
  const deletedSearch = await page.evaluate(() => window.__store.insightSearch && window.__store.insightSearch['insights_ot-sub']);
  assert.strictEqual(deletedSearch, undefined, 'deleting a related insight should remove its search doc');
  noErrors(page);
});

test('All 3 detail pages load cleanly (including insight-gospel without #createRelatedBtn)', async (h) => {
  const cases = [
    ['/insight-scripture.html?id=ot-main&collection=insights', 'Malachi Overview', true],
    ['/insight-gospel.html?id=g-main&collection=gospelInsights', 'Grace', false],
    ['/insight-other.html?id=o-main&collection=otherInsights', 'Study Habits', true],
  ];
  for (const [url, title, hasBtn] of cases) {
    const page = await openPage(h, url, SAMPLE_SEED, 'admin');
    await page.waitForFunction(() => document.getElementById('insightTitle').textContent.length > 0);
    assert.strictEqual(await page.textContent('#insightTitle'), title);
    assert.strictEqual(await page.locator('#createRelatedBtn').count(), hasBtn ? 1 : 0);
    if (hasBtn) assert.strictEqual(await page.isVisible('#createRelatedBtn'), true);
    noErrors(page);
  }
});

test('Detail page Create Related Insight saves and attaches to parent', async (h) => {
  const page = await openPage(h, '/insight-scripture.html?id=ot-main&collection=insights', SAMPLE_SEED, 'admin');
  await page.waitForSelector('#createRelatedBtn');
  await page.click('#createRelatedBtn');
  await page.waitForTimeout(50);
  await page.fill('#relatedTitle', 'Deep Dive');
  await page.fill('#relatedTags', 'study');
  await page.evaluate(() => window.tinymce.get('relatedQuillEditor').setContent('<p>Notes</p>'));
  await page.click('#relatedForm button[type="submit"]');
  await page.waitForTimeout(150);
  const refs = await page.evaluate(() => window.__store.insights['ot-main'].relatedInsights);
  assert.strictEqual(refs.length, 2);
  const detailChildSearch = await page.evaluate(() => {
    const child = Object.entries(window.__store.insights).find(([, d]) => d.title === 'Deep Dive');
    return child ? window.__store.insightSearch['insights_' + child[0]] : null;
  });
  assert.ok(detailChildSearch, 'detail-page related save should upsert insightSearch');
  assert.strictEqual(detailChildSearch.searchText, 'Notes');
  noErrors(page);
});

test('Admin can save a new insight as draft, sees badge, and quick-publishes with fresh created timestamp', async (h) => {
  const page = await openPage(h, '/other.html', SAMPLE_SEED, 'admin');
  await page.waitForSelector('.main-insight');
  await page.click('#addInsightBtn');
  await page.waitForTimeout(50);
  await page.fill('#insightTitle', 'WIP Lesson');
  await page.evaluate(() => window.tinymce.get('quillEditor').setContent('<p>Draft body</p>'));
  await page.click('#saveDraftBtn');
  await page.waitForTimeout(150);

  const listText = await page.innerText('#insights-list');
  assert.match(listText, /WIP Lesson/);
  assert.strictEqual(await page.locator('.insight-card--draft').count(), 1);
  const createdBefore = await page.evaluate(() => {
    const doc = Object.values(window.__store.otherInsights).find((d) => d.title === 'WIP Lesson');
    return { status: doc.status, created: doc.created };
  });
  assert.strictEqual(createdBefore.status, 'draft');

  // Bump stub clock forward by waiting briefly before publishing
  await page.waitForTimeout(15);
  await page.click('.insight-card--draft button[data-action="publish"]');
  await page.waitForTimeout(150);
  assert.strictEqual(await page.locator('.insight-card--draft').count(), 0);
  const after = await page.evaluate(() => {
    const entry = Object.entries(window.__store.otherInsights).find(([, d]) => d.title === 'WIP Lesson');
    const search = entry && window.__store.insightSearch['otherInsights_' + entry[0]];
    return { status: entry[1].status, created: entry[1].created, searchStatus: search && search.status };
  });
  assert.strictEqual(after.status, 'published');
  assert.strictEqual(after.searchStatus, 'published', 'quick publish should update insightSearch status');
  assert.ok(after.created !== createdBefore.created, 'publish should stamp fresh created timestamp');
  noErrors(page);
});

test('Editing a published insight preserves created timestamp; Move to Draft unpublishes', async (h) => {
  const page = await openPage(h, '/old-testament.html', SAMPLE_SEED, 'admin');
  await page.waitForSelector('.main-insight');
  await page.click('.main-insight button[data-action="edit"]');
  await page.waitForSelector('#insightModal[style*="block"]');
  assert.strictEqual((await page.textContent('#publishInsightBtn')).trim(), 'Update');
  assert.strictEqual((await page.textContent('#saveDraftBtn')).trim(), 'Move to Draft');

  await page.fill('#insightTitle', 'Malachi Edited');
  await page.click('#publishInsightBtn');
  await page.waitForTimeout(150);
  const edited = await page.evaluate(() => window.__store.insights['ot-main']);
  assert.strictEqual(edited.title, 'Malachi Edited');
  assert.strictEqual(edited.status, 'published');
  assert.strictEqual(edited.created, 2000, 'editing published doc must preserve original created timestamp');
  assert.ok(edited.updatedAt, 'editing published doc should set updatedAt');

  await page.click('.main-insight button[data-action="edit"]');
  await page.waitForSelector('#insightModal[style*="block"]');
  await page.click('#saveDraftBtn');
  await page.waitForTimeout(150);
  const moved = await page.evaluate(() => ({
    insight: window.__store.insights['ot-main'],
    search: window.__store.insightSearch && window.__store.insightSearch['insights_ot-main']
  }));
  assert.strictEqual(moved.insight.status, 'draft');
  assert.ok(moved.search, 'Move to Draft should keep a search doc');
  assert.strictEqual(moved.search.status, 'draft');
  assert.strictEqual(moved.insight.created, 2000, 'moving published doc to draft must preserve created timestamp');
  noErrors(page);
});

test('Listing hides draft main, draft sub, and draft-parent child from regular users (strict rules)', async (h) => {
  const page = await openPage(h, '/old-testament.html', makeDraftSeed(), 'user');
  await page.waitForSelector('.main-insight');
  await page.waitForTimeout(150);
  const text = await page.innerText('#insights-list');
  assert.match(text, /Malachi Overview/);
  assert.match(text, /Windows of Heaven/);
  assert.doesNotMatch(text, /Future Week Draft/);
  assert.doesNotMatch(text, /Upcoming Sub Draft/);
  assert.doesNotMatch(text, /Child Of Draft Parent/);
  assert.strictEqual(await page.locator('.draft-badge').count(), 0);
  noErrors(page);
});

test('Detail page blocks draft & child-of-draft for users; lets admin publish and save draft related', async (h) => {
  const userDraft = await openPage(h, '/insight-scripture.html?id=ot-draft&collection=insights', makeDraftSeed(), 'user');
  await userDraft.waitForFunction(() => /not found/i.test(document.body.innerText));
  assert.doesNotMatch(await userDraft.innerText('body'), /Secret draft/);
  noErrors(userDraft);

  const userChild = await openPage(h, '/insight-scripture.html?id=ot-draft-child-pub&collection=insights', makeDraftSeed(), 'user');
  await userChild.waitForFunction(() => /not found/i.test(document.body.innerText));
  assert.doesNotMatch(await userChild.innerText('body'), /Attached to a draft parent/);
  noErrors(userChild);

  const adminDraft = await openPage(h, '/insight-scripture.html?id=ot-draft&collection=insights', makeDraftSeed(), 'admin');
  await adminDraft.waitForSelector('#insightDraftBanner');
  assert.match(await adminDraft.innerText('#insightTitle'), /Future Week Draft/);
  // Viewing a draft as admin must not increment viewCount
  const viewsBefore = await adminDraft.evaluate(() => window.__store.insights['ot-draft'].viewCount);
  assert.strictEqual(viewsBefore, 99);
  await adminDraft.click('#detailPublishBtn');
  await adminDraft.waitForFunction(() => !document.getElementById('insightDraftBanner'));
  const statusAfter = await adminDraft.evaluate(() => window.__store.insights['ot-draft'].status);
  assert.strictEqual(statusAfter, 'published');

  // Create related as draft from detail page
  await adminDraft.click('#createRelatedBtn');
  await adminDraft.waitForTimeout(50);
  await adminDraft.fill('#relatedTitle', 'Draft Side Note');
  await adminDraft.evaluate(() => window.tinymce.get('relatedQuillEditor').setContent('<p>Side</p>'));
  await adminDraft.click('#saveRelatedDraftBtn');
  await adminDraft.waitForTimeout(150);
  const rel = await adminDraft.evaluate(() =>
    Object.values(window.__store.insights).find((d) => d.title === 'Draft Side Note')
  );
  assert.strictEqual(rel.status, 'draft');
  assert.strictEqual(rel.relatedTo, 'ot-draft');
  noErrors(adminDraft);
});

test('search.html hides drafts and child-of-draft from users, shows them with badge to admins', async (h) => {
  const userPage = await openPage(h, '/search.html', withSearchIndex(makeDraftSeed()), 'user');
  await waitForSearchReady(userPage);
  await userPage.fill('#searchInput', 'Draft');
  await userPage.click('#searchBtn');
  await userPage.waitForFunction(() => !/Preparing search/.test(document.getElementById('searchResults').innerText), null, { timeout: 5000 });
  const userText = await userPage.innerText('#searchResults');
  assert.doesNotMatch(userText, /Future Week Draft/);
  assert.doesNotMatch(userText, /Upcoming Sub Draft/);
  assert.doesNotMatch(userText, /Child Of Draft Parent/);
  noErrors(userPage);

  const adminPage = await openPage(h, '/search.html', withSearchIndex(makeDraftSeed()), 'admin');
  await waitForSearchReady(adminPage);
  await adminPage.fill('#searchInput', 'Draft');
  await adminPage.click('#searchBtn');
  await adminPage.waitForFunction(() => /Future Week Draft/.test(document.getElementById('searchResults').innerText), null, { timeout: 5000 });
  const adminText = await adminPage.innerText('#searchResults');
  assert.match(adminText, /Future Week Draft/);
  assert.ok((await adminPage.locator('#searchResults .draft-badge').count()) >= 1);
  noErrors(adminPage);
});

test('related search results show a link to the parent insight', async (h) => {
  const page = await openPage(h, '/search.html', withSearchIndex(SAMPLE_SEED), 'user');
  await waitForSearchReady(page);
  await page.fill('#searchInput', 'Windows of Heaven');
  await page.waitForFunction(() => /Windows of Heaven/.test(document.getElementById('searchResults').innerText), null, { timeout: 5000 });
  const relatedCard = page.locator('.search-result', { hasText: 'Windows of Heaven' });
  assert.match(await relatedCard.innerText(), /Related to:\s*Malachi Overview/);
  const parentHref = await relatedCard.locator('.result-meta a').getAttribute('href');
  assert.strictEqual(parentHref, 'insight-scripture.html?id=ot-main&collection=insights');
  const mainPage = await openPage(h, '/search.html', withSearchIndex(SAMPLE_SEED), 'user');
  await waitForSearchReady(mainPage);
  await mainPage.fill('#searchInput', 'Malachi Overview');
  await mainPage.waitForFunction(() => /Malachi Overview/.test(document.getElementById('searchResults').innerText), null, { timeout: 5000 });
  const mainCard = mainPage.locator('.search-result', { hasText: 'Malachi Overview' }).first();
  assert.doesNotMatch(await mainCard.innerText(), /Related to:/);
  noErrors(page);
  noErrors(mainPage);
});

test('ranked search requires all terms, boosts titles, and shows snippets', async (h) => {
  const seed = withSearchIndex({
    insights: {
      'title-hit': {
        title: 'Windows of Heaven',
        content: '<p>The windows of heaven opened in Malachi.</p>',
        tags: ['malachi'],
        category: 'Old Testament',
        status: 'published',
        created: 3000,
        relatedTo: null,
      },
      'body-hit': {
        title: 'Covenant Notes',
        content: '<p>The windows of heaven opened after the people brought tithes.</p>',
        tags: ['study'],
        category: 'Old Testament',
        status: 'published',
        created: 2000,
        relatedTo: null,
      },
      'partial': {
        title: 'Heaven Only',
        content: '<p>A chapter about heaven with no other keyword.</p>',
        tags: [],
        category: 'Old Testament',
        status: 'published',
        created: 1000,
        relatedTo: null,
      },
    },
    gospelInsights: {},
    otherInsights: {},
  });
  const page = await openPage(h, '/search.html', seed, 'user');
  await waitForSearchReady(page);
  await page.fill('#searchInput', 'windows of heaven');
  await page.waitForFunction(() => /Found \d+ insight/.test(document.getElementById('searchResults').innerText), null, { timeout: 5000 });
  const text = await page.innerText('#searchResults');
  assert.match(text, /Windows of Heaven/);
  assert.match(text, /Covenant Notes/);
  assert.doesNotMatch(text, /Heaven Only/);
  const titles = await page.$$eval('.result-title', (els) => els.map((el) => el.textContent));
  assert.ok(titles[0].includes('Windows of Heaven'), 'title match should rank above body-only match');
  assert.match(await page.innerText('.result-snippet'), /windows|heaven/i);
  noErrors(page);
});

test('search category filter includes Pearl of Great Price and hides Gospel Topics from non-admin', async (h) => {
  const seed = withSearchIndex({
    insights: {
      pgp: {
        title: 'Pearl Essay',
        content: '<p>Abraham covenant notes</p>',
        tags: ['abraham'],
        category: 'Pearl of Great Price',
        status: 'published',
        created: 1000,
        relatedTo: null,
      },
    },
    gospelInsights: {
      g1: {
        title: 'Grace Topic',
        content: '<p>Abraham and grace</p>',
        tags: ['grace'],
        category: 'Gospel Topics',
        status: 'published',
        created: 1000,
        relatedTo: null,
      },
    },
    otherInsights: {},
  });
  const userPage = await openPage(h, '/search.html', seed, 'user');
  await waitForSearchReady(userPage);
  const userOptions = await userPage.$$eval('#categoryFilter option', (els) => els.map((el) => el.value));
  assert.ok(userOptions.includes('Pearl of Great Price'));
  assert.ok(!userOptions.includes('Gospel Topics'));
  await userPage.selectOption('#categoryFilter', 'Pearl of Great Price');
  await userPage.fill('#searchInput', 'Abraham');
  await userPage.waitForFunction(() => /Pearl Essay/.test(document.getElementById('searchResults').innerText), null, { timeout: 5000 });
  noErrors(userPage);

  const adminPage = await openPage(h, '/search.html', seed, 'admin');
  await waitForSearchReady(adminPage);
  const adminOptions = await adminPage.$$eval('#categoryFilter option', (els) => els.map((el) => el.value));
  assert.ok(adminOptions.includes('Gospel Topics'));
  noErrors(adminPage);
});

test('search falls back to collection scan when insightSearch is empty', async (h) => {
  const page = await openPage(h, '/search.html', SAMPLE_SEED, 'user');
  await waitForSearchReady(page);
  await page.fill('#searchInput', 'Malachi');
  await page.click('#searchBtn');
  await page.waitForFunction(() => /Malachi Overview/.test(document.getElementById('searchResults').innerText), null, { timeout: 5000 });
  noErrors(page);
});

test('index.html Recently Added skips drafts and child-of-draft for all users', async (h) => {
  for (const role of ['user', 'admin']) {
    const page = await openPage(h, '/index.html', makeDraftSeed(), role);
    await page.waitForSelector('#recentlyAddedList', { timeout: 5000 }).catch((e) => {
      throw new Error(role + ': ' + e.message + ' | consoleErrors=' + JSON.stringify(page.consoleErrors));
    });
    await page.waitForFunction(() => /Malachi Overview|Grace/.test(document.getElementById('recentlyAddedList').innerText), null, { timeout: 5000 });
    const text = await page.innerText('#recentlyAddedList');
    assert.doesNotMatch(text, /Future Week Draft/, role + ': draft leaked to Recently Added');
    assert.doesNotMatch(text, /Upcoming Sub Draft/, role + ': sub draft leaked to Recently Added');
    assert.doesNotMatch(text, /Child Of Draft Parent/, role + ': child of draft leaked to Recently Added');
    noErrors(page);
  }
});

test('admin.html lists Draft Insights and excludes them from view stats', async (h) => {
  const page = await openPage(h, '/admin.html', makeDraftSeed(), 'admin');
  await page.waitForSelector('#draftInsightsTable tbody tr', { timeout: 5000 }).catch((e) => {
    throw new Error(e.message + ' | consoleErrors=' + JSON.stringify(page.consoleErrors));
  });
  await page.waitForFunction(() => /Future Week Draft/.test(document.getElementById('draftInsightsTable').innerText), null, { timeout: 5000 });
  const draftsText = await page.innerText('#draftInsightsTable');
  assert.match(draftsText, /Future Week Draft/);
  assert.match(draftsText, /Upcoming Sub Draft/);
  assert.doesNotMatch(draftsText, /Malachi Overview/);

  const topViewedText = await page.innerText('#topInsightsTable');
  assert.doesNotMatch(topViewedText, /Future Week Draft/, 'draft must not appear in Most Viewed');
  assert.match(topViewedText, /Malachi Overview/);
  noErrors(page);
});

(async () => {
  const h = await launch();
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn(h);
      console.log('  PASS  ' + t.name);
    } catch (err) {
      failed++;
      console.log('  FAIL  ' + t.name + '\n        ' + String(err.message).split('\n').join('\n        '));
    }
  }
  await h.close();
  console.log('\n' + (failed ? failed + ' failed' : 'All passed') + ' (' + tests.length + ' tests)');
  process.exit(failed ? 1 : 0);
})();
