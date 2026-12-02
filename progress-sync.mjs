export function isProgressKey(key) {
  return /^(?:found|favorite)_[a-z0-9][a-z0-9_-]{0,80}$/.test(key);
}

export function createProgressSync({ request, entries, storageKey, onUpdated, onError }) {
  const outboxKey = storageKey + ':progress-outbox';
  const pending = new Map();
  try {
    for (const [key, value] of JSON.parse(localStorage.getItem(outboxKey) || '[]')) {
      if (isProgressKey(key) && typeof value === 'boolean') {
        pending.set(key, value);
        entries.set(key, value);
      }
    }
  } catch { /* Local storage may be unavailable in the WebView. */ }
  const legacy = new Map([...entries].filter(([key, value]) => isProgressKey(key) && typeof value === 'boolean' && !pending.has(key)));
  let running = false;
  let readNeeded = true;
  let timer;

  function saveOutbox() {
    try { localStorage.setItem(outboxKey, JSON.stringify([...pending])); } catch { /* Retry from memory. */ }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(sync, 210);
  }

  async function sync() {
    if (running) return;
    running = true;
    let updated = false;
    let failed = false;
    try {
      if (readNeeded) {
        readNeeded = false;
        const remote = new Map();
        let next = '';
        do {
          const response = await request(`/api/progress?after=${encodeURIComponent(next)}`);
          for (const [key, value] of response.entries) remote.set(key, value);
          next = response.next;
        } while (next);
        for (const [key, value] of remote) {
          legacy.delete(key);
          if (pending.has(key) || entries.get(key) === value) continue;
          entries.set(key, value);
          updated = true;
        }
      }

      while (legacy.size) {
        const batch = [...legacy].slice(0, 80);
        await request('/api/progress', 'PUT', { entries: batch, legacy: true });
        for (const [key, value] of batch) {
          if (legacy.get(key) === value) legacy.delete(key);
          if (!pending.has(key) && entries.get(key) !== value) {
            entries.set(key, value);
            updated = true;
          }
        }
      }

      while (pending.size) {
        const batch = [...pending].slice(0, 80);
        await request('/api/progress', 'PUT', { entries: batch });
        for (const [key, value] of batch) if (pending.get(key) === value) pending.delete(key);
        saveOutbox();
      }
    } catch {
      readNeeded = true;
      failed = true;
      if (pending.size) onError();
    } finally {
      running = false;
      if (updated) onUpdated();
      if (!failed && (readNeeded || pending.size || legacy.size)) schedule();
    }
  }

  return {
    record(key, value) {
      legacy.delete(key);
      pending.set(key, value);
      saveOutbox();
      schedule();
    },
    importLegacy(key, value) {
      if (typeof value !== 'boolean' || pending.has(key)) return;
      legacy.set(key, value);
      readNeeded = true;
      schedule();
    },
    refresh() {
      readNeeded = true;
      schedule();
    },
  };
}
