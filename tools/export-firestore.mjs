// Export your items from the old Stop Expiry Firestore database into a file
// the new app can import (Settings → Import backup file).
//
// Usage (from this folder):
//   npm install
//   node export-firestore.mjs <service-account-key.json> <your-google-email> [output.json]
//
// Only reads users/{yourUid}/items and users/{yourUid}/settings. Writes nothing to Firestore.

import { readFileSync, writeFileSync } from 'node:fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const [keyPath, email, out = 'my-items.json'] = process.argv.slice(2);
if (!keyPath || !email) {
  console.error('Usage: node export-firestore.mjs <service-account-key.json> <your-google-email> [output.json]');
  process.exit(1);
}

const serviceAccount = JSON.parse(readFileSync(keyPath, 'utf8'));
initializeApp({ credential: cert(serviceAccount) });

const user = await getAuth().getUserByEmail(email);
const userDoc = getFirestore().collection('users').doc(user.uid);

// The old app's default reminder period (used when an item had none of its own).
let defaultNotify = 14;
const setting = await userDoc.collection('settings').doc('notifyDays').get();
if (setting.exists && Number.isFinite(setting.data().value)) defaultNotify = setting.data().value;

const snap = await userDoc.collection('items').get();
const now = new Date().toISOString();
const items = snap.docs.map((d) => {
  const x = d.data();
  return {
    id: d.id,
    title: x.title || 'Untitled',
    category: x.category || 'Other',
    expiryDate: x.expiryDate,
    notifyDays: Number.isFinite(x.notifyPeriod) ? x.notifyPeriod : defaultNotify,
    notes: x.notes || '',
    createdAt: x.createdAt || now,
    updatedAt: x.updatedAt || x.createdAt || now,
  };
});

const skipped = items.filter((i) => !/^\d{4}-\d{2}-\d{2}$/.test(i.expiryDate || ''));
writeFileSync(
  out,
  JSON.stringify({ app: 'stop-expiry', version: 1, source: 'firestore-export', savedAt: now, items }, null, 2),
);

console.log(`Exported ${items.length} item(s) for ${email} (uid ${user.uid}) to ${out}`);
if (skipped.length) {
  console.log(`Note: ${skipped.length} item(s) have no valid expiry date and will be skipped on import:`);
  for (const s of skipped) console.log(`  - ${s.title} (${s.expiryDate ?? 'no date'})`);
}
