/**
 * Shared Playwright harness for CFM e2e tests.
 *
 * - Serves the CFM folder from a throwaway local static server (no Netlify needed).
 * - Replaces firebase-config.js and the Firebase CDN scripts with an in-memory stub,
 *   so pages that call requireAuth() think a user is signed in. No network, no real data.
 * - Blocks every other external request so tests are hermetic and fast.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..', '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const FIREBASE_CONFIG_STUB = `
(function () {
  var user = { uid: 'e2e-user', email: 'e2e@example.com', displayName: 'E2E' };
  var doc = {
    exists: true, empty: true, docs: [], id: 'stub',
    data: function () { return { role: 'editor', name: 'E2E' }; },
    forEach: function () {}
  };
  var chain;
  chain = new Proxy(function () {}, {
    get: function (t, k) {
      if (k === 'then') return undefined;
      if (k === 'get') return function () { return Promise.resolve(doc); };
      if (k === 'onSnapshot') return function () { return function () {}; };
      return chain;
    },
    apply: function () { return chain; }
  });
  window.firebase = { apps: [], firestore: { FieldValue: { serverTimestamp: function () {}, increment: function () {} } } };
  window.db = chain;
  window.storage = chain;
  window.auth = {
    currentUser: user,
    onAuthStateChanged: function (cb) { setTimeout(function () { cb(user); }, 0); return function () {}; },
    signOut: function () { return Promise.resolve(); }
  };
})();
`;

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let urlPath = decodeURIComponent(req.url.split('?')[0]);
      if (urlPath === '/') urlPath = '/index.html';
      const file = path.join(ROOT, urlPath);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: 'http://127.0.0.1:' + server.address().port });
    });
  });
}

async function newPage(browser, baseUrl, options) {
  const opts = options || {};
  const context = await browser.newContext({
    viewport: opts.viewport || { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  page.consoleErrors = [];
  page.on('pageerror', (err) => page.consoleErrors.push(String(err)));
  page.badResponses = [];
  page.on('response', (res) => {
    if (res.url().startsWith(baseUrl) && res.status() >= 400) {
      page.badResponses.push(res.status() + ' ' + res.url().replace(baseUrl, ''));
    }
  });

  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (opts.onRoute && opts.onRoute(route, url) === true) return;
    if (url.startsWith(baseUrl)) {
      const clean = url.split('?')[0];
      if (clean.endsWith('/firebase-config.js')) {
        return route.fulfill({
          contentType: 'application/javascript',
          body: opts.firebaseStub || FIREBASE_CONFIG_STUB,
        });
      }
      return route.continue();
    }
    if (/gstatic\.com\/firebasejs\//.test(url)) {
      return route.fulfill({ contentType: 'application/javascript', body: '/* firebase stub */' });
    }
    return route.abort();
  });
  return page;
}

async function launch() {
  const { server, baseUrl } = await startServer();
  const browser = await chromium.launch();
  return {
    baseUrl,
    browser,
    newPage: (options) => newPage(browser, baseUrl, options),
    close: async () => {
      await browser.close();
      server.close();
    },
  };
}

module.exports = { launch, ROOT };
