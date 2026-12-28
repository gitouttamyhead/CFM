/**
 * Builds dist/, the only folder Netlify publishes.
 * Everything listed here is public. Files not on this allowlist stay off the site.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist');

// Page files at the repo root.
const ROOT_EXTENSIONS = ['.html', '.css', '.js'];
const EXCLUDED = ['serve.js'];

// Other public files.
const FILES = [
  'manifest.json',
  'favicon.svg',
  'apple-touch-icon.png',
  'vendor/minisearch.min.js',
  'vendor/minisearch.LICENSE.txt',
  'data/bible-context-meta.json',
  'data/bible-context-ot.json',
  'data/bible-context-nt.json',
  'data/bible-context-nt-apocrypha.json',
  'data/bom-timeline.json',
];

// Files a page may reference that are allowed to be absent.
const OPTIONAL = ['app-config.js'];

execFileSync(process.execPath, [path.join(__dirname, 'generate-firebase-config.js')], { stdio: 'inherit' });

const files = new Set(FILES);

for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
  const name = entry.name;
  if (!entry.isFile() || !ROOT_EXTENSIONS.includes(path.extname(name))) continue;
  if (/\.example\./.test(name) || EXCLUDED.includes(name)) continue;
  files.add(name);
}

fs.rmSync(out, { recursive: true, force: true });
for (const file of files) {
  const dest = path.join(out, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(root, file), dest);
}

// Fail the build if a page depends on a local file that was left out.
const missing = new Set();
for (const file of files) {
  const ext = path.extname(file);
  if (ext !== '.html' && ext !== '.js') continue;
  const text = fs.readFileSync(path.join(out, file), 'utf8');
  const refs = [];
  if (ext === '.html') {
    for (const m of text.matchAll(/<(?:script|link|img|source)\b[^>]*?\s(?:src|href)=["']([^"']+)["']/g)) refs.push(m[1]);
  }
  for (const m of text.matchAll(/['"`]\/?((?:vendor|js|data|config|assets|images|img|css|icons)\/[\w./-]+\.(?:js|css|json|png|jpe?g|svg|webp|gif))['"`]/g)) refs.push(m[1]);
  for (const ref of refs) {
    if (/^(?:[a-z]+:|\/\/|#)/i.test(ref) || /[${}<+]/.test(ref)) continue;
    const target = ref.replace(/^\.?\//, '').split(/[?#]/)[0];
    if (target && !files.has(target) && !OPTIONAL.includes(target)) missing.add(`${file} -> ${target}`);
  }
}

if (missing.size) {
  console.error('Pages reference files that are not published:\n  ' + [...missing].join('\n  '));
  process.exit(1);
}

console.log(`Built dist/ with ${files.size} files`);