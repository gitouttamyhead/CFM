/**
 * One-time additive backfill: sets `status: 'published'` on any document in
 * `insights`, `gospelInsights`, and `otherInsights` that does not already have
 * a `status` field. Never modifies or removes any other field.
 *
 * Defaults to DRY RUN (no writes). Pass `--apply` to execute writes.
 *
 * Usage (from CFM/):
 *   node scripts/backfill-insight-status.js          # dry run
 *   node scripts/backfill-insight-status.js --apply  # commit updates
 *   node scripts/backfill-insight-status.js --probe-indexes  # test Stage 3 queries & print any missing index URLs
 */
const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');
const { loadEnvFiles } = require('./load-env');

loadEnvFiles();

const COLLECTIONS = ['insights', 'gospelInsights', 'otherInsights'];
const PROJECT_ID = 'comefollowme-d097a';
const BATCH_LIMIT = 400;

function initDb() {
  const keyPath = process.env.CFM_SERVICE_ACCOUNT_PATH || process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!keyPath || !fs.existsSync(keyPath)) {
    console.error('Missing service account key. Set CFM_SERVICE_ACCOUNT_PATH or GOOGLE_APPLICATION_CREDENTIALS.');
    process.exit(1);
  }
  if (!admin.apps.length) {
    const key = JSON.parse(fs.readFileSync(path.resolve(keyPath), 'utf8'));
    admin.initializeApp({ credential: admin.credential.cert(key), projectId: PROJECT_ID });
  }
  return admin.firestore();
}

async function backfill(db, apply) {
  console.log(apply ? 'MODE: APPLY (writing to Firestore)' : 'MODE: DRY RUN (no writes)');
  let totalDocs = 0;
  let totalMissing = 0;
  let totalAlready = 0;

  for (const collName of COLLECTIONS) {
    const snap = await db.collection(collName).get();
    const toUpdate = [];
    const existingStatuses = {};

    snap.forEach((doc) => {
      const data = doc.data() || {};
      if (data.status === undefined || data.status === null || data.status === '') {
        toUpdate.push(doc.ref);
      } else {
        const key = String(data.status);
        existingStatuses[key] = (existingStatuses[key] || 0) + 1;
      }
    });

    totalDocs += snap.size;
    totalMissing += toUpdate.length;
    totalAlready += snap.size - toUpdate.length;

    console.log(
      `  ${collName}: total=${snap.size}, needsStatus=${toUpdate.length}, alreadySet=${snap.size - toUpdate.length}` +
        (Object.keys(existingStatuses).length ? ` (${JSON.stringify(existingStatuses)})` : '')
    );

    if (apply && toUpdate.length > 0) {
      for (let i = 0; i < toUpdate.length; i += BATCH_LIMIT) {
        const chunk = toUpdate.slice(i, i + BATCH_LIMIT);
        const batch = db.batch();
        chunk.forEach((ref) => batch.update(ref, { status: 'published' }));
        await batch.commit();
        console.log(`    committed batch ${Math.floor(i / BATCH_LIMIT) + 1} (${chunk.length} docs)`);
      }
    }
  }

  console.log(
    `Summary: total=${totalDocs}, ${apply ? 'updated' : 'wouldUpdate'}=${totalMissing}, skipped=${totalAlready}`
  );
}

async function probeIndexes(db) {
  console.log('Probing Stage 3 published-only queries...');
  const probes = [
    {
      label: 'insights: category + status + created desc',
      run: () =>
        db
          .collection('insights')
          .where('category', '==', 'Old Testament')
          .where('status', '==', 'published')
          .orderBy('created', 'desc')
          .limit(1)
          .get(),
    },
    {
      label: 'insights: status + created desc',
      run: () =>
        db.collection('insights').where('status', '==', 'published').orderBy('created', 'desc').limit(1).get(),
    },
    {
      label: 'gospelInsights: status + created desc',
      run: () =>
        db.collection('gospelInsights').where('status', '==', 'published').orderBy('created', 'desc').limit(1).get(),
    },
    {
      label: 'otherInsights: status + created desc',
      run: () =>
        db.collection('otherInsights').where('status', '==', 'published').orderBy('created', 'desc').limit(1).get(),
    },
    {
      label: 'insights: documentId in + status',
      run: () =>
        db
          .collection('insights')
          .where(admin.firestore.FieldPath.documentId(), 'in', ['probe-nonexistent-id'])
          .where('status', '==', 'published')
          .limit(1)
          .get(),
    },
  ];

  let missing = 0;
  for (const p of probes) {
    try {
      await p.run();
      console.log(`  OK       ${p.label}`);
    } catch (err) {
      missing++;
      const msg = String(err && err.message ? err.message : err);
      const urlMatch = msg.match(/https:\/\/console\.firebase\.google\.com\S+/);
      console.log(`  MISSING  ${p.label}`);
      if (urlMatch) console.log(`           create: ${urlMatch[0]}`);
      else console.log(`           error:  ${msg}`);
    }
  }
  console.log(missing ? `${missing} index(es) still needed.` : 'All queried indexes are ready.');
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const db = initDb();
  if (args.has('--probe-indexes')) {
    await probeIndexes(db);
    return;
  }
  await backfill(db, args.has('--apply'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
