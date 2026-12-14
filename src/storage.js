const open = new Promise((ok, no) => {
  const r = indexedDB.open('droidlab', 1);
  r.onupgradeneeded = () => ['apps', 'files', 'prefs'].forEach(n => r.result.createObjectStore(n));
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
export async function db(stores, mode, fn) {
  const tx = (await open).transaction(stores, mode);
  const req = fn(n => tx.objectStore(n));
  return new Promise((ok, no) => {
    tx.oncomplete = () => ok(req?.result);
    tx.onabort = () => no(tx.error);
  });
}
export const get = (s, k) => db([s], 'readonly', o => o(s).get(k));
export const set = (s, k, v) => db([s], 'readwrite', o => o(s).put(v, k));
