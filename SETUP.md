# Stop Expiry (simple version): setup

A small web app with no server and no AI. You add items by hand. Your data is kept
in the browser and backed up to a file in your Google Drive. Reminders come from a
"Stop Expiry" calendar in your Google Calendar, which the app keeps up to date.

```
index.html  styles.css  app.js     the app
google.js                          Google sign-in, Drive backup, Calendar sync
dates.js                           date helpers
config.js                          your Google OAuth client ID goes here
sw.js  manifest.webmanifest        offline support and "install as app"
serve.mjs                          local web server for this PC (node serve.mjs)
tools/                             one-off helpers (Firestore export, icon maker)
```

## 1. Shut off the Gemini key (old app)
Delete the Gemini API key that the old app built into its web page:
Google AI Studio → **Get API key** → delete it. Or Google Cloud console →
the old Firebase project → **APIs & Services → Credentials** → delete it.

## 2. Export your items from the old app
1. Firebase console → old project → ⚙ **Project settings → Service accounts → Generate new private key**.
   Save the file as `tools/service-account.json`. Git ignores it.
2. In `tools/`:
   ```
   npm install
   node export-firestore.mjs service-account.json <your-google-email>
   ```
   This writes `tools/my-items.json`. It only reads data and changes nothing.
3. Delete the key: Google Cloud console → **IAM & Admin → Service accounts** → the
   `firebase-adminsdk` account → **Keys** → delete. Then delete `tools/service-account.json`.

## 3. Import into the new app
Open the app → ⚙ Settings → **Import backup file** → choose `tools/my-items.json`.
Then delete `tools/my-items.json`, because it holds your personal data.

## 4. Google backup and reminders (one-time setup)
1. Google Cloud console → create a project, for example "Stop Expiry".
2. **APIs & Services → Library**: enable the **Google Drive API** and the **Google Calendar API**.
3. **Google Auth Platform**:
   - Branding: app name "Stop Expiry", your email.
   - Audience: **External**, publishing status **Testing**, add your Gmail as a **test user**.
   - Data access: add the scopes `.../auth/drive.file` and `.../auth/calendar.app.created`.
   - Clients → **Create client** → *Web application* → **Authorized JavaScript origins**:
     `http://localhost:8080` and your hosted address (for example `https://you.github.io`).
     No redirect URIs are needed.
4. Copy the client ID (`….apps.googleusercontent.com`) into `config.js`.
5. In the app: ⚙ → **Connect & sync**. The first time, Google shows a warning that the app
   isn't verified. That's expected for your own app in Testing mode: choose *Continue*.

What sync does:
- Downloads `stop-expiry-backup.json` from your Drive, merges it with this device
  (the newest change wins, and deletions are kept), then uploads the merged copy. So your
  phone and PC stay in step. Drive also keeps older versions of the file (right-click →
  *Manage versions*).
- Keeps a **Stop Expiry** calendar up to date, with two events per item at 09:00:
  a heads-up on the "remind me" date (pop-up and email), and one on the expiry date
  (pop-up the day before, plus pop-up and email on the day). Don't edit that calendar
  by hand: the app rewrites it on every sync.
- Syncs on its own after each change while you're signed in. Google sign-in lasts about an
  hour, so after that you'll see a **Sync now** button.

What the app can access: only files it created in your Drive, and only calendars it created.

## 5. Run it
- On this PC: `node serve.mjs`, then open http://localhost:8080.
- On your phone: open https://laseberini.github.io/stop-expiry/ in Chrome, then
  ⋮ → **Add to Home screen**. GitHub Pages publishes every push to `main`. The OAuth
  client's JavaScript origin for it is `https://laseberini.github.io`.
- After changing files, bump `CACHE` in `sw.js` so installed copies update.

## 6. Shut down the old app
- **AWS Amplify**: delete the app, remove its custom domain, and clean up the Route 53
  records (or the hosted zone, if you no longer need the domain).
- **Firebase**: after the export, either set the Firestore rules to deny everything and
  disable Google sign-in, or delete the whole project (it can be restored for 30 days).
