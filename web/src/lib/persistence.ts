import type { BillDocument } from '../types'

const KEY = 'light-bill:draft:v1'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasStrings(value: Record<string, unknown>, keys: string[]) {
  return keys.every(key => typeof value[key] === 'string')
}

function hasOptionalStrings(value: Record<string, unknown>, keys: string[]) {
  return keys.every(key => value[key] === undefined || typeof value[key] === 'string')
}

function isRowCharge(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && hasStrings(value, ['id', 'description', 'amount'])
}

function isRow(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ['id', 'label', 'newReading', 'oldReading'])
    && hasOptionalStrings(value, ['amountPaid'])
    && (value.paymentStatus === undefined || (typeof value.paymentStatus === 'string'
      && ['unpaid', 'paid', 'partial'].includes(value.paymentStatus)))
    && Array.isArray(value.rowSpecificCharges)
    && value.rowSpecificCharges.every(isRowCharge)
}

function isCharge(value: unknown) {
  return isRowCharge(value)
    && typeof value.applicationMode === 'string'
    && ['per_unit', 'shared_equal', 'single_unit', 'shared_consumption'].includes(value.applicationMode)
    && hasOptionalStrings(value, ['targetRowId'])
    && (value.includedRowIds === undefined || (Array.isArray(value.includedRowIds)
      && value.includedRowIds.every(id => typeof id === 'string')))
    && (value.allocationWeights === undefined || (isRecord(value.allocationWeights)
      && Object.values(value.allocationWeights).every(weight => typeof weight === 'string')))
}

function hasUniqueIds(items: { id: string }[]) {
  return items.every(({ id }) => id && id !== '__proto__')
    && new Set(items.map(({ id }) => id)).size === items.length
}

export function isBillDocument(value: unknown): value is BillDocument {
  return isRecord(value) && value.version === 1
    && value.currency === 'NGN' && value.currencySymbol === '₦'
    && hasStrings(value, ['id', 'title', 'ratePerKwh', 'createdAt'])
    && hasOptionalStrings(value, ['billingPeriod', 'notes'])
    && typeof value.updatedAt === 'string' && Number.isFinite(Date.parse(value.updatedAt))
    && (value.roundingPolicy === 'minor_unit' || value.roundingPolicy === 'nearest_100')
    && Array.isArray(value.rows) && value.rows.length > 0 && value.rows.every(isRow) && hasUniqueIds(value.rows)
    && Array.isArray(value.charges) && value.charges.every(isCharge) && hasUniqueIds(value.charges)
}

export function saveDraft(document: BillDocument) {
  const updatedAt = new Date().toISOString()
  localStorage.setItem(KEY, JSON.stringify({ ...document, updatedAt }))
  return updatedAt
}

export function loadDraft(): BillDocument | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return isBillDocument(value) ? value : null
  } catch {
    return null
  }
}

export function clearDraft() {
  localStorage.removeItem(KEY)
}

const HISTORY_KEY = 'light-bill:history:v1'

export function loadHistory(): BillDocument[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter(isBillDocument) : []
  } catch {
    return []
  }
}

export function archiveBill(document: BillDocument) {
  const history = [
    { ...document, updatedAt: new Date().toISOString() },
    ...loadHistory().filter(entry => entry.id !== document.id),
  ]
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history))
  return history
}

export function deleteArchivedBill(id: string) {
  const history = loadHistory().filter(entry => entry.id !== id)
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history))
  return history
}
