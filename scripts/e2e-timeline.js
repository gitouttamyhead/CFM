/**
 * Click-through usability tests for the Timeline pages (OT/NT hub + Book of Mormon).
 *
 * Run:  npm run test:e2e
 * First time on a machine:  npx playwright install chromium
 *
 * Firebase is stubbed (see scripts/e2e/harness.js): no network, no real data, no login needed.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { launch, ROOT } = require('./e2e/harness');

const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const OT = readJson('data/bible-context-ot.json');
const NT = readJson('data/bible-context-nt.json');
const NT_APOC = readJson('data/bible-context-nt-apocrypha.json');
const BOM = readJson('data/bom-timeline.json');
const list = (x) => (Array.isArray(x) ? x : x.entities || x.items || Object.values(x)[0]);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---- helpers ---------------------------------------------------------------

async function openTimeline(h, query, opts) {
  const page = await h.newPage(opts);
  await page.goto(h.baseUrl + '/context.html' + (query || ''));
  await page.waitForSelector('.timeline-node');
  return page;
}

const selectedId = (page) =>
  page.$eval('.timeline-node[aria-pressed="true"]', (el) => el.getAttribute('data-id'));
const dimmedCount = (page) => page.$$eval('.timeline-node.is-dimmed', (els) => els.length);
const nodeIds = (page) =>
  page.$$eval('.timeline-node', (els) => els.map((e) => e.getAttribute('data-id')));
const settle = (page) => page.waitForTimeout(700); // smooth scroll finishes

async function nodeFullyVisible(page, id) {
  return page.evaluate((nodeId) => {
    const n = document.querySelector('.timeline-node[data-id="' + nodeId + '"]');
    const s = document.getElementById('timelineScroller').getBoundingClientRect();
    const r = n.getBoundingClientRect();
    return r.left >= s.left - 1 && r.right <= s.right + 1;
  }, id);
}

function noErrors(page) {
  assert.deepStrictEqual(page.consoleErrors, [], 'uncaught page errors');
  assert.deepStrictEqual(page.badResponses, [], 'failed requests to local server');
}

// ---- OT / NT Timeline ------------------------------------------------------

test('Timeline loads on Old Testament with every item and no errors', async (h) => {
  const page = await openTimeline(h);
  assert.strictEqual((await nodeIds(page)).length, list(OT).length);
  assert.strictEqual(await page.getAttribute('#timelineOtBtn', 'aria-pressed'), 'true');
  noErrors(page);
});

test('Back link returns to Old Testament insights', async (h) => {
  const page = await openTimeline(h);
  const link = page.locator('#timelineBackLink');
  assert.match(await link.innerText(), /Old Testament insights/);
  assert.strictEqual(await link.getAttribute('href'), 'old-testament.html');
  await link.click();
  await page.waitForURL(/old-testament\.html/);
});

test('Back link follows the testament toggle and returns to New Testament insights', async (h) => {
  const page = await openTimeline(h);
  await page.click('#timelineNtBtn');
  const link = page.locator('#timelineBackLink');
  assert.match(await link.innerText(), /New Testament insights/);
  assert.strictEqual(await link.getAttribute('href'), 'new-testament.html');
  await link.click();
  await page.waitForURL(/new-testament\.html/);
});

test('Back link is correct on a deep link straight into the NT', async (h) => {
  const page = await openTimeline(h, '?testament=nt&id=revelation&lens=scholarly');
  assert.strictEqual(await page.getAttribute('#timelineBackLink', 'href'), 'new-testament.html');
});

test('OT era chips jump to the first item that belongs to that era (prophet first)', async (h) => {
  const expected = { assyrian: 'jonah', babylonian: 'jeremiah', persian: 'haggai', hellenistic: 'tobit' };
  const page = await openTimeline(h);
  for (const [era, id] of Object.entries(expected)) {
    await page.click('#timelineEraBand [data-era="' + era + '"]');
    await settle(page);
    assert.strictEqual(await selectedId(page), id, era + ' chip landed on the wrong item');
    assert.ok(await nodeFullyVisible(page, id), era + ': target is scrolled out of view');
    assert.strictEqual(await page.evaluate(() => window.scrollY), 0, era + ': whole page jumped');
  }
  noErrors(page);
});

test('Persian chip no longer lands on Daniel (the original bug)', async (h) => {
  const page = await openTimeline(h);
  await page.click('#timelineEraBand [data-era="persian"]');
  assert.notStrictEqual(await selectedId(page), 'daniel');
});

test('Era focus stays put (no timer) until you dismiss it', async (h) => {
  const page = await openTimeline(h);
  await page.click('#timelineEraBand [data-era="persian"]');
  const dimmed = await dimmedCount(page);
  assert.ok(dimmed > 0, 'expected non-Persian items to be dimmed');
  assert.ok(await page.isVisible('#timelineEraHint'), 'hint row should be visible');
  await page.waitForTimeout(4500); // old behavior reset at 3.5s
  assert.strictEqual(await dimmedCount(page), dimmed, 'dimming should not time out');
  await page.click('#timelineEraHint [data-clear-era]');
  assert.strictEqual(await dimmedCount(page), 0);
  assert.ok(!(await page.isVisible('#timelineEraHint')));
});

test('Picking an item or switching testament clears era focus', async (h) => {
  const page = await openTimeline(h);
  await page.click('#timelineEraBand [data-era="babylonian"]');
  assert.ok((await dimmedCount(page)) > 0);
  await page.click('.timeline-node[data-id="isaiah"]');
  assert.strictEqual(await dimmedCount(page), 0);
  assert.strictEqual(await selectedId(page), 'isaiah');

  await page.click('#timelineEraBand [data-era="babylonian"]');
  await page.click('#timelineNtBtn');
  assert.strictEqual(await dimmedCount(page), 0);
  assert.ok(!(await page.isVisible('#timelineEraHint')));
});

test('Clicking a node shows its details and syncs the URL', async (h) => {
  const page = await openTimeline(h);
  await page.click('.timeline-node[data-id="amos"]');
  assert.strictEqual(await selectedId(page), 'amos');
  assert.match(await page.innerText('#timelinePanel'), /Amos/);
  assert.match(page.url(), /id=amos/);
});

test('Clicking a node does not reset the strip scroll position', async (h) => {
  const page = await openTimeline(h);
  await page.evaluate(() => (document.getElementById('timelineScroller').scrollLeft = 900));
  const before = await page.evaluate(() => document.getElementById('timelineScroller').scrollLeft);
  assert.ok(before > 0);
  const visible = await page.evaluate(() => {
    const s = document.getElementById('timelineScroller').getBoundingClientRect();
    const n = [...document.querySelectorAll('.timeline-node')].find((el) => {
      const r = el.getBoundingClientRect();
      return r.left > s.left + 20 && r.right < s.right - 20;
    });
    return n.getAttribute('data-id');
  });
  await page.click('.timeline-node[data-id="' + visible + '"]');
  const after = await page.evaluate(() => document.getElementById('timelineScroller').scrollLeft);
  assert.ok(Math.abs(after - before) < 5, 'scroll jumped from ' + before + ' to ' + after);
});

test('NT era chips (scholarly lens) jump to the first item in each era', async (h) => {
  const page = await openTimeline(h, '?testament=nt&lens=scholarly&id=jesus-ministry');
  const expected = {
    'early-roman': 'jesus-ministry',
    ministry: 'jesus-ministry',
    apostolic: 'galatians',
    'later-letters': 'temple-destruction-70',
  };
  for (const [era, id] of Object.entries(expected)) {
    await page.click('#timelineEraBand [data-era="' + era + '"]');
    await settle(page);
    assert.strictEqual(await selectedId(page), id, era + ' chip landed on the wrong item');
    assert.ok(await nodeFullyVisible(page, id), era + ': target is scrolled out of view');
  }
});

test('Every era chip, in every testament and lens, lands on an item of that era', async (h) => {
  const metaEras = readJson('data/bible-context-meta.json').eras;
  const byId = {};
  [...list(OT), ...list(NT)].forEach((e) => (byId[e.id] = e));
  const page = await openTimeline(h);
  for (const testament of ['ot', 'nt']) {
    for (const lens of ['traditional', 'scholarly']) {
      await page.click(testament === 'ot' ? '#timelineOtBtn' : '#timelineNtBtn');
      await page.check('input[name="timelineLens"][value="' + lens + '"]');
      for (const era of metaEras.filter((e) => e.testament === testament)) {
        await page.click('#timelineEraBand [data-era="' + era.id + '"]');
        const id = await selectedId(page);
        assert.ok(
          byId[id].eras.includes(era.id),
          testament + '/' + lens + ': ' + era.id + ' chip landed on ' + id
        );
      }
    }
  }
  noErrors(page);
});

test('Lens toggle reorders the NT and keeps the selection', async (h) => {
  const page = await openTimeline(h, '?testament=nt&id=matthew');
  const trad = await nodeIds(page);
  await page.check('input[name="timelineLens"][value="scholarly"]');
  const schol = await nodeIds(page);
  assert.notDeepStrictEqual(trad, schol, 'order should differ between lenses');
  assert.strictEqual(await selectedId(page), 'matthew');
  assert.match(page.url(), /lens=scholarly/);
});

test('NT apocrypha toggle adds and removes the extra items', async (h) => {
  const page = await openTimeline(h, '?testament=nt');
  assert.strictEqual((await nodeIds(page)).length, list(NT).length);
  await page.check('#timelineApocryphaToggle');
  assert.strictEqual((await nodeIds(page)).length, list(NT).length + list(NT_APOC).length);
  assert.ok((await page.locator('.timeline-node-tag', { hasText: 'NT Apocrypha' }).count()) > 0);
  await page.uncheck('#timelineApocryphaToggle');
  assert.strictEqual((await nodeIds(page)).length, list(NT).length);
});

test('Apocrypha toggle only shows on the NT side', async (h) => {
  const page = await openTimeline(h);
  assert.ok(!(await page.isVisible('#timelineApocryphaWrap')));
  await page.click('#timelineNtBtn');
  assert.ok(await page.isVisible('#timelineApocryphaWrap'));
  await page.click('#timelineOtBtn');
  assert.ok(!(await page.isVisible('#timelineApocryphaWrap')));
});

test('Deep link restores testament, lens, and selection', async (h) => {
  const page = await openTimeline(h, '?testament=nt&id=revelation&lens=scholarly');
  assert.strictEqual(await page.getAttribute('#timelineNtBtn', 'aria-pressed'), 'true');
  assert.strictEqual(await page.isChecked('input[name="timelineLens"][value="scholarly"]'), true);
  assert.strictEqual(await selectedId(page), 'revelation');
});

test('Mobile: no page-level horizontal overflow and era chips work', async (h) => {
  const page = await openTimeline(h, '', { viewport: { width: 390, height: 844 } });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, 'page overflows horizontally by ' + overflow + 'px');
  await page.click('#timelineEraBand [data-era="persian"]');
  await settle(page);
  assert.strictEqual(await selectedId(page), 'haggai');
  assert.ok(await nodeFullyVisible(page, 'haggai'));
});

test('Keyboard: era chips and nodes are reachable and activate with Enter', async (h) => {
  const page = await openTimeline(h);
  await page.focus('#timelineEraBand [data-era="persian"]');
  await page.keyboard.press('Enter');
  assert.strictEqual(await selectedId(page), 'haggai');
  await page.focus('.timeline-node[data-id="malachi"]');
  await page.keyboard.press('Enter');
  assert.strictEqual(await selectedId(page), 'malachi');
});

// ---- Entry points ----------------------------------------------------------

test('OT and NT insight pages link into the Timeline on the right testament', async (h) => {
  for (const [file, testament, id] of [
    ['old-testament.html', 'ot', 'hosea'],
    ['new-testament.html', 'nt', 'jesus-ministry'],
  ]) {
    const page = await h.newPage();
    await page.goto(h.baseUrl + '/' + file);
    await page.click('.timeline-entry-card');
    await page.waitForURL(/context\.html/);
    await page.waitForSelector('.timeline-node');
    assert.strictEqual(
      await page.getAttribute('#timeline' + (testament === 'ot' ? 'Ot' : 'Nt') + 'Btn', 'aria-pressed'),
      'true'
    );
    assert.strictEqual(await selectedId(page), id);
    // and the round trip: Back returns to the page we came from
    await page.click('#timelineBackLink');
    await page.waitForURL(new RegExp(file.replace('.', '\\.')));
  }
});

test('Book of Mormon insights page links to the BoM Timeline, and back', async (h) => {
  const page = await h.newPage();
  await page.goto(h.baseUrl + '/book-of-mormon.html');
  const link = page.locator('a[href*="bom-timeline.html"]').first();
  await link.waitFor({ state: 'attached' });
  await link.click();
  await page.waitForURL(/bom-timeline\.html/);
  await page.waitForSelector('.bom-card');
  await page.click('#bomBackLink');
  await page.waitForURL(/book-of-mormon\.html/);
});

// ---- Book of Mormon Timeline -----------------------------------------------

async function openBom(h, query) {
  const page = await h.newPage();
  await page.goto(h.baseUrl + '/bom-timeline.html' + (query || ''));
  await page.waitForSelector('.bom-card');
  return page;
}

test('BoM Timeline loads with every card and no errors', async (h) => {
  const page = await openBom(h);
  assert.strictEqual(await page.locator('.bom-card').count(), BOM.entities.length);
  assert.strictEqual(await page.getAttribute('#bomBackLink', 'href'), 'book-of-mormon.html');
  noErrors(page);
});

test('BoM lane filters dim other lanes and All restores them', async (h) => {
  const page = await openBom(h);
  const lane = BOM.lanes[1].id;
  await page.click('#bomLaneFilters [data-lane="' + lane + '"]');
  const dimmed = await page.locator('.bom-card.is-dimmed').count();
  const inLane = BOM.entities.filter((e) => e.lane === lane).length;
  assert.strictEqual(dimmed, BOM.entities.length - inLane);
  await page.click('#bomLaneFilters [data-lane="all"]');
  assert.strictEqual(await page.locator('.bom-card.is-dimmed').count(), 0);
});

test('BoM sync points select their card and fill the panel', async (h) => {
  const page = await openBom(h);
  const sync = await page.$eval('#bomSyncBand [data-entity]', (el) => el.getAttribute('data-entity'));
  await page.click('#bomSyncBand [data-entity="' + sync + '"]');
  const ent = BOM.entities.find((e) => e.id === sync);
  assert.match(await page.innerText('#bomPanel'), new RegExp(ent.label.slice(0, 12).replace(/[()+*?.]/g, '.')));
  assert.strictEqual(
    await page.$eval('.bom-card[aria-pressed="true"]', (el) => el.getAttribute('data-id')),
    sync
  );
});

test('BoM cross-link opens the matching item in the OT Timeline', async (h) => {
  const ent = BOM.entities.find((e) => e.otParallel && e.otParallel.href);
  assert.ok(ent, 'no BoM entity has an OT cross-link');
  const page = await openBom(h);
  await page.click('.bom-card[data-id="' + ent.id + '"]');
  await page.click('#bomPanel .bom-ot-link');
  await page.waitForURL(/context\.html/);
  await page.waitForSelector('.timeline-node');
  const target = new URL(ent.otParallel.href, 'http://x/').searchParams.get('id');
  if (target) assert.strictEqual(await selectedId(page), target);
});

test('BoM deep link selects the requested card', async (h) => {
  const ent = BOM.entities[3];
  const page = await openBom(h, '?id=' + ent.id);
  assert.strictEqual(
    await page.$eval('.bom-card[aria-pressed="true"]', (el) => el.getAttribute('data-id')),
    ent.id
  );
});

// ---- runner ------------------------------------------------------------------

(async () => {
  const filter = process.argv[2];
  const h = await launch();
  let failed = 0;
  for (const t of tests) {
    if (filter && !t.name.toLowerCase().includes(filter.toLowerCase())) continue;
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
