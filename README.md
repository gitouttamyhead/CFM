# Come Follow Me Insights

A simple web app for ward members and teachers to browse, search, and contribute scripture and gospel insights for Come Follow Me study. Content is organized by Scripture (Old Testament, New Testament, Book of Mormon, Doctrine & Covenants), Gospel Topics, and Other. Editors and admins manage insights; ward reminders go through the Telegram bot (see **Telegram Reminders** in the app).

## Who it's for

- **Ward members** — Read and search insights; use on mobile or desktop (including Add to Home Screen). Optional Telegram reminders for study nudges.
- **Editors / admins** — Create and edit insights, add related sub-insights, manage users (admin).

## Tech stack

- **Frontend:** Vanilla HTML/CSS/JS, no framework. Shared nav and styles loaded from `nav.html`, `nav.css`, `shared.css`.
- **Auth & database:** Firebase Authentication (email/password), Firestore.
- **Rich text:** TinyMCE (CDN) for insight content.
- **Hosting:** Netlify (static site). Build generates `firebase-config.js` from env vars and publishes only the `dist/` folder.

## Setup

### 1. Clone and install

```bash
git clone https://github.com/gitouttamyhead/CFM.git
cd CFM
npm install
```

Dependencies are mainly for optional scripts (e.g. Firestore backup).

### 2. Firebase

1. Create a project in [Firebase Console](https://console.firebase.google.com/) and enable **Authentication** (email/password) and **Firestore**.
2. In **Project settings → General**, add a web app and copy the config (apiKey, authDomain, projectId, etc.).
3. **Config in repo:** Either:
   - **Local:** Copy `firebase-config.example.js` to `firebase-config.js` and paste your config (do not commit `firebase-config.js`), or  
   - **Build-time:** Set env vars (`FIREBASE_API_KEY`, etc.) and run `node scripts/generate-firebase-config.js` (see `scripts/README-firebase-config.md`).

### 3. Firestore

- Deploy rules from this repo: `firebase deploy --only firestore:rules` (with `firebase.json` pointing at `firestore.rules`), or paste the contents of `firestore.rules` into the Firebase Console → Firestore → Rules.
- Create a `users` collection; each authenticated user should have a document keyed by `uid` with a `role` field: `admin`, `editor`, or `user`. Admins can set roles via the in-app admin dashboard (and invitations if you use that flow).

### 4. TinyMCE

The app loads TinyMCE from the Tiny Cloud CDN. The API key is in `tinymce-loader.js` (domain-restricted in Tiny Cloud). To use your own key, set `window.TINYMCE_API_KEY` before the loader runs (e.g. in an `app-config.js` that loads first).

### 5. Deploy to Netlify

- Connect the repo to Netlify; the repo’s `netlify.toml` defines build command and publish directory.
- `scripts/build-site.js` copies only public files into `dist/`. Root `*.html`, `*.css`, and `*.js` files are included automatically. Add any new public asset (images, JSON, other folders) to its `FILES` list, or the build fails when a page references it.
- Set **FIREBASE_*** in Netlify environment variables.
- Optional: see [NETLIFY_AUTODEPLOY.md](NETLIFY_AUTODEPLOY.md) for linking GitHub and auto-deploys.

## Firestore collections

| Collection          | Purpose |
|--------------------|--------|
| **insights**       | Scripture insights (category: Old Testament, New Testament, Book of Mormon, Doctrine & Covenants, Pearl of Great Price). Main insights can have `relatedInsights` (array of doc IDs); related docs have `relatedTo` (parent doc ID). |
| **gospelInsights** | Gospel Topics insights. Same shape: title, content, tags, created, relatedTo, relatedInsights. |
| **otherInsights**  | Other insights. Same shape. |
| **users**          | One doc per uid: `role` (`admin` \| `editor` \| `user`), optional `name`. |
| **invitations**    | Used by admin to pre-assign role when someone signs up with that email. |
| **feedback**       | User suggestions and bug reports (admin read in dashboard). |
| **telegramSubscribers** | Telegram reminder subscribers (Admin SDK / bot only; no client access). |

**Insight document shape (insights / gospelInsights / otherInsights):**

- `title`, `content` (HTML), `created` (timestamp), `category`, `tags` (array, optional), `summary` (optional).
- Main insight: no `relatedTo`; may have `relatedInsights` (array of related doc IDs).
- Related insight: `relatedTo` (parent doc ID). When created or deleted, the app updates the parent’s `relatedInsights` array.

Security is enforced by Firestore rules; see `firestore.rules` and [FIRESTORE_RULES.md](FIRESTORE_RULES.md).

## Scripts

- `node scripts/generate-firebase-config.js` — Builds `firebase-config.js` from env vars.
- `npm run build` — Builds the publishable `dist/` folder (used by Netlify).
- `npm run backup` — Exports Firestore data (see `scripts/export-firestore.js` if present).
- `npm test` — Smoke tests: fetches key pages and checks for 200. Set `BASE_URL` to the site (e.g. `BASE_URL=https://yoursite.netlify.app npm test`). For local, run a server first (e.g. `npx serve -p 8888`) then `BASE_URL=http://localhost:8888 npm test`. Requires Node 18+.

For local scripts that need secrets, use a `.env` in the project root (do not commit it).

## Docs in this repo

- **[FIRESTORE_RULES.md](FIRESTORE_RULES.md)** — Firestore security rules and audit.
- **[scripts/README-firebase-config.md](scripts/README-firebase-config.md)** — Firebase config and API key handling.
- **[NETLIFY_AUTODEPLOY.md](NETLIFY_AUTODEPLOY.md)** — Optional automatic deploys from GitHub.

## License

ISC (see package.json).
