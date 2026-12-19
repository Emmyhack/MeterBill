import type { BillDocument, BillRow, Charge, ChargeMode, RoundingPolicy } from '../types'
import { emptyRow, makeId, newDocument } from './document'
import { isBillDocument } from './persistence'

/**
 * On-device importer: turns pasted text or an uploaded text/CSV/JSON file into
 * bill details. Nothing is sent anywhere; parsing is heuristic and every result
 * is shown to the user before it is applied.
 */

export interface ImportedUnit { label: string; newReading?: string; oldReading?: string; amountPaid?: string }
export interface ImportedCharge { description: string; amount: string; applicationMode: ChargeMode; targetLabels: string[] }
export interface ImportResult {
  title?: string
  billingPeriod?: string
  ratePerKwh?: string
  roundingPolicy?: RoundingPolicy
  units: ImportedUnit[]
  charges: ImportedCharge[]
  /** A complete bill file (JSON) that can be opened as-is. */
  document?: BillDocument
  warnings: string[]
  ignored: string[]
}

export const IMPORT_MAX_BYTES = 1_000_000
export const IMPORT_ACCEPT = '.txt,.csv,.tsv,.json,.md,text/plain,text/csv,application/json'

const NUMBER = String.raw`(?:₦|NGN\s?|N(?=\d))?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)`
const monthNames = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`

const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()
const cleanNumber = (raw: string) => raw.replace(/,/g, '')
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const tidyLabel = (text: string) => text.replace(/^[\s\-–—•*#|:,;=.]+|[\s\-–—•*#|:,;=]+$/g, '').replace(/\s+/g, ' ').trim()

function findPeriod(text: string): string | undefined {
  const named = new RegExp(String.raw`\b${MONTH}\.?,?\s+(\d{4})\b`, 'i').exec(text)
  if (named) {
    const month = monthNames.findIndex(name => name.startsWith(named[1]!.toLowerCase().slice(0, 3)))
    return `${monthNames[month]![0]!.toUpperCase()}${monthNames[month]!.slice(1)} ${named[2]}`
  }
  const numeric = /\b(\d{4})-(0[1-9]|1[0-2])\b/.exec(text)
  return numeric ? `${numeric[1]}-${numeric[2]}` : undefined
}

function firstNumber(text: string): string | undefined {
  const match = new RegExp(NUMBER, 'i').exec(text)
  return match ? cleanNumber(match[1]!) : undefined
}

/** Quote-aware split of a delimited line. */
function splitCells(line: string, delimiter: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { cell += '"'; i++ } else quoted = !quoted
    } else if (!quoted && (delimiter === ', ' ? char === ',' && /\s/.test(line[i + 1] ?? '') : char === delimiter)) {
      cells.push(cell); cell = ''
    } else cell += char
  }
  cells.push(cell)
  const trimmed = cells.map(value => value.trim())
  // Markdown tables start and end with a pipe.
  if (delimiter === '|') return trimmed.filter((value, index) => value || (index > 0 && index < trimmed.length - 1))
  return trimmed
}

function lineDelimiter(line: string, preferred?: string): string | undefined {
  if (preferred && line.includes(preferred)) return preferred
  if (line.includes('\t')) return '\t'
  if ((line.match(/\|/g) ?? []).length >= 2) return '|'
  if ((line.match(/;/g) ?? []).length >= 1 && !/^\s*[a-z ]+:/i.test(line)) return ';'
  const commas = (line.match(/,/g) ?? []).length
  const groupingOnly = commas > 0 && line.replace(/\d{1,3}(?:,\d{3})+(?!\d)/g, '').indexOf(',') === -1
  // "Shop 1, new 18.4, paid 1,500": comma-space separates, bare commas group thousands.
  if (/,\s/.test(line)) return ', '
  if (commas >= 2 && !groupingOnly) return ','
  return undefined
}

type Column = 'label' | 'new' | 'old' | 'paid' | 'skip'

function headerColumn(cell: string): Column | undefined {
  const text = normalize(cell)
  if (!text) return undefined
  if (/(paid|payment|deposit)/.test(text)) return 'paid'
  if (/(used|consumption|usage|total|energy|cost|amount|due|balance|extra|kwh used)/.test(text)) return 'skip'
  if (/(old|previous|prev|last|opening|start)/.test(text)) return 'old'
  if (/(new|current|present|this month|closing|end|reading)/.test(text)) return 'new'
  if (/(unit|name|tenant|room|shop|flat|apartment|label|occupant|meter|house)/.test(text)) return 'label'
  return undefined
}

function detectHeader(cells: string[]): Column[] | undefined {
  if (cells.length < 2 || cells.some(cell => new RegExp(`^${NUMBER}$`, 'i').test(cell))) return undefined
  const columns = cells.map(cell => headerColumn(cell) ?? 'skip')
  if (!columns.includes('label') && columns[0] === 'skip') columns[0] = 'label'
  return columns.includes('label') && (columns.includes('new') || columns.includes('old') || columns.includes('paid')) ? columns : undefined
}

const SETTING_PATTERNS = {
  title: /^\s*(?:bill\s+)?title\s*[:=\-–]\s*(.+)$/i,
  period: /^\s*(?:billing\s+)?(?:period|month)\s*[:=\-–]\s*(.+)$/i,
  rate: /\b(rate|tariff|cost\s+per\s+(?:unit|kwh)|price\s+per\s+(?:unit|kwh)|unit\s+(?:price|cost|rate)|per\s*kwh|\/\s*kwh)\b/i,
  rounding: /\bround(?:ing|ed)?\b/i,
}
const SKIP_LINE = /^\s*(grand\s+)?(total|sum|subtotal|outstanding|balance|summary)\b/i
const CHARGE_PREFIX = /^\s*(?:extra\s+)?(?:charges?|extras?|fees?|levy|levies)\s*[:=\-–]\s*/i
const CHARGE_WORDS = /\b(charge|fee|levy|diesel|fuel|security|service|maintenance|repair|waste|water|cleaning|generator|gen)\b/i
const READING_WORDS = /\b(new|old|current|present|previous|prev|reading|paid|kwh)\b/i

interface Context { knownLabels: string[]; columns?: Column[]; delimiter?: string; result: ImportResult }

function addUnit(context: Context, unit: ImportedUnit) {
  const label = tidyLabel(unit.label)
  if (!label) return false
  const existing = context.result.units.find(item => normalize(item.label) === normalize(label))
  if (existing) Object.assign(existing, Object.fromEntries(Object.entries(unit).filter(([key, value]) => key !== 'label' && value !== undefined)))
  else context.result.units.push({ ...unit, label })
  if (!context.knownLabels.some(known => normalize(known) === normalize(label))) context.knownLabels.push(label)
  return true
}

function parseSetting(line: string, context: Context, isFirst: boolean): boolean {
  const { result } = context
  const title = SETTING_PATTERNS.title.exec(line)
  if (title) { result.title = title[1]!.trim(); result.billingPeriod ??= findPeriod(title[1]!); return true }
  const period = SETTING_PATTERNS.period.exec(line)
  if (period) { result.billingPeriod = findPeriod(period[1]!) ?? period[1]!.trim(); return true }
  if (SETTING_PATTERNS.rounding.test(line) && !/\d+\.\d/.test(line)) {
    if (/(100|hundred)/i.test(line)) result.roundingPolicy = 'nearest_100'
    else if (/(kobo|exact|none|off|no)/i.test(line)) result.roundingPolicy = 'minor_unit'
    else return false
    return true
  }
  if (SETTING_PATTERNS.rate.test(line) && !CHARGE_PREFIX.test(line)) {
    const rate = firstNumber(line.replace(/\bkwh\b/gi, ''))
    if (rate) { result.ratePerKwh = rate; return true }
  }
  // A heading such as "November 2026 Electricity Bill" or just "November 2026".
  const found = findPeriod(line)
  const withoutPeriod = line.replace(new RegExp(String.raw`\b${MONTH}\.?,?\s+\d{4}\b|\b\d{4}-\d{2}\b`, 'i'), '')
  if (found && !new RegExp(NUMBER).test(withoutPeriod)) {
    result.billingPeriod ??= found
    if (isFirst && /[a-z]/i.test(withoutPeriod.replace(/[^a-z]/gi, ''))) result.title ??= line.trim()
    return true
  }
  return false
}

function matchTargets(phrase: string, knownLabels: string[]): string[] {
  const parts = phrase.split(/\s*(?:,|&|\band\b|\/|\+)\s*/i).map(tidyLabel).filter(Boolean)
  return parts.map(part => knownLabels.find(label => normalize(label) === normalize(part)) ?? part)
}

function parseCharge(line: string, context: Context): boolean {
  const prefixed = CHARGE_PREFIX.test(line)
  let text = line.replace(CHARGE_PREFIX, '')
  const withoutLabels = context.knownLabels.reduce((value, label) => value.replace(new RegExp(escapeRegExp(label), 'gi'), ' '), text)
  if (!prefixed && (!CHARGE_WORDS.test(withoutLabels) || READING_WORDS.test(withoutLabels))) return false
  let mode: ChargeMode = 'shared_equal'
  let explicitMode = false
  const modes: [RegExp, ChargeMode][] = [
    [/\b(?:by|per|according\s+to)\s+(?:consumption|usage|units?\s+used|kwh\s+used)\b|\bproportional(?:ly)?\b/i, 'shared_consumption'],
    [/\b(?:per|each|every)\s+(?:unit|room|shop|flat|tenant|person)\b|\beach\b/i, 'per_unit'],
    [/\b(?:shared|split)(?:\s+equally)?\b|\bequally\b/i, 'shared_equal'],
  ]
  for (const [pattern, value] of modes) {
    if (pattern.test(text)) { mode = value; explicitMode = true; text = text.replace(pattern, ' '); break }
  }
  text = text.replace(/\b(?:shared|split|equally)\b/gi, ' ')
  let targetLabels: string[] = []
  const target = /\b(?:for|to|only|on|billed\s+to)\s+(.+)$/i.exec(text)
  if (target) {
    const before = text.slice(0, target.index)
    let phrase = target[1]!
    let trailingAmount = ''
    // "Repair for Shop 1 2000": the amount follows the unit name.
    if (!new RegExp(NUMBER).test(before)) {
      const trailing = new RegExp(String.raw`\s${NUMBER}\s*$`, 'i').exec(phrase)
      if (trailing) { trailingAmount = trailing[0]; phrase = phrase.slice(0, trailing.index) }
    }
    const known = new Set(context.knownLabels.map(normalize))
    const labels = matchTargets(phrase, context.knownLabels)
    if (labels.length && labels.every(label => known.has(normalize(label)))) {
      targetLabels = labels
      text = `${before} ${trailingAmount}`
      if (labels.length === 1 && !explicitMode) mode = 'single_unit'
    }
  }
  const amountMatch = new RegExp(NUMBER, 'i').exec(text)
  if (!amountMatch) return false
  const description = tidyLabel(text.slice(0, amountMatch.index) + ' ' + text.slice(amountMatch.index + amountMatch[0].length))
    .replace(/\s*\(\s*\)\s*/g, ' ').trim()
  context.result.charges.push({ description: description || 'Extra charge', amount: cleanNumber(amountMatch[1]!), applicationMode: mode, targetLabels })
  return true
}

/** Pull "new 18.4", "old 11.9", "paid 5000" and leftover plain numbers out of the text after a label. */
function readValues(label: string, rest: string, context: Context): ImportedUnit {
  const unit: ImportedUnit = { label }
  let text = ` ${rest} `
  const take = (pattern: RegExp) => {
    const match = pattern.exec(text)
    if (!match) return undefined
    text = text.slice(0, match.index) + ' ' + text.slice(match.index + match[0].length)
    return cleanNumber(match[1]!)
  }
  const gap = String.raw`(?:\s*reading)?\s*[:=\-–]?\s*`
  unit.amountPaid = take(new RegExp(String.raw`\b(?:paid|payment|deposit(?:ed)?)${gap}${NUMBER}`, 'i'))
  unit.oldReading = take(new RegExp(String.raw`\b(?:old|previous|prev|last|opening)${gap}${NUMBER}`, 'i'))
  unit.newReading = take(new RegExp(String.raw`\b(?:new|current|present|curr|closing|now)${gap}${NUMBER}`, 'i'))
  const plain = [...text.replace(/\bkwh\b/gi, ' ').matchAll(new RegExp(NUMBER, 'gi'))].map(match => cleanNumber(match[1]!))
  if (unit.newReading === undefined && plain.length) unit.newReading = plain.shift()
  if (unit.oldReading === undefined && plain.length) unit.oldReading = plain.shift()
  if (unit.amountPaid === undefined && plain.length) unit.amountPaid = plain.shift()
  const keyworded = /\b(new|old|current|present|previous|prev|last|opening|closing)\b/i.test(rest)
  if (!keyworded && unit.newReading && unit.oldReading && Number(unit.newReading) < Number(unit.oldReading)) {
    [unit.newReading, unit.oldReading] = [unit.oldReading, unit.newReading]
    context.result.warnings.push(`${label}: the first reading was smaller, so it was used as the old reading.`)
  }
  for (const key of ['newReading', 'oldReading', 'amountPaid'] as const) if (unit[key] === undefined) delete unit[key]
  return unit
}

function splitLabel(line: string, context: Context): [string, string] | undefined {
  const lower = normalize(line)
  const known = [...context.knownLabels].sort((a, b) => b.length - a.length)
    .find(label => new RegExp(`^${escapeRegExp(normalize(label))}(?![a-z0-9])`).test(lower))
  if (known) return [known, line.trim().slice(known.length)]
  const separated = /^\s*([^:=]+?)\s*(?::|=|\s[-–—]\s)\s*(.*)$/.exec(line)
  if (separated && /[a-z]/i.test(separated[1]!) && new RegExp(NUMBER).test(separated[2]!)) return [separated[1]!, separated[2]!]
  const numbers = [...line.matchAll(new RegExp(NUMBER, 'gi'))]
  if (!numbers.length) return undefined
  let cut = numbers[0]!
  // "Shop 1 18.4 11.9": a short whole number right after a word belongs to the name.
  const leading = line.slice(0, cut.index).trim()
  if (numbers.length >= 3 && /^\d{1,3}$/.test(cut[0]) && /^[a-z][a-z .'-]*$/i.test(leading)) cut = numbers[1]!
  const label = line.slice(0, cut.index)
  return /[a-z]/i.test(label) ? [label, line.slice(cut.index)] : undefined
}

function parseTableRow(cells: string[], context: Context): boolean {
  const columns = context.columns!
  const unit: ImportedUnit = { label: '' }
  cells.forEach((cell, index) => {
    const column = columns[index]
    if (!column || column === 'skip' || !cell) return
    if (column === 'label') unit.label = cell
    else {
      const value = firstNumber(cell)
      if (value === undefined) return
      if (column === 'new') unit.newReading = value
      else if (column === 'old') unit.oldReading = value
      else unit.amountPaid = value
    }
  })
  return addUnit(context, unit)
}

function parseJson(text: string, context: Context): boolean {
  let value: unknown
  try { value = JSON.parse(text) } catch { return false }
  const { result } = context
  if (isBillDocument(value)) { result.document = value; return true }
  const record = (item: unknown): Record<string, unknown> => (typeof item === 'object' && item !== null && !Array.isArray(item) ? item as Record<string, unknown> : {})
  const pick = (item: Record<string, unknown>, keys: string[]) => {
    const key = Object.keys(item).find(name => keys.includes(name.toLowerCase().replace(/[\s_-]/g, '')))
    const found = key === undefined ? undefined : item[key]
    return typeof found === 'number' ? String(found) : typeof found === 'string' ? found.trim() : undefined
  }
  const root = Array.isArray(value) ? { units: value } : record(value)
  if (!Object.keys(root).length) return false
  const title = pick(root, ['title', 'billtitle', 'name'])
  if (title) result.title = title
  const period = pick(root, ['billingperiod', 'period', 'month'])
  if (period) result.billingPeriod = findPeriod(period) ?? period
  const rate = pick(root, ['rateperkwh', 'rate', 'tariff', 'costperunit', 'priceperkwh', 'unitprice'])
  if (rate) result.ratePerKwh = firstNumber(rate) ?? rate
  const rounding = pick(root, ['roundingpolicy', 'rounding'])
  if (rounding) result.roundingPolicy = /100|hundred/.test(rounding) ? 'nearest_100' : 'minor_unit'
  const listKey = Object.keys(root).find(key => ['units', 'rows', 'readings', 'tenants', 'meters'].includes(key.toLowerCase()))
  const list = listKey ? root[listKey] : undefined
  if (Array.isArray(list)) for (const item of list) {
    const entry = record(item)
    const unit: ImportedUnit = { label: pick(entry, ['label', 'name', 'unit', 'tenant', 'room', 'shop', 'flat']) ?? '' }
    const newReading = pick(entry, ['newreading', 'new', 'current', 'currentreading', 'present', 'presentreading', 'reading'])
    const oldReading = pick(entry, ['oldreading', 'old', 'previous', 'previousreading', 'prev', 'last', 'lastreading'])
    const amountPaid = pick(entry, ['amountpaid', 'paid', 'payment'])
    if (newReading) unit.newReading = firstNumber(newReading) ?? newReading
    if (oldReading) unit.oldReading = firstNumber(oldReading) ?? oldReading
    if (amountPaid) unit.amountPaid = firstNumber(amountPaid) ?? amountPaid
    if (!addUnit(context, unit)) result.warnings.push('Skipped a unit with no name in the JSON file.')
  }
  const charges = Object.keys(root).find(key => ['charges', 'extras', 'fees'].includes(key.toLowerCase()))
  if (charges && Array.isArray(root[charges])) for (const item of root[charges] as unknown[]) {
    const entry = record(item)
    const amount = pick(entry, ['amount', 'value', 'cost'])
    if (!amount) continue
    const modeText = (pick(entry, ['applicationmode', 'mode', 'allocation', 'split']) ?? '').toLowerCase()
    const target = pick(entry, ['target', 'targetunit', 'unit', 'for'])
    const mode: ChargeMode = /consumption|usage/.test(modeText) ? 'shared_consumption'
      : /per_?unit|each/.test(modeText) ? 'per_unit'
        : /single/.test(modeText) || (target && !modeText) ? 'single_unit' : 'shared_equal'
    result.charges.push({ description: pick(entry, ['description', 'name', 'label']) ?? 'Extra charge', amount: firstNumber(amount) ?? amount,
      applicationMode: mode, targetLabels: target ? matchTargets(target, context.knownLabels) : [] })
  }
  return true
}

export function parseImport(text: string, knownLabels: string[] = [], filename = ''): ImportResult {
  const result: ImportResult = { units: [], charges: [], warnings: [], ignored: [] }
  const context: Context = { knownLabels: [...knownLabels], result }
  const source = text.replace(/^\uFEFF/, '').trim()
  if (!source) return result
  if (/\.json$/i.test(filename) || /^[[{]/.test(source)) {
    if (parseJson(source, context)) return result
    if (/\.json$/i.test(filename)) { result.warnings.push('This JSON file could not be read.'); return result }
  }
  const preferred = /\.tsv$/i.test(filename) ? '\t' : /\.csv$/i.test(filename) ? ',' : undefined
  let first = true
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || /^[\s|:\-–—=+*_#]+$/.test(line)) continue
    const isFirst = first
    first = false
    const delimiter = lineDelimiter(line, context.delimiter ?? preferred)
    if (delimiter) {
      const cells = splitCells(line, delimiter)
      const header = detectHeader(cells)
      if (header) { context.columns = header; context.delimiter = delimiter; continue }
      if (context.columns && delimiter === context.delimiter) {
        if (SKIP_LINE.test(cells[0] ?? '')) { result.ignored.push(line); continue }
        if (parseTableRow(cells, context)) continue
      }
    }
    if (SKIP_LINE.test(line)) { result.ignored.push(line); continue }
    if (parseSetting(line, context, isFirst)) continue
    if (parseCharge(line, context)) continue
    const flat = delimiter ? splitCells(line, delimiter).map(cell => cell.replace(/(\d),(\d{3})(?!\d)/g, '$1$2')).join(' ') : line
    const parts = splitLabel(flat, context)
    if (parts) {
      const unit = readValues(tidyLabel(parts[0]), parts[1], context)
      if ((unit.newReading || unit.oldReading || unit.amountPaid) && addUnit(context, unit)) continue
    }
    result.ignored.push(line)
  }
  if (!result.ratePerKwh && !result.units.length && !result.charges.length && !result.title && !result.billingPeriod) {
    result.warnings.push('No bill details were recognised. Try one unit per line, such as "Shop 1: new 18.4, old 11.9".')
  }
  return result
}

export function hasImportData(result: ImportResult) {
  return Boolean(result.document || result.title || result.billingPeriod || result.ratePerKwh || result.roundingPolicy
    || result.units.length || result.charges.length)
}

/**
 * merge: update matching units by name, add new ones, keep everything else.
 * replace: start a fresh bill made only of the imported units (rate and rounding
 * carry over from the current bill when the import does not set them).
 */
export function applyImport(current: BillDocument, imported: ImportResult, mode: 'merge' | 'replace'): { document: BillDocument; warnings: string[] } {
  const now = new Date().toISOString()
  const warnings: string[] = []
  if (imported.document) return { document: { ...imported.document, id: makeId(), updatedAt: now }, warnings }
  const base: BillDocument = mode === 'replace'
    ? { ...newDocument(), ratePerKwh: current.ratePerKwh, roundingPolicy: current.roundingPolicy, rows: [] }
    : { ...current, rows: [...current.rows], charges: [...current.charges] }
  if (imported.ratePerKwh) base.ratePerKwh = imported.ratePerKwh
  if (imported.roundingPolicy) base.roundingPolicy = imported.roundingPolicy
  if (imported.billingPeriod) {
    const autoTitle = mode === 'replace' || !base.title.trim() || /electricity bill$/i.test(base.title.trim())
    base.billingPeriod = imported.billingPeriod
    if (!imported.title && autoTitle) base.title = `${imported.billingPeriod} Electricity Bill`
  }
  if (imported.title) base.title = imported.title
  for (const unit of imported.units) {
    const index = base.rows.findIndex(row => normalize(row.label) === normalize(unit.label))
    const values: Partial<BillRow> = {}
    if (unit.newReading !== undefined) values.newReading = unit.newReading
    if (unit.oldReading !== undefined) values.oldReading = unit.oldReading
    if (unit.amountPaid !== undefined) values.amountPaid = unit.amountPaid
    if (index >= 0) base.rows[index] = { ...base.rows[index]!, ...values }
    else base.rows.push({ ...emptyRow(unit.label), ...values })
  }
  if (!base.rows.length) base.rows = current.rows.map(row => ({ ...emptyRow(row.label), oldReading: row.oldReading }))
  for (const item of imported.charges) {
    const ids = item.targetLabels.map(label => base.rows.find(row => normalize(row.label) === normalize(label))?.id)
    const missing = item.targetLabels.filter((_, index) => !ids[index])
    if (missing.length) warnings.push(`${item.description}: no unit named ${missing.join(', ')}, so it was applied to all units.`)
    const found = ids.filter((id): id is string => Boolean(id))
    const charge: Charge = { id: makeId(), description: item.description, amount: item.amount, applicationMode: item.applicationMode }
    if (charge.applicationMode === 'single_unit') {
      if (found.length === 1) charge.targetRowId = found[0]
      else charge.applicationMode = 'shared_equal'
    } else if (found.length && !missing.length) charge.includedRowIds = found
    base.charges.push(charge)
  }
  base.updatedAt = now
  return { document: base, warnings }
}
