import { alignedSheet } from './profile.mjs'
import { isBlank } from './xlsx-read.mjs'

function valuePayload(value) {
  if (isBlank(value)) return { text: '', kind: 'empty', hasValue: false }
  return { text: value.text, kind: value.kind, hasValue: value.hasValue !== false }
}

function sheetExtent(sheet, aligned) {
  let maxRow = sheet?.maxRow ?? 0
  let maxColumn = sheet?.maxColumn ?? 0
  for (const row of aligned?.rows ?? []) maxRow = Math.max(maxRow, row.row)
  for (const col of aligned?.meta.columns ?? []) maxColumn = Math.max(maxColumn, col.column)
  return { maxRow, maxColumn }
}

function groupInserted(inserted) {
  const bySheet = new Map()
  const bucket = (sheet) => {
    if (!bySheet.has(sheet)) bySheet.set(sheet, { rows: [], columns: [] })
    return bySheet.get(sheet)
  }
  for (const item of inserted?.columns ?? []) bucket(item.sheet).columns.push(item)
  for (const item of inserted?.rows ?? []) bucket(item.sheet).rows.push(item)
  return bySheet
}

function remoteRowOf(aligned, identity) {
  if (aligned.byKey.has(identity)) return aligned.byKey.get(identity)
  return aligned.rows.find((row) => row.identity === identity) ?? null
}

function planColumns(group, localAligned, remoteAligned, maxColumn) {
  const ordered = [...group.columns].sort((a, b) => {
    const left = remoteAligned.meta.byName.get(a.column)?.column ?? 0
    const right = remoteAligned.meta.byName.get(b.column)?.column ?? 0
    return left - right
  })
  const out = []
  let next = maxColumn + 1
  for (const item of ordered) {
    const remoteCol = remoteAligned.meta.byName.get(item.column)
    if (!remoteCol) continue
    const columnIndex = next++
    const cells = []
    for (const row of remoteAligned.rows) {
      const value = row.cells.get(item.column)
      if (isBlank(value)) continue
      if (row.row <= remoteAligned.meta.headerEnd) {
        cells.push({ rowIndex: row.row, styleRowIndex: row.row, value: valuePayload(value) })
        continue
      }
      const localRow = row.keyed ? localAligned.byKey.get(row.identity) : null
      if (!localRow) continue
      cells.push({ rowIndex: localRow.row, styleRowIndex: localRow.row, value: valuePayload(value) })
    }
    out.push({
      name: item.column,
      columnIndex,
      styleColumnIndex: columnIndex - 1,
      cells,
    })
  }
  return out
}

function planRows(group, localAligned, remoteAligned, maxRow, extraColumns) {
  const ordered = [...group.rows].sort((a, b) => {
    const left = remoteRowOf(remoteAligned, a.row)?.row ?? 0
    const right = remoteRowOf(remoteAligned, b.row)?.row ?? 0
    return left - right
  })
  const lastRow = Math.max(maxRow, localAligned.meta.headerEnd)
  const out = []
  let next = maxRow + 1
  for (const item of ordered) {
    const remoteRow = remoteRowOf(remoteAligned, item.row)
    if (!remoteRow) continue
    const rowIndex = next++
    const cells = []
    for (const col of remoteAligned.meta.columns) {
      const value = remoteRow.cells.get(col.name)
      if (isBlank(value)) continue
      const columnIndex = localAligned.meta.byName.get(col.name)?.column ?? extraColumns.get(col.name)
      if (!columnIndex) continue
      cells.push({
        columnIndex,
        styleColumnIndex: columnIndex,
        value: valuePayload(value),
      })
    }
    out.push({ rowIndex, styleRowIndex: lastRow, cells })
  }
  return out
}

export function planAppends(three, inserted, profileMode = 'auto') {
  const sheets = []
  const bySheet = groupInserted(inserted)
  for (const [name, group] of bySheet) {
    const localSheet = three.local?.sheetsByName.get(name)
    const remoteSheet = three.remote?.sheetsByName.get(name)
    if (!localSheet || !remoteSheet) continue
    const localAligned = alignedSheet(localSheet, profileMode)
    const remoteAligned = alignedSheet(remoteSheet, profileMode)
    const { maxRow, maxColumn } = sheetExtent(localSheet, localAligned)
    const columns = planColumns(group, localAligned, remoteAligned, maxColumn)
    const extraColumns = new Map(columns.map((col) => [col.name, col.columnIndex]))
    const rows = planRows(group, localAligned, remoteAligned, maxRow, extraColumns)
    if (!columns.length && !rows.length) continue
    sheets.push({ sheet: name, partName: localSheet.partName, columns, rows })
  }
  return sheets
}

export function countAppends(sheets) {
  let rows = 0
  let columns = 0
  for (const sheet of sheets) {
    rows += sheet.rows.length
    columns += sheet.columns.length
  }
  return { rows, columns }
}
