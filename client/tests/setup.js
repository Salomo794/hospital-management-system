// jsdom provides browser storage on window, but not always as bare globals.
// Provide a small in-memory Storage shim when the environment does not expose it,
// so component tests can exercise storage-dependent UI without touching production code.
function createMemoryStorage() {
  const store = new Map()
  return {
    get length() { return store.size },
    clear() { store.clear() },
    getItem(key) { return store.has(String(key)) ? store.get(String(key)) : null },
    key(index) { return Array.from(store.keys())[index] ?? null },
    removeItem(key) { store.delete(String(key)) },
    setItem(key, value) { store.set(String(key), String(value)) },
  }
}

function ensureStorage(name) {
  const target = typeof window !== 'undefined' ? window : globalThis
  const existing = target[name]
  if (existing && typeof existing.clear === 'function' && typeof existing.getItem === 'function') {
    if (typeof globalThis[name] === 'undefined') globalThis[name] = existing
    return
  }
  const storage = createMemoryStorage()
  Object.defineProperty(target, name, { value: storage, configurable: true, writable: true })
  Object.defineProperty(globalThis, name, { value: storage, configurable: true, writable: true })
}

ensureStorage('localStorage')
ensureStorage('sessionStorage')

