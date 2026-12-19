import { Analytics } from '@vercel/analytics/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { BillDocument, Charge, ChargeMode } from './types'
import { calculateBill } from './lib/calculations'
import { formatMinor, parseDecimal } from './lib/decimal'
import { emptyRow, makeId, newDocument, nextMonthDocument, sampleDocument } from './lib/document'
import { archiveBill, clearDraft, deleteArchivedBill, loadDraft, loadHistory, saveDraft } from './lib/persistence'
import { downloadPng, exportFilename } from './lib/exportPng'
import { ExportBill } from './components/ExportBill'
import { ImportPanel } from './components/ImportPanel'

const modeNames: Record<ChargeMode, string> = { per_unit: 'Per unit', shared_equal: 'Shared equally', single_unit: 'Single unit', shared_consumption: 'By consumption' }
const modeHelp: Record<ChargeMode, string> = { per_unit: 'The amount is added separately to every included unit.', shared_equal: 'One total amount is split equally across the included units.', single_unit: 'The whole amount is billed to one selected unit.', shared_consumption: 'One total is split in proportion to electricity used.' }

export default function App() {
  const [history, setHistory] = useState(loadHistory)
  const [initialDraft] = useState(loadDraft)
  const [document, setDocument] = useState<BillDocument>(() => initialDraft ?? newDocument())
  const [lastSavedAt, setLastSavedAt] = useState(initialDraft?.updatedAt ?? '')
  const [draftError, setDraftError] = useState('')
  const [theme, setTheme] = useState<'light'|'dark'>(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  const [exporting, setExporting] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [notice, setNotice] = useState('Drafts stay only on this device.')
  const exportRef = useRef<HTMLDivElement>(null)
  const result = useMemo(() => calculateBill(document), [document])
  const validationErrors = [...new Set(result.errors)]
  document.rows.forEach((row, index) => {
    if (!row.label.trim()) validationErrors.push(`Unit ${index + 1} needs a name`)
  })
  const canShare = validationErrors.length === 0
  const unitIds = document.rows.map(row => row.id)
  const persistDraft = (draft: BillDocument) => {
    try {
      setLastSavedAt(saveDraft(draft))
      setDraftError('')
    } catch {
      setDraftError('Could not save the draft on this device.')
    }
  }
  const openDocument = (bill: BillDocument) => {
    const next = { ...bill, updatedAt: new Date().toISOString() }
    setDocument(next)
    persistDraft(next)
  }
  const update = (change: Partial<BillDocument>) => openDocument({ ...document, ...change })
  const removeDraft = () => {
    if (!confirm('Clear the saved draft from this device?')) return
    try {
      clearDraft()
      setLastSavedAt('')
      setDraftError('')
      setNotice('Saved draft cleared. Current bill remains open.')
    } catch {
      setDraftError('Could not clear the saved draft on this device.')
    }
  }
  useEffect(() => { globalThis.document.documentElement.dataset.theme = theme }, [theme])
  const updateRow = (index: number, field: string, value: string) => update({ rows: document.rows.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value } : row) })
  const moveRow = (index: number, direction: number) => { const target = index + direction; if (target < 0 || target >= document.rows.length) return; const rows = [...document.rows]; [rows[index], rows[target]] = [rows[target]!, rows[index]!]; update({ rows }) }
  const confirmReplace = (kind: 'new'|'sample'|'reset') => { if (!confirm(`${kind === 'sample' ? 'Load sample data' : kind === 'new' ? 'Start a new bill' : 'Reset this bill'}? This replaces the current bill.`)) return; openDocument(kind === 'sample' ? sampleDocument() : newDocument()) }
  const startNextMonth = () => {
    if (!checkShare()) return
    const next = nextMonthDocument(document)
    if (!confirm(`Archive this bill and start ${next.billingPeriod}? Payments and charges will start fresh.`)) return
    try {
      setHistory(archiveBill(document))
    } catch {
      setNotice('Could not archive this bill on this device.')
      return
    }
    openDocument(next)
    setNotice(`Started ${next.billingPeriod}.`)
  }
  const openArchivedBill = (bill: BillDocument) => {
    if (!confirm(`Open ${bill.title || 'this archived bill'}? Your current draft will be saved to history.`)) return
    if (bill.id !== document.id) {
      try {
        setHistory(archiveBill(document))
      } catch {
        setNotice('Could not archive the current draft.')
        return
      }
    }
    openDocument(bill)
    setNotice('Archived bill opened.')
  }
  const removeArchivedBill = (bill: BillDocument) => {
    if (!confirm(`Delete ${bill.title || 'this bill'} from history on this device?`)) return
    try {
      setHistory(deleteArchivedBill(bill.id))
      setNotice('Archived bill deleted.')
    } catch {
      setNotice('Could not delete the archived bill.')
    }
  }
  const addCharge = () => update({ charges: [...document.charges, { id: makeId(), description: 'Service charge', amount: '1000', applicationMode: 'shared_equal' }] })
  const updateCharge = (index: number, change: Partial<Charge>) => update({ charges: document.charges.map((charge, i) => i === index ? { ...charge, ...change } : charge) })
  const checkShare = () => {
    if (!canShare) setNotice('Fix the validation errors before sharing this bill.')
    return canShare
  }
  const doExport = async () => { if (!checkShare() || !exportRef.current) return; setExporting(true); setNotice('Preparing high-resolution image…'); try { await downloadPng(exportRef.current, exportFilename(document.billingPeriod)); setNotice('PNG downloaded.') } catch (error) { setNotice(`Export failed: ${(error as Error).message}`) } finally { setExporting(false) } }
  const copySummary = async () => { if (!checkShare()) return; const text = `${document.title}\nTariff: ₦${document.ratePerKwh}/kWh\nUsage: ${result.totalConsumption} kWh\nTotal: ${formatMinor(result.grandTotalMinor)}\nOutstanding: ${formatMinor(result.balanceMinor)}`; try { await navigator.clipboard.writeText(text); setNotice('Summary copied.') } catch { setNotice('Could not copy the summary to the clipboard.') } }
  const duplicateLabels = new Set(document.rows.filter((row, index, rows) => row.label.trim() && rows.findIndex(other => other.label.trim().toLowerCase() === row.label.trim().toLowerCase()) !== index).map(row => row.label.toLowerCase()))

  return <><header className="app-header"><div><p className="eyebrow">PRIVATE · ON-DEVICE</p><h1>Light Bill Calculator</h1><p>Accurate shared-meter bills, ready to send.</p></div><nav><button className="ghost" onClick={() => confirmReplace('new')}>New Bill</button><button onClick={startNextMonth}>Start next month</button><button aria-expanded={showImport} onClick={() => setShowImport(open => !open)}>Import</button><button className="ghost" onClick={() => confirmReplace('reset')}>Reset</button><button className="icon-button" aria-label="Toggle dark mode" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? '◐' : '○'}</button><button className="primary" onClick={doExport} disabled={exporting}>{exporting ? 'Exporting…' : 'Export Image'}</button></nav></header>
  <main>{showImport && <ImportPanel document={document} onClose={() => setShowImport(false)} onApply={(next, message) => { openDocument(next); setNotice(message); setShowImport(false) }}/>}<section className="panel settings"><div className="section-heading"><div><p className="step">01 · BILL SETTINGS</p><h2>Bill details</h2></div><div><button className="text-button" onClick={() => setShowImport(true)}>Import text or file</button><button className="text-button" onClick={() => confirmReplace('sample')}>Load sample data</button></div></div><div className="form-grid">
    <label>Bill title<input value={document.title} maxLength={100} onChange={e => update({ title: e.target.value })}/></label>
    <label>Billing period<input value={document.billingPeriod} maxLength={50} placeholder="November 2026" onChange={e => update({ billingPeriod: e.target.value })}/></label>
    <label className="rate-field">Cost per Unit (₦/kWh)<input inputMode="decimal" value={document.ratePerKwh} maxLength={19} aria-invalid={result.errors.some(e => e.includes('Cost per unit'))} onChange={e => update({ ratePerKwh: e.target.value })}/><small>Positive number, up to 6 decimals.</small></label>
    <label>Collection rounding<select value={document.roundingPolicy} onChange={e => update({ roundingPolicy: e.target.value as BillDocument['roundingPolicy'] })}><option value="minor_unit">Exact to nearest kobo (default)</option><option value="nearest_100">Round each unit to nearest ₦100</option></select></label>
  </div></section>
  <section className="panel"><div className="section-heading"><div><p className="step">02 · METER READINGS</p><h2>Units and usage</h2></div><button onClick={() => update({ rows: [...document.rows, emptyRow()] })}>+ Add unit</button></div>
    <div className="table-wrap"><table className="readings"><thead><tr><th>Unit</th><th>New reading</th><th>Old reading</th><th>Units used</th><th>Energy cost</th><th>Extras</th><th>Total bill</th><th>Amount paid</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{document.rows.map((row, index) => { const value = result.rows[index]!; let rowError = false; try { rowError = Boolean(row.newReading && row.oldReading && parseDecimal(row.newReading, 'reading').lt(parseDecimal(row.oldReading, 'reading'))) } catch { /* calculation engine reports the detailed validation */ } return <tr key={row.id}>
      <td data-label="Unit"><input aria-label={`Unit ${index + 1} name`} value={row.label} maxLength={60} onChange={e => updateRow(index, 'label', e.target.value)}/>{!row.label.trim() && <small className="error">Name required</small>}{duplicateLabels.has(row.label.toLowerCase()) && <small className="warning">Duplicate name</small>}</td>
      <td data-label="New reading"><input aria-label={`${row.label} new reading`} inputMode="decimal" value={row.newReading} maxLength={19} onChange={e => updateRow(index, 'newReading', e.target.value)}/>{rowError && <small className="error">Must be ≥ old</small>}</td>
      <td data-label="Old reading"><input aria-label={`${row.label} old reading`} inputMode="decimal" value={row.oldReading} maxLength={19} onChange={e => updateRow(index, 'oldReading', e.target.value)}/></td>
      <td data-label="Units used" className="number">{value.consumption}</td><td data-label="Energy" className="number">{formatMinor(value.energyMinor)}</td><td data-label="Extras" className="number">{formatMinor(value.extraMinor)}</td><td data-label="Total" className="number total">{formatMinor(value.totalMinor)}{value.roundingAdjustmentMinor !== 0n && <small>Adj. {formatMinor(value.roundingAdjustmentMinor)}</small>}</td><td data-label="Amount paid"><input aria-label={`${row.label} amount paid`} placeholder="0.00" inputMode="decimal" value={row.amountPaid ?? ''} maxLength={19} onChange={e => updateRow(index, 'amountPaid', e.target.value)}/><small>Due {formatMinor(value.balanceMinor)}</small></td>
      <td className="row-actions"><button aria-label={`Move ${row.label} up`} onClick={() => moveRow(index, -1)}>↑</button><button aria-label={`Move ${row.label} down`} onClick={() => moveRow(index, 1)}>↓</button><button aria-label={`Duplicate ${row.label}`} onClick={() => update({ rows: [...document.rows.slice(0,index+1), { ...row, id: makeId(), label: `${row.label} copy` }, ...document.rows.slice(index+1)] })}>⧉</button><button className="danger" aria-label={`Delete ${row.label}`} disabled={document.rows.length === 1} onClick={() => update({ rows: document.rows.filter((_, i) => i !== index) })}>×</button></td></tr> })}</tbody></table></div>
  </section>
  <section className="panel"><div className="section-heading"><div><p className="step">03 · CUSTOM CHARGES</p><h2>Allocate extra costs</h2></div><button onClick={addCharge}>+ Add charge</button></div>{!document.charges.length && <p className="empty">No custom charges. Energy usage is the only amount billed.</p>}{document.charges.map((charge, index) => { const chargeEffect = Object.values(result.allocations[charge.id] ?? {}).reduce((sum, amount) => sum + amount, 0n); const financialEffect = `Total effect: ${formatMinor(chargeEffect)}`; const included = charge.includedRowIds ?? unitIds; return <div className="charge-card" key={charge.id}><div className="charge-grid">
    <label>Description<input value={charge.description} maxLength={80} onChange={e => updateCharge(index, { description: e.target.value })}/></label><label>Amount (₦)<input inputMode="decimal" value={charge.amount} maxLength={19} onChange={e => updateCharge(index, { amount: e.target.value })}/></label><label>Allocation<select value={charge.applicationMode} onChange={e => updateCharge(index, { applicationMode: e.target.value as ChargeMode, ...(e.target.value === 'single_unit' ? { includedRowIds: undefined } : {}) })}>{Object.entries(modeNames).map(([value,label]) => <option value={value} key={value}>{label}</option>)}</select></label>
    {charge.applicationMode === 'single_unit' && <label>Target unit<select value={charge.targetRowId ?? ''} onChange={e => updateCharge(index, { targetRowId: e.target.value })}><option value="">Choose unit</option>{document.rows.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}</select></label>}<button className="danger remove-charge" onClick={() => update({ charges: document.charges.filter((_, i) => i !== index) })}>Delete</button></div>
    {charge.applicationMode !== 'single_unit' && <fieldset className="charge-units">
      <legend>Units included in {charge.description.trim() || 'this charge'}</legend>
      <button type="button" onClick={() => updateCharge(index, { includedRowIds: undefined })}>Include all units</button>
      <div>{document.rows.map((row, rowIndex) => {
        return <label key={row.id}><input type="checkbox" checked={included.includes(row.id)} onChange={event => {
          const selected = event.target.checked ? [...included, row.id] : included.filter(id => id !== row.id)
          updateCharge(index, { includedRowIds: selected })
        }}/>{row.label.trim() || `Unit ${rowIndex + 1}`}</label>
      })}</div>
    </fieldset>}
    <p className="charge-preview">{modeHelp[charge.applicationMode]} <strong>{financialEffect}</strong></p></div> })}</section>
  <section className="summary"><div><p className="step">04 · SUMMARY</p><h2>Bill overview</h2><p>At ₦{document.ratePerKwh || '—'} per kWh · {document.roundingPolicy === 'minor_unit' ? 'energy subtotal rounded to the nearest kobo and allocated by usage' : 'each unit rounded to nearest ₦100 after extras'}</p></div><dl><div><dt>Total units</dt><dd>{result.totalConsumption} kWh</dd></div><div><dt>Electricity</dt><dd>{formatMinor(result.energySubtotalMinor)}</dd></div><div><dt>Added charges</dt><dd>{formatMinor(result.chargesSubtotalMinor)}</dd></div>{document.roundingPolicy === 'nearest_100' && <div><dt>Rounding adjustment</dt><dd>{formatMinor(result.roundingAdjustmentMinor)}</dd></div>}<div className="grand"><dt>Total payable</dt><dd>{formatMinor(result.grandTotalMinor)}</dd></div><div><dt>Paid</dt><dd>{formatMinor(result.totalPaidMinor)}</dd></div><div><dt>Outstanding</dt><dd>{formatMinor(result.balanceMinor)}</dd></div></dl></section>
  {!canShare && <section className="validation" role="alert"><strong>Please fix these items:</strong><ul>{validationErrors.map(error => <li key={error}>{error}</li>)}</ul></section>}
  <section className="actions"><div><button className="primary" onClick={doExport} disabled={exporting}>Download PNG</button><button onClick={() => { if (checkShare()) print() }}>Print</button><button onClick={copySummary}>Copy summary</button></div><div><button onClick={() => persistDraft(document)}>Save draft</button><button className="danger" onClick={removeDraft}>Clear draft</button></div></section><p className="status" role="status">{notice}</p>
  <p className="status" role="status">{draftError && `${draftError} `}{lastSavedAt && `Last saved locally at ${new Date(lastSavedAt).toLocaleTimeString()}.`}</p>
  <section className="panel">
    <h2>Bill history</h2>
    {history.length === 0 ? <p className="empty">Bills appear here when you start the next month.</p> : <ul className="bill-history">
      {history.map(bill => <li key={bill.id}>
        <div><strong>{bill.title || 'Electricity Bill'}</strong>{bill.billingPeriod && <small>{bill.billingPeriod}</small>}</div>
        <div><button disabled={bill.id === document.id} onClick={() => openArchivedBill(bill)}>Open</button>
          <button className="danger" onClick={() => removeArchivedBill(bill)}>Delete</button></div>
      </li>)}
    </ul>}
  </section>
  </main>{canShare ? <ExportBill document={document} result={result} exportRef={exportRef}/> : <p className="print-validation">Fix the validation errors before printing this bill.</p>}<Analytics /></>
}
