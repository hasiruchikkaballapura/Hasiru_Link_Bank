/* Hasiru Link Bank: the waiting line on the gadget. Used by the page and by sw.js.
   Every new link goes in here first, then is sent. It leaves only when the server has it. */
const Outbox = (() => {
  const open = () => new Promise((ok, no) => {
    const r = indexedDB.open('hasiru-link-bank', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('wait', { keyPath: 'id' }); r.result.createObjectStore('kv'); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  const run = async (store, mode, fn) => {
    const db = await open();
    try {
      return await new Promise((ok, no) => {
        const t = db.transaction(store, mode), q = fn(t.objectStore(store));
        t.oncomplete = () => ok(q.result);
        t.onerror = t.onabort = () => no(t.error);
      });
    } finally { db.close(); }
  };
  const api = {
    all: async () => (await run('wait', 'readonly', s => s.getAll())).sort((a, b) => a.at - b.at),
    put: item => run('wait', 'readwrite', s => s.put(item)),
    remove: id => run('wait', 'readwrite', s => s.delete(id)),
    get: k => run('kv', 'readonly', s => s.get(k)),
    set: (k, v) => run('kv', 'readwrite', s => s.put(v, k)),

    /* Sends waiting items one by one, in order. send(body) returns the server's answer or throws when there is no internet.
       An item the server refuses stays in the line with the reason, until the person decides. */
    async flush(send, onItem = () => {}) {
      for (const it of await api.all()) {
        if (it.error) continue;
        const token = await api.get('token');
        if (!token) return 'auth';
        let a;
        try { a = await send({ action: 'add', token, entry: it }); } catch (e) { return 'offline'; }
        if (a.ok) { await api.remove(it.id); onItem(it, a.data); }
        else if (a.code === 'BUSY') return 'offline';
        else if (a.code === 'AUTH' || a.code === 'BLOCKED') return a.code === 'AUTH' ? 'auth' : 'blocked';
        else { it.error = a.error; await api.put(it); onItem(it, null); }
      }
      return 'done';
    }
  };
  return api;
})();
