// Remembers the folder the user picked for inventory CSVs. Directory handles
// can only be kept in IndexedDB, not in chrome.storage.
(() => {
  const DB = 'vcae';
  const STORE = 'handles';
  const KEY = 'inventoryFolder';

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function run(mode, action) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const req = action(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }

  globalThis.VcaeFolderStore = Object.freeze({
    get: () => run('readonly', (store) => store.get(KEY)).then((handle) => handle || null),
    set: (handle) => run('readwrite', (store) => store.put(handle, KEY)),
  });
})();
