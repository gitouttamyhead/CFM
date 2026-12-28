#!/usr/bin/env node
/**
 * Basic smoke tests: fetch key HTML pages and check for 200.
 * Run against a running server (local or deployed).
 *
 * Usage:
 *   BASE_URL=http://localhost:8888 node scripts/smoke-test.js
 *   BASE_URL=https://yoursite.netlify.app node scripts/smoke-test.js
 *
 * For local: from CFM directory run `npx serve -p 8888` then run the script.
 * Requires Node 18+ (fetch).
 */

const BASE_URL = process.env.BASE_URL || 'http://localhost:8888';

const PAGES = [
  '/',
  '/index.html',
  '/scripture.html',
  '/search.html',
  '/gospel.html',
  '/other.html',
  '/general-conference.html',
  '/general-conference-conference.html',
  '/general-conference-talk.html',
  '/context.html',
  '/old-testament.html',
  '/new-testament.html',
  '/data/bible-context-meta.json',
  '/data/bible-context-ot.json',
  '/data/bible-context-nt.json',
  '/data/bible-context-nt-apocrypha.json',
  '/bom-timeline.html',
  '/book-of-mormon.html',
  '/data/bom-timeline.json',
];

// Repo files that the deployed site must not serve.
const PRIVATE_FILES = [
  '/package.json',
  '/firestore.rules',
  '/config/rs-personas-lehi.json',
  '/scripts/build-site.js',
  '/serve.js',
];

async function run() {
  let failed = 0;
  for (const path of PAGES) {
    const url = BASE_URL.replace(/\/$/, '') + (path.startsWith('/') ? path : '/' + path);
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (res.ok) {
        console.log(`OK ${res.status} ${url}`);
      } else {
        console.error(`FAIL ${res.status} ${url}`);
        failed++;
      }
    } catch (err) {
      console.error(`ERROR ${url}`, err.message);
      failed++;
    }
  }
  if (!/localhost|127\.0\.0\.1/.test(BASE_URL)) {
    for (const path of PRIVATE_FILES) {
      const url = BASE_URL.replace(/\/$/, '') + path;
      const res = await fetch(url);
      if (res.ok) {
        console.error(`FAIL exposed ${url}`);
        failed++;
      } else {
        console.log(`OK hidden ${url}`);
      }
    }
  }
  process.exitCode = failed > 0 ? 1 : 0;
}

run();
