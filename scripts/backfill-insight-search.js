/**
 * Backfill insightSearch from insights / gospelInsights / otherInsights.
 *
 * Defaults to DRY RUN (no writes). Pass --apply to write.
 * Never modifies insight documents.
 *
 * Usage (from CFM/):
 *   node scripts/backfill-insight-search.js
 *   node scripts/backfill-insight-search.js --apply
 *   node scripts/backfill-insight-search.js --verify
 */
const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');
const { loadEnvFiles } = require('./load-env');
const {
  SEARCH_COLLECTION,
  searchDocId,
  stripHtml,
  buildSearchDoc,
} = require('../search-index');

loadEnvFiles();

const COLLECTIONS = ['insights', 'gospelInsights', 'otherInsights'];
const PROJECT_ID = 'comefollowme-d097a';
const BATCH_LIMIT = 40;
const JOSHUA_ID = 'kHIcDJ0ZzVo2OUWyAsMy';

function resolveKeyPath() {
  const raw = process.env.CFM_SERVICE_ACCOUNT_PATH || process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!raw) return null;
  const candidates = [
    raw,
    path.resolve(raw),
    path.resolve(__dirname, '..', raw),
    path.resolve(__dirname, '..', '..', raw),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function initDb() {
  const keyPath = resolveKeyPath();
  if (!keyPath) {
    console.error('Missing service account key. Set CFM_SERVICE_ACCOUNT_PATH or GOOGLE_APPLICATION_CREDENTIALS.');
    process.exit(1);
  }
  if (!admin.apps.length) {
    const key = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
    admin.initializeApp({ credential: admin.credential.cert(key), projectId: PROJECT_ID });
  }
  return admin.firestore();
}

function insightDocBytes(data) {
  return Buffer.byteLength(JSON.stringify(data, (_k, v) => {
    if (v && typeof v.toDate === 'function') return v.toDate().toISOString();
    return v;
  }), 'utf8');
}

async function loadInsightRows(db) {
  const rows = [];
  for (const collName of COLLECTIONS) {
    const snap = await db.collection(collName).get();
    snap.forEach((doc) => {
      rows.push({ collName, id: doc.id, data: doc.data() || {} });
    });
  }
  return rows;
}

async function backfill(db, apply) {
  console.log(apply ? 'MODE: APPLY (writing insightSearch only)' : 'MODE: DRY RUN (no writes)');
  const rows = await loadInsightRows(db);
  const existing = await db.collection(SEARCH_COLLECTION).get();
  const existingIds = new Set(existing.docs.map((d) => d.id));

  let wouldWrite = 0;
  let emptyText = 0;
  let unexpectedEmpty = 0;
  let htmlLeft = 0;
  let drafts = 0;
  let maxSearchBytes = 0;
  let maxSearchId = '';
  const pending = [];
  const emptyRows = [];

  for (const row of rows) {
    const searchDoc = buildSearchDoc({
      sourceCollection: row.collName,
      sourceId: row.id,
      data: row.data,
    });
    const id = searchDocId(row.collName, row.id);
    wouldWrite++;
    if (!searchDoc.searchText) {
      emptyText++;
      emptyRows.push({ id, title: searchDoc.title, contentLen: String(row.data.content || '').length });
      if (!searchDoc.title) unexpectedEmpty++;
    }
    if (/<[a-z][\s\S]*>/i.test(searchDoc.searchText)) htmlLeft++;
    if (searchDoc.status === 'draft') drafts++;
    const bytes = Buffer.byteLength(JSON.stringify(searchDoc), 'utf8');
    if (bytes > maxSearchBytes) {
      maxSearchBytes = bytes;
      maxSearchId = id;
    }
    pending.push({ id, searchDoc, exists: existingIds.has(id) });
  }

  const orphanIds = [...existingIds].filter((id) => !pending.some((p) => p.id === id));

  console.log(`  insights source docs: ${rows.length}`);
  console.log(`  existing ${SEARCH_COLLECTION} docs: ${existing.size}`);
  console.log(`  ${apply ? 'write' : 'wouldWrite'}: ${wouldWrite} (${pending.filter((p) => p.exists).length} overwrite, ${pending.filter((p) => !p.exists).length} create)`);
  console.log(`  drafts: ${drafts}`);
  console.log(`  empty searchText: ${emptyText} (image-only or blank body; title/tags still indexed)`);
  emptyRows.forEach((row) => console.log(`    empty: ${row.id} "${row.title}" contentLen=${row.contentLen}`));
  console.log(`  empty searchText and empty title: ${unexpectedEmpty}`);
  console.log(`  searchText still looks like HTML: ${htmlLeft}`);
  console.log(`  max search doc: ${maxSearchId} (${maxSearchBytes} bytes)`);
  console.log(`  orphan search docs (no matching insight): ${orphanIds.length}`);

  const joshua = rows.find((r) => r.collName === 'insights' && r.id === JOSHUA_ID);
  if (joshua) {
    console.log(`  Joshua in Art insight bytes (approx JSON): ${insightDocBytes(joshua.data)}`);
    console.log(`  Joshua searchText chars: ${stripHtml(joshua.data.content || '').length}`);
  } else {
    console.log('  Joshua in Art insight not found');
  }

  if (!apply) return { rows: rows.length, wouldWrite, emptyText, htmlLeft, unexpectedEmpty };

  for (let i = 0; i < pending.length; i += BATCH_LIMIT) {
    const chunk = pending.slice(i, i + BATCH_LIMIT);
    const batch = db.batch();
    chunk.forEach((item) => {
      batch.set(db.collection(SEARCH_COLLECTION).doc(item.id), item.searchDoc);
    });
    await batch.commit();
    console.log(`    committed batch ${Math.floor(i / BATCH_LIMIT) + 1} (${chunk.length} docs)`);
  }

  if (orphanIds.length) {
    for (let i = 0; i < orphanIds.length; i += BATCH_LIMIT) {
      const chunk = orphanIds.slice(i, i + BATCH_LIMIT);
      const batch = db.batch();
      chunk.forEach((id) => batch.delete(db.collection(SEARCH_COLLECTION).doc(id)));
      await batch.commit();
    }
    console.log(`    deleted ${orphanIds.length} orphan search docs`);
  }

  return { rows: rows.length, wouldWrite, emptyText, htmlLeft };
}

async function verify(db) {
  const rows = await loadInsightRows(db);
  const searchSnap = await db.collection(SEARCH_COLLECTION).get();
  const searchById = new Map(searchSnap.docs.map((d) => [d.id, d.data() || {}]));

  let missing = 0;
  let emptyText = 0;
  let htmlLeft = 0;
  let published = 0;
  let drafts = 0;
  const samples = [];

  for (const row of rows) {
    const id = searchDocId(row.collName, row.id);
    const s = searchById.get(id);
    if (!s) {
      missing++;
      continue;
    }
    if ((row.data.status || 'published') === 'draft') drafts++;
    else published++;
    if (!s.searchText) {
      emptyText++;
      if (!s.title) missing++;
    }
    if (/<[a-z][\s\S]*>/i.test(s.searchText || '')) htmlLeft++;
    if (samples.length < 3) {
      samples.push({
        id,
        title: s.title,
        status: s.status,
        searchChars: (s.searchText || '').length,
        hasHtml: /<[a-z][\s\S]*>/i.test(s.searchText || ''),
      });
    }
  }

  const joshuaInsight = await db.collection('insights').doc(JOSHUA_ID).get();
  const joshuaSearch = await db.collection(SEARCH_COLLECTION).doc(searchDocId('insights', JOSHUA_ID)).get();
  const joshuaBytes = joshuaInsight.exists ? insightDocBytes(joshuaInsight.data() || {}) : null;

  console.log('VERIFY');
  console.log(`  source insights: ${rows.length}`);
  console.log(`  insightSearch docs: ${searchSnap.size}`);
  console.log(`  missing search docs: ${missing}`);
  console.log(`  published indexed: ${published}`);
  console.log(`  drafts indexed: ${drafts}`);
  console.log(`  empty searchText: ${emptyText} (allowed when the insight body has no plaintext)`);
  console.log(`  searchText still looks like HTML: ${htmlLeft}`);
  console.log(`  Joshua insight exists: ${joshuaInsight.exists}, approx bytes: ${joshuaBytes}`);
  console.log(`  Joshua insight has searchText field: ${joshuaInsight.exists ? Object.prototype.hasOwnProperty.call(joshuaInsight.data() || {}, 'searchText') : 'n/a'}`);
  console.log(`  Joshua search doc exists: ${joshuaSearch.exists}, searchText chars: ${joshuaSearch.exists ? (joshuaSearch.data().searchText || '').length : 0}`);
  console.log('  samples:', JSON.stringify(samples, null, 2));

  const ok = missing === 0 && htmlLeft === 0 && searchSnap.size === rows.length && joshuaInsight.exists && !Object.prototype.hasOwnProperty.call(joshuaInsight.data() || {}, 'searchText');
  console.log(ok ? 'VERIFY OK' : 'VERIFY FAILED');
  return ok;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const db = initDb();
  if (args.has('--verify')) {
    const ok = await verify(db);
    process.exit(ok ? 0 : 1);
  }
  await backfill(db, args.has('--apply'));
  if (args.has('--apply')) {
    const ok = await verify(db);
    process.exit(ok ? 0 : 1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
