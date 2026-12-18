/** Load KEY=value lines from .env files (CFM dir, then parent repo). Does not override existing process.env. */
const fs = require('fs');
const path = require('path');

function loadEnvFiles() {
  const candidates = [
    path.join(__dirname, '..', '.env'),
    path.join(__dirname, '..', '..', '.env')
  ];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    const text = fs.readFileSync(envPath, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (process.env[key] !== undefined) continue;
      let val = trimmed.slice(eq + 1).trim();
      if (val.startsWith('"') || val.startsWith("'")) {
        const quote = val[0];
        const close = val.indexOf(quote, 1);
        val = close >= 0 ? val.slice(1, close) : val.slice(1);
      } else {
        const hash = val.indexOf('#');
        if (hash >= 0) val = val.slice(0, hash).trim();
      }
      process.env[key] = val;
    }
  }
}

module.exports = { loadEnvFiles };
