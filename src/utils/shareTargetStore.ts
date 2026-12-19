/**
 * IndexedDB helper to retrieve files stashed by the PWA Share Target Service Worker.
 */

const DB_NAME = 'sharepin-share-target';
const STORE_NAME = 'pending';
const RECORD_KEY = 'latest';

export async function consumePendingSharedFiles(): Promise<File[]> {
  if (typeof indexedDB === 'undefined') return [];

  return new Promise((resolve) => {
    try {
      const openReq = indexedDB.open(DB_NAME, 1);

      openReq.onupgradeneeded = () => {
        const db = openReq.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };

      openReq.onerror = () => resolve([]);

      openReq.onsuccess = () => {
        const db = openReq.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.close();
          resolve([]);
          return;
        }

        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const getReq = store.get(RECORD_KEY);

        getReq.onsuccess = () => {
          const record = getReq.result as { files?: File[] } | undefined;
          store.delete(RECORD_KEY);
          tx.oncomplete = () => {
            db.close();
            resolve(Array.isArray(record?.files) ? record!.files : []);
          };
          tx.onerror = () => {
            db.close();
            resolve([]);
          };
        };

        getReq.onerror = () => {
          db.close();
          resolve([]);
        };
      };
    } catch {
      resolve([]);
    }
  });
}
