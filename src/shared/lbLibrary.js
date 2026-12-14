import { syncAutoNames } from './lbAutoName.js'

// 资源库按钮与预算里的选择器共用新增流程。选择器只接收真实条目 id。
export function createLibraryAdder(libraries, editInLibrary) {
  return (kind) => {
    const { items, create } = libraries[kind]
    const entry = create()
    items.push(entry)
    syncAutoNames(items, kind === 'station' ? 'es' : kind)
    editInLibrary(kind, entry.id)
    return entry.id
  }
}
