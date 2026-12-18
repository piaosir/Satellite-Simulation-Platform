const DB_NAME = 'linkbudget/backup'
const STORE = 'snapshots'

// 无 IndexedDB 时按窗口分开存。读、改、写在同一轮内完成，配额错误由调用方处理。
function local(ns, edit) {
  const name = DB_NAME + '/' + ns
  const raw = localStorage.getItem(name)
  const entries = new Map(raw == null ? [] : JSON.parse(raw))
  if (!edit) return entries
  edit(entries)
  if (entries.size) localStorage.setItem(name, JSON.stringify([...entries]))
  else localStorage.removeItem(name)
}

export function createLbLocalBackup() {
  let db = null, opening = null
  function close() {
    db?.close()
    db = opening = null
  }

  function connect() {
    if (opening) return opening
    const req = indexedDB.open(DB_NAME, 1)
    const ready = new Promise((resolve, reject) => {
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: ['ns', 'key'] })
        store.createIndex('ns', 'ns')
      }
      const fail = (error) => {
        if (opening === ready) opening = null
        reject(error)
      }
      req.onerror = () => fail(req.error)
      req.onblocked = () => fail(new Error('本地备份库被占用'))
      req.onsuccess = () => {
        if (opening !== ready) {
          req.result.close()
          return reject(new Error('本地备份库已关闭'))
        }
        db = req.result
        db.onversionchange = db.onclose = () => { if (db === req.result) close() }
        resolve(db)
      }
    })
    opening = ready
    return ready
  }

  async function run(mode, operation) {
    const connection = await connect()
    return new Promise((resolve, reject) => {
      const tx = connection.transaction(STORE, mode, { durability: 'strict' })
      const req = operation(tx.objectStore(STORE))
      // 请求成功后事务仍可能因磁盘或配额问题中止。
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(tx.error || new Error('本地备份事务已中止'))
    })
  }

  async function read(ns, prefix) {
    if (!globalThis.indexedDB) return local(ns)
    const rows = await run('readonly', store => prefix
      ? store.getAll(IDBKeyRange.bound([ns, prefix], [ns, prefix + '\uffff']))
      : store.index('ns').getAll(ns))
    return new Map(rows.map(({ key, data }) => [key, data]))
  }
  async function put(ns, key, data) {
    if (!globalThis.indexedDB) return local(ns, entries => entries.set(key, data))
    await run('readwrite', store => store.put({ ns, key, data }))
  }
  async function remove(ns, key) {
    if (!globalThis.indexedDB) return local(ns, entries => entries.delete(key))
    await run('readwrite', store => store.delete([ns, key]))
  }
  return { read, put, remove, close }
}
