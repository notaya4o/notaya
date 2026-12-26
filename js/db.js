// Thin promise layer over IndexedDB. Each connected repository has its own
// database, so accounts never mix.
const STORES = { notes: "id", files: "path", meta: "key" };

const done = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export class Db {
  static open(name) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => { for (const [s, keyPath] of Object.entries(STORES)) req.result.createObjectStore(s, { keyPath }); };
      req.onsuccess = () => {
        const db = new Db();
        db.idb = req.result;
        db.idb.onversionchange = () => db.idb.close(); // lets another tab delete it
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("blocked"));
    });
  }
  static remove(name) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      // "blocked" only delays the deletion until other tabs let go.
    });
  }
  store(name, mode = "readonly") { return this.idb.transaction(name, mode).objectStore(name); }
  all(name) { return done(this.store(name).getAll()); }
  get(name, key) { return done(this.store(name).get(key)); }
  put(name, value) {
    return new Promise((resolve, reject) => {
      const tx = this.idb.transaction(name, "readwrite");
      tx.objectStore(name).put(value);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  }
  delete(name, key) { return done(this.store(name, "readwrite").delete(key)); }
  close() { this.idb.close(); }
}

// Same interface in memory, used by the tests.
export class MemoryDb {
  data = { notes: new Map(), files: new Map(), meta: new Map() };
  async all(name) { return [...this.data[name].values()].map((v) => structuredClone(v)); }
  async get(name, key) { return structuredClone(this.data[name].get(key)); }
  async put(name, value) { this.data[name].set(value[STORES[name]], structuredClone(value)); }
  async delete(name, key) { this.data[name].delete(key); }
  close() {}
}
