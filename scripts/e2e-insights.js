/**
 * Click-through tests for the shared insight listing (insights-list.js) and
 * detail (insight-detail.js) pages across all 10 HTML entry points.
 *
 * Uses an in-memory Firestore + TinyMCE stub — no network, no real data.
 * Run: npm run test:e2e:insights
 */
const assert = require('assert');
const { launch } = require('./e2e/harness');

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
            return Promise.resolve(makeDocSnap(id, store[name][id]));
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

const SAMPLE_SEED = {
  insights: {
    'ot-main': {
      title: 'Malachi Overview',
      content: '<p>Main body</p>',
      summary: 'Short summary',
      tags: ['malachi', 'tithing'],
      category: 'Old Testament',
      created: 2000,
      relatedTo: null,
      relatedInsights: ['ot-sub'],
    },
    'ot-sub': {
      title: 'Windows of Heaven',
      content: '<p>Sub body</p>',
      tags: ['tithing'],
      category: 'Scripture', // matches real detail-page behavior: fetched by ID chunk
      created: 1500,
      relatedTo: 'ot-main',
    },
    'nt-main': {
      title: 'Matthew 1',
      content: '<p>NT body</p>',
      tags: ['nt'],
      category: 'New Testament',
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
      created: 2000,
      relatedTo: null,
    },
    'g-sub': {
      title: 'Grace & Works',
      content: '<p>Sub grace</p>',
      tags: ['grace'],
      category: 'Gospel Topics',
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
      created: 1000,
      relatedTo: null,
    },
  },
};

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

  await page.click('.main-insight button[data-action="add-related"][data-id="o-main"]');
  await page.waitForTimeout(50);
  await page.fill('#insightTitle', 'Child Note');
  await page.evaluate(() => window.tinymce.get('quillEditor').setContent('<p>Child</p>'));
  await page.click('#insightForm button[type="submit"]');
  await page.waitForTimeout(150);
  assert.match(await page.innerText('#insights-list'), /Child Note/);
  const parent = await page.evaluate(() => window.__store.otherInsights['o-main']);
  assert.strictEqual(parent.relatedInsights.length, 1);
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
