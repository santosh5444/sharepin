/**
 * SharePin Service Worker — PWA Share Target Handler
 * Only intercepts POST /?share-target=1 from OS share sheets; leaves all GET, API, and WebSocket traffic untouched.
 */

const SHARE_DB_NAME = 'sharepin-share-target';
const SHARE_STORE_NAME = 'pending';
const SHARE_RECORD_KEY = 'latest';

function openShareDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeSharedFiles(files) {
  const db = await openShareDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
    tx.objectStore(SHARE_STORE_NAME).put(
      { files, createdAt: Date.now() },
      SHARE_RECORD_KEY
    );
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method === 'POST' &&
    url.origin === self.location.origin &&
    url.searchParams.has('share-target')
  ) {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const collected = [];

          for (const entry of formData.getAll('files')) {
            if (entry instanceof File && entry.size >= 0) {
              collected.push(entry);
            }
          }

          const title = formData.get('title');
          const text = formData.get('text');
          const sharedUrl = formData.get('url');
          const textParts = [title, text, sharedUrl]
            .filter((v) => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim());

          if (textParts.length > 0) {
            const snippet = textParts.join('\n\n');
            collected.push(
              new File([snippet], 'shared_text.txt', {
                type: 'text/plain',
                lastModified: Date.now(),
              })
            );
          }

          if (collected.length > 0) {
            await storeSharedFiles(collected);
          }
        } catch (err) {
          console.warn('Share target processing failed:', err);
        }

        return Response.redirect('/?shared=1', 303);
      })()
    );
  }
});
