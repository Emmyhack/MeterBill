import { useMemo, useRef, useState } from 'react'
import type { BillDocument, ChargeMode } from '../types'
import { applyImport, hasImportData, IMPORT_ACCEPT, IMPORT_MAX_BYTES, parseImport } from '../lib/importer'

const modeNames: Record<ChargeMode, string> = { per_unit: 'Per unit', shared_equal: 'Shared equally', single_unit: 'Single unit', shared_consumption: 'By consumption' }

const EXAMPLE = `November 2026
Rate: 227.27
Shop 1: new 18.4, old 11.9, paid 1500
Shop 2  632.7  621.8
Service charge 1000 per unit
Diesel 6000 by consumption
Repair 2500 for Shop 2`

interface Props {
  document: BillDocument
  onApply: (document: BillDocument, message: string) => void
  onClose: () => void
}

export function ImportPanel({ document, onApply, onClose }: Props) {
  const [text, setText] = useState('')
  const [filename, setFilename] = useState('')
  const [fileError, setFileError] = useState('')
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const labels = useMemo(() => document.rows.map(row => row.label), [document.rows])
  const result = useMemo(() => parseImport(text, labels, filename), [text, labels, filename])
  const ready = hasImportData(result)
  const existing = new Set(labels.map(label => label.trim().toLowerCase()))

  const readFile = async (file: File) => {
    setFileError('')
    if (/^(image|audio|video)\//.test(file.type) || /\.(pdf|docx?|xlsx?|png|jpe?g|heic|webp)$/i.test(file.name)) {
      setFileError(`${file.name} is not a text file. Open it, copy the text, and paste it here — or save the sheet as CSV.`)
      return
    }
    if (file.size > IMPORT_MAX_BYTES) { setFileError(`${file.name} is larger than 1 MB.`); return }
    try {
      setText(await file.text())
      setFilename(file.name)
    } catch {
      setFileError(`Could not read ${file.name}.`)
    }
  }

  const apply = (mode: 'merge' | 'replace') => {
    if (mode === 'replace' && !confirm('Replace the current bill with the imported details?')) return
    const { document: next, warnings } = applyImport(document, result, mode)
    const summary = result.document ? 'Bill file opened.'
      : `Imported ${result.units.length} unit${result.units.length === 1 ? '' : 's'} and ${result.charges.length} charge${result.charges.length === 1 ? '' : 's'}.`
    onApply(next, [summary, ...warnings].join(' '))
    setText('')
    setFilename('')
  }

  return <section className={`panel import-panel${dragging ? ' dragging' : ''}`} aria-labelledby="import-heading"
    onDragOver={event => { event.preventDefault(); setDragging(true) }}
    onDragLeave={() => setDragging(false)}
    onDrop={event => { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files[0]; if (file) void readFile(file) }}>
    <div className="section-heading">
      <div><p className="step">IMPORT · STAYS ON THIS DEVICE</p><h2 id="import-heading">Fill from text or a file</h2></div>
      <button className="text-button" onClick={onClose}>Close</button>
    </div>
    <p className="import-help">Paste notes, a message, or a table — or drop a <strong>.txt</strong>, <strong>.csv</strong> or <strong>.json</strong> file. Put one unit per line with its new and old readings. Lines for rate, billing period, payments and extra charges are recognised too.</p>
    <label className="import-text">Text to import
      <textarea rows={8} value={text} placeholder={EXAMPLE} onChange={event => { setText(event.target.value); if (!event.target.value) setFilename('') }}/>
    </label>
    <div className="import-file">
      <button type="button" onClick={() => fileInput.current?.click()}>Choose file…</button>
      <input ref={fileInput} type="file" accept={IMPORT_ACCEPT} hidden onChange={event => { const file = event.target.files?.[0]; if (file) void readFile(file); event.target.value = '' }}/>
      {filename && <small>Loaded {filename}</small>}
      {!text && <button type="button" className="text-button" onClick={() => setText(EXAMPLE)}>Try an example</button>}
    </div>
    {fileError && <p className="error" role="alert">{fileError}</p>}

    {text.trim() && <div className="import-preview" aria-live="polite">
      <h3>What will be filled in</h3>
      {result.document ? <p>A complete bill file: <strong>{result.document.title}</strong> with {result.document.rows.length} units and {result.document.charges.length} charges.</p> : <>
        {(result.title || result.billingPeriod || result.ratePerKwh || result.roundingPolicy) && <dl className="import-settings">
          {result.title && <div><dt>Title</dt><dd>{result.title}</dd></div>}
          {result.billingPeriod && <div><dt>Billing period</dt><dd>{result.billingPeriod}</dd></div>}
          {result.ratePerKwh && <div><dt>Cost per unit</dt><dd>₦{result.ratePerKwh}/kWh</dd></div>}
          {result.roundingPolicy && <div><dt>Rounding</dt><dd>{result.roundingPolicy === 'nearest_100' ? 'Nearest ₦100' : 'Exact to kobo'}</dd></div>}
        </dl>}
        {result.units.length > 0 && <div className="table-wrap"><table className="import-units">
          <thead><tr><th>Unit</th><th>New</th><th>Old</th><th>Paid</th><th>Status</th></tr></thead>
          <tbody>{result.units.map(unit => <tr key={unit.label}>
            <td>{unit.label}</td><td>{unit.newReading ?? '—'}</td><td>{unit.oldReading ?? '—'}</td><td>{unit.amountPaid ?? '—'}</td>
            <td><small>{existing.has(unit.label.trim().toLowerCase()) ? 'Updates existing' : 'New unit'}</small></td>
          </tr>)}</tbody>
        </table></div>}
        {result.charges.length > 0 && <ul className="import-charges">{result.charges.map((charge, index) => <li key={index}>
          <strong>{charge.description}</strong> ₦{charge.amount} · {modeNames[charge.applicationMode]}{charge.targetLabels.length > 0 && ` · ${charge.targetLabels.join(', ')}`}
        </li>)}</ul>}
      </>}
      {result.warnings.length > 0 && <ul className="warning">{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
      {result.ignored.length > 0 && <details><summary>{result.ignored.length} line{result.ignored.length === 1 ? '' : 's'} not understood</summary>
        <ul>{result.ignored.map((line, index) => <li key={index}><code>{line}</code></li>)}</ul></details>}
      <div className="import-actions">
        <button className="primary" disabled={!ready} onClick={() => apply('merge')}>{result.document ? 'Open bill file' : 'Fill current bill'}</button>
        {!result.document && <button disabled={!result.units.length} onClick={() => apply('replace')}>Replace bill with these units</button>}
        <button className="ghost" onClick={() => { setText(''); setFilename('') }}>Clear</button>
      </div>
    </div>}
  </section>
}
