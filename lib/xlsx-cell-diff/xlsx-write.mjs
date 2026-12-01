import {
  childrenByLocal,
  firstByLocal,
  getAttr,
  localName,
  parseXml,
  qnamePrefix,
  removeAttr,
  serializeDocument,
  setAttr,
} from './xml.mjs'
import { formatA1, parseA1 } from './refs.mjs'
import { readZip, writeZip } from './zip.mjs'
import { displayText, isBlank, loadWorkbookFromBuffer } from './xlsx-read.mjs'

const ROW_STYLE_ATTRS = ['s', 'ht', 'customFormat', 'customHeight']
const COL_STYLE_ATTRS = ['width', 'style', 'customWidth', 'hidden', 'bestFit', 'outlineLevel']

function q(prefix, name) {
  return prefix ? `${prefix}:${name}` : name
}

function rowNumber(row) {
  return Number.parseInt(getAttr(row, 'r') ?? '', 10)
}

function cellColumn(cell) {
  const ref = getAttr(cell, 'r')
  return ref ? parseA1(ref).column : 0
}

function getOrCreateRow(sheetData, rows, rowIndex, prefix) {
  if (rows.has(rowIndex)) return rows.get(rowIndex)
  const row = {
    type: 'elem',
    name: q(prefix, 'row'),
    attrs: [{ name: 'r', value: String(rowIndex) }],
    children: [],
    selfClosing: false,
  }
  const elems = sheetData.children
  let inserted = false
  for (let i = 0; i < elems.length; i++) {
    const child = elems[i]
    if (child.type === 'elem' && localName(child.name) === 'row' && rowNumber(child) > rowIndex) {
      elems.splice(i, 0, row)
      inserted = true
      break
    }
  }
  if (!inserted) elems.push(row)
  rows.set(rowIndex, row)
  return row
}

function insertCell(row, cell, columnIndex) {
  const elems = row.children
  for (let i = 0; i < elems.length; i++) {
    const child = elems[i]
    if (child.type === 'elem' && localName(child.name) === 'c' && cellColumn(child) > columnIndex) {
      elems.splice(i, 0, cell)
      return
    }
  }
  elems.push(cell)
}

function stripValueNodes(cell) {
  cell.children = cell.children.filter(
    (child) => child.type !== 'elem' || !['f', 'v', 'is'].includes(localName(child.name)),
  )
}

function tElement(prefix, value) {
  const attrs = []
  if (value.length > 0 && (/\s/.test(value[0]) || /\s/.test(value[value.length - 1]))) {
    attrs.push({ name: 'xml:space', value: 'preserve' })
  }
  return {
    type: 'elem',
    name: q(prefix, 't'),
    attrs,
    children: [{ type: 'text', text: value }],
    selfClosing: false,
  }
}

function applyCellValue(cell, value, prefix) {
  stripValueNodes(cell)
  if (isBlank(value)) {
    removeAttr(cell, 't')
    if (cell.children.length === 0) cell.selfClosing = true
    return
  }
  cell.selfClosing = false
  switch (value.kind) {
    case 'formula': {
      const text = value.text.startsWith('=') ? value.text.slice(1) : value.text
      removeAttr(cell, 't')
      cell.children.unshift({
        type: 'elem',
        name: q(prefix, 'f'),
        attrs: [],
        children: [{ type: 'text', text }],
        selfClosing: false,
      })
      break
    }
    case 'number':
      removeAttr(cell, 't')
      cell.children.push({
        type: 'elem',
        name: q(prefix, 'v'),
        attrs: [],
        children: [{ type: 'text', text: value.text }],
        selfClosing: false,
      })
      break
    case 'boolean':
      setAttr(cell, 't', 'b')
      cell.children.push({
        type: 'elem',
        name: q(prefix, 'v'),
        attrs: [],
        children: [{ type: 'text', text: /^(1|true|yes)$/i.test(value.text) ? '1' : '0' }],
        selfClosing: false,
      })
      break
    case 'error':
      setAttr(cell, 't', 'e')
      cell.children.push({
        type: 'elem',
        name: q(prefix, 'v'),
        attrs: [],
        children: [{ type: 'text', text: value.text }],
        selfClosing: false,
      })
      break
    default:
      setAttr(cell, 't', 'inlineStr')
      cell.children.push({
        type: 'elem',
        name: q(prefix, 'is'),
        attrs: [],
        children: [tElement(prefix, value.text)],
        selfClosing: false,
      })
      break
  }
}

function indexSheet(doc) {
  const sheetData = firstByLocal(doc.root, 'sheetData')
  if (!sheetData) throw new Error('Worksheet has no sheetData')
  const prefix = qnamePrefix(sheetData.name) || qnamePrefix(doc.root.name)
  const rows = new Map()
  const cells = new Map()
  for (const row of childrenByLocal(sheetData, 'row')) {
    const n = rowNumber(row)
    if (Number.isInteger(n)) rows.set(n, row)
    for (const cell of childrenByLocal(row, 'c')) {
      const ref = getAttr(cell, 'r')
      if (ref) cells.set(ref.toUpperCase(), cell)
    }
  }
  return { sheetData, prefix, rows, cells, doc }
}

function styleOfCell(index, rowIndex, columnIndex, fallbackRowIndex) {
  for (const sourceRow of [rowIndex, fallbackRowIndex]) {
    if (!Number.isInteger(sourceRow)) continue
    const cell = index.cells.get(formatA1(sourceRow, columnIndex).toUpperCase())
    const style = cell ? getAttr(cell, 's') : undefined
    if (style !== undefined) return style
  }
  return undefined
}

function copyRowStyle(index, row, styleRowIndex) {
  const source = index.rows.get(styleRowIndex)
  if (!source) return
  for (const name of ROW_STYLE_ATTRS) {
    const value = getAttr(source, name)
    if (value !== undefined) setAttr(row, name, value)
  }
}

function writeCell(index, rowIndex, columnIndex, value, styleColumnIndex, fallbackRowIndex) {
  const reference = formatA1(rowIndex, columnIndex)
  const row = getOrCreateRow(index.sheetData, index.rows, rowIndex, index.prefix)
  let cell = index.cells.get(reference.toUpperCase())
  if (!cell) {
    cell = {
      type: 'elem',
      name: q(index.prefix, 'c'),
      attrs: [{ name: 'r', value: reference }],
      children: [],
      selfClosing: true,
    }
    insertCell(row, cell, columnIndex)
    index.cells.set(reference.toUpperCase(), cell)
  }
  const style = styleOfCell(index, fallbackRowIndex, styleColumnIndex, rowIndex)
  if (style !== undefined) setAttr(cell, 's', style)
  applyCellValue(cell, value, qnamePrefix(cell.name) || index.prefix)
}

function colDefinitionFor(index, columnIndex) {
  const colsEl = firstByLocal(index.doc.root, 'cols')
  if (!colsEl) return null
  for (const col of childrenByLocal(colsEl, 'col')) {
    const min = Number.parseInt(getAttr(col, 'min') ?? '', 10)
    const max = Number.parseInt(getAttr(col, 'max') ?? '', 10)
    if (Number.isInteger(min) && Number.isInteger(max) && min <= columnIndex && columnIndex <= max) {
      return col
    }
  }
  return null
}

function ensureColDefinition(index, columnIndex, styleColumnIndex) {
  const source = colDefinitionFor(index, styleColumnIndex) ?? colDefinitionFor(index, styleColumnIndex - 1)
  if (!source) return false
  let colsEl = firstByLocal(index.doc.root, 'cols')
  if (!colsEl) {
    colsEl = {
      type: 'elem',
      name: q(index.prefix, 'cols'),
      attrs: [],
      children: [],
      selfClosing: true,
    }
    const children = index.doc.root.children
    const sheetData = firstByLocal(index.doc.root, 'sheetData')
    const at = children.indexOf(sheetData)
    if (at >= 0) children.splice(at, 0, colsEl)
    else children.unshift(colsEl)
  }
  colsEl.selfClosing = false
  const col = {
    type: 'elem',
    name: source.name,
    attrs: [
      { name: 'min', value: String(columnIndex) },
      { name: 'max', value: String(columnIndex) },
    ],
    children: [],
    selfClosing: true,
  }
  for (const name of COL_STYLE_ATTRS) {
    const value = getAttr(source, name)
    if (value !== undefined) col.attrs.push({ name, value })
  }
  let inserted = false
  const elems = colsEl.children
  for (let i = 0; i < elems.length; i++) {
    const child = elems[i]
    if (child.type !== 'elem' || localName(child.name) !== 'col') continue
    const min = Number.parseInt(getAttr(child, 'min') ?? '', 10)
    if (Number.isInteger(min) && min > columnIndex) {
      elems.splice(i, 0, col)
      inserted = true
      break
    }
  }
  if (!inserted) elems.push(col)
  return true
}

function updateDimension(root, maxRow, maxColumn) {
  const dimension = firstByLocal(root, 'dimension')
  if (!dimension) return
  const ref = getAttr(dimension, 'ref')
  if (!ref) return
  const [start, end] = ref.split(':')
  const to = parseA1(end ?? start)
  setAttr(dimension, 'ref', `${start}:${formatA1(Math.max(to.row, maxRow), Math.max(to.column, maxColumn))}`)
}

function applySheetColumns(index, columns) {
  let maxColumn = 0
  let maxRow = 0
  for (const col of columns) {
    ensureColDefinition(index, col.columnIndex, col.styleColumnIndex)
    for (const cell of col.cells) {
      writeCell(index, cell.rowIndex, col.columnIndex, cell.value, col.styleColumnIndex, cell.styleRowIndex)
      maxRow = Math.max(maxRow, cell.rowIndex)
    }
    maxColumn = Math.max(maxColumn, col.columnIndex)
  }
  return { maxRow, maxColumn }
}

function applySheetRows(index, rows) {
  let maxColumn = 0
  let maxRow = 0
  for (const row of rows) {
    const element = getOrCreateRow(index.sheetData, index.rows, row.rowIndex, index.prefix)
    copyRowStyle(index, element, row.styleRowIndex)
    for (const cell of row.cells) {
      writeCell(index, row.rowIndex, cell.columnIndex, cell.value, cell.styleColumnIndex, row.styleRowIndex)
      maxColumn = Math.max(maxColumn, cell.columnIndex)
    }
    maxRow = Math.max(maxRow, row.rowIndex)
  }
  return { maxRow, maxColumn }
}

function rewrittenParts(zip, patchesByPart, appendsByPart) {
  const parts = new Map()
  const touches = new Set([...patchesByPart.keys(), ...appendsByPart.keys()])
  for (const partName of touches) {
    const entry = zip.byName.get(partName)
    if (!entry) throw new Error(`LOCAL is missing worksheet part: ${partName}`)
    const doc = parseXml(entry.uncompressed.toString('utf8'))
    const index = indexSheet(doc)
    for (const patch of patchesByPart.get(partName) ?? []) {
      if (displayText(patch.from) === displayText(patch.to)) continue
      const reference = formatA1(patch.row, patch.column)
      if (!index.cells.get(reference.toUpperCase()) && isBlank(patch.to)) continue
      writeCell(index, patch.row, patch.column, patch.to, patch.column, patch.row)
    }
    const appended = appendsByPart.get(partName) ?? { columns: [], rows: [] }
    let extent = { maxRow: 0, maxColumn: 0 }
    if (appended.columns.length) {
      extent = applySheetColumns(index, appended.columns)
    }
    if (appended.rows.length) {
      const rowExtent = applySheetRows(index, appended.rows)
      extent = {
        maxRow: Math.max(extent.maxRow, rowExtent.maxRow),
        maxColumn: Math.max(extent.maxColumn, rowExtent.maxColumn),
      }
    }
    if (extent.maxRow || extent.maxColumn) updateDimension(doc.root, extent.maxRow, extent.maxColumn)
    parts.set(partName, Buffer.from(serializeDocument(doc), 'utf8'))
  }
  return parts
}

function groupBy(list, keyOf) {
  const map = new Map()
  for (const item of list) {
    const key = keyOf(item)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(item)
  }
  return map
}

export function applyMerge(localBuffer, options = {}) {
  const patches = options.patches ?? []
  const appends = options.appends ?? []
  const zip = readZip(localBuffer)
  const patchesByPart = groupBy(patches, (patch) => patch.partName)
  const appendsByPart = new Map()
  for (const sheet of appends) {
    if (!sheet.columns.length && !sheet.rows.length) continue
    appendsByPart.set(sheet.partName, { columns: sheet.columns, rows: sheet.rows })
  }
  const parts = rewrittenParts(zip, patchesByPart, appendsByPart)
  const entries = zip.entries.map((entry) => {
    if (parts.has(entry.name)) return { name: entry.name, uncompressed: parts.get(entry.name) }
    return entry
  })
  return writeZip(entries)
}

export function overlayWorkbook(localBuffer, patches) {
  return applyMerge(localBuffer, { patches })
}

export function expectedCells(patches, appends) {
  const map = new Map()
  for (const patch of patches) {
    map.set(`${patch.sheet}\t${formatA1(patch.row, patch.column)}`, displayText(patch.to))
  }
  for (const sheet of appends ?? []) {
    for (const col of sheet.columns) {
      for (const cell of col.cells) {
        map.set(`${sheet.sheet}\t${formatA1(cell.rowIndex, col.columnIndex)}`, displayText(cell.value))
      }
    }
    for (const row of sheet.rows) {
      for (const cell of row.cells) {
        map.set(`${sheet.sheet}\t${formatA1(row.rowIndex, cell.columnIndex)}`, displayText(cell.value))
      }
    }
  }
  return map
}

export function verifyMerge(localBuffer, mergedBuffer, expected) {
  const before = loadWorkbookFromBuffer(localBuffer, 'local')
  const after = loadWorkbookFromBuffer(mergedBuffer, 'merged')
  const problems = []
  const beforeSheets = new Set(before.sheetsByName.keys())
  for (const sheet of after.sheets) {
    if (!beforeSheets.has(sheet.name)) problems.push(`unexpected sheet ${sheet.name}`)
  }
  for (const sheet of before.sheets) {
    const merged = after.sheetsByName.get(sheet.name)
    if (!merged) {
      problems.push(`missing sheet ${sheet.name}`)
      continue
    }
    const references = new Set([...sheet.cells.keys(), ...merged.cells.keys()])
    for (const reference of references) {
      const key = `${sheet.name}\t${reference}`
      const want = expected.has(key) ? expected.get(key) : displayText(sheet.cells.get(reference))
      const got = displayText(merged.cells.get(reference))
      if (want !== got) problems.push(`${key}: expected ${JSON.stringify(want)} got ${JSON.stringify(got)}`)
      if (problems.length > 20) break
    }
    if (problems.length > 20) break
  }
  if (problems.length) {
    throw new Error(`Merge self-check failed:\n  ${problems.slice(0, 20).join('\n  ')}`)
  }
  return true
}
