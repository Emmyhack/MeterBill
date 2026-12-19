import { describe, expect, it } from 'vitest'
import { applyImport, parseImport } from '../src/lib/importer'
import { newDocument, sampleDocument } from '../src/lib/document'
import { calculateBill } from '../src/lib/calculations'

const labels = newDocument().rows.map(row => row.label)

describe('parseImport', () => {
  it('reads free-form notes with settings, readings, payments and charges', () => {
    const result = parseImport(`November 2026 Electricity Bill
Rate: ₦227.27/kWh
Rounding: nearest 100
Shop 1: new 18.4, old 11.9, paid 1,500
Shop 2 632.7 621.8
Room 1 - 686.2 692.9
Room 2 new reading 692.4 previous 684.4
Service charge 1,000 per unit
Diesel 6000 shared by consumption
Repair 2500 for Room 2
Security levy 4000 for Shop 1 and Shop 2
Total 14158.92`, labels)
    expect(result.title).toBe('November 2026 Electricity Bill')
    expect(result.billingPeriod).toBe('November 2026')
    expect(result.ratePerKwh).toBe('227.27')
    expect(result.roundingPolicy).toBe('nearest_100')
    expect(result.units).toEqual([
      { label: 'Shop 1', newReading: '18.4', oldReading: '11.9', amountPaid: '1500' },
      { label: 'Shop 2', newReading: '632.7', oldReading: '621.8' },
      { label: 'Room 1', newReading: '692.9', oldReading: '686.2' },
      { label: 'Room 2', newReading: '692.4', oldReading: '684.4' },
    ])
    expect(result.warnings.some(w => w.startsWith('Room 1'))).toBe(true)
    expect(result.charges).toEqual([
      { description: 'Service charge', amount: '1000', applicationMode: 'per_unit', targetLabels: [] },
      { description: 'Diesel', amount: '6000', applicationMode: 'shared_consumption', targetLabels: [] },
      { description: 'Repair', amount: '2500', applicationMode: 'single_unit', targetLabels: ['Room 2'] },
      { description: 'Security levy', amount: '4000', applicationMode: 'shared_equal', targetLabels: ['Shop 1', 'Shop 2'] },
    ])
    expect(result.ignored).toEqual(['Total 14158.92'])
  })

  it('reads CSV with a header row, quoted names and thousands separators', () => {
    const result = parseImport(`Tenant,Previous Reading,Current Reading,Units used,Amount Paid
"Flat A, top",100,"1,250.5",1150.5,"20,000"
Flat B,50,75,25,`, [], 'readings.csv')
    expect(result.units).toEqual([
      { label: 'Flat A, top', oldReading: '100', newReading: '1250.5', amountPaid: '20000' },
      { label: 'Flat B', oldReading: '50', newReading: '75' },
    ])
  })

  it('reads Markdown and tab-separated tables', () => {
    const markdown = parseImport(`| Unit | New | Old |\n|---|---|---|\n| Shop 1 | 18.4 | 11.9 |`)
    expect(markdown.units).toEqual([{ label: 'Shop 1', newReading: '18.4', oldReading: '11.9' }])
    const tsv = parseImport('Name\tNew\tOld\nRoom 9\t5\t2')
    expect(tsv.units).toEqual([{ label: 'Room 9', newReading: '5', oldReading: '2' }])
  })

  it('reads headerless comma lines and unknown unit names', () => {
    const result = parseImport('Mama Ade, 40.5, 30\nBlock C flat 2 = 12 / 10')
    expect(result.units).toEqual([
      { label: 'Mama Ade', newReading: '40.5', oldReading: '30' },
      { label: 'Block C flat 2', newReading: '12', oldReading: '10' },
    ])
  })

  it('reads partial JSON and complete bill files', () => {
    const partial = parseImport(JSON.stringify({ period: '2026-12', tariff: 250, units: [{ name: 'Shop 1', current: 30, previous: 18.4 }],
      charges: [{ description: 'Water', amount: '500', target: 'Shop 1' }] }), labels)
    expect(partial.billingPeriod).toBe('2026-12')
    expect(partial.ratePerKwh).toBe('250')
    expect(partial.units).toEqual([{ label: 'Shop 1', newReading: '30', oldReading: '18.4' }])
    expect(partial.charges[0]).toMatchObject({ applicationMode: 'single_unit', targetLabels: ['Shop 1'] })
    const full = parseImport(JSON.stringify(sampleDocument()))
    expect(full.document?.rows).toHaveLength(8)
  })

  it('reports text it cannot use', () => {
    const result = parseImport('hello there\nthanks')
    expect(result.units).toHaveLength(0)
    expect(result.ignored).toEqual(['hello there', 'thanks'])
    expect(result.warnings[0]).toMatch(/No bill details/)
  })
})

describe('applyImport', () => {
  it('merges by unit name, adds new units and resolves charge targets', () => {
    const current = newDocument()
    const imported = parseImport('Shop 1: 18.4 11.9\nNew Kiosk 5 1\nRepair 2500 for New Kiosk\nPeriod: December 2026', current.rows.map(r => r.label))
    const { document, warnings } = applyImport(current, imported, 'merge')
    expect(warnings).toEqual([])
    expect(document.rows).toHaveLength(9)
    expect(document.rows[0]).toMatchObject({ label: 'Shop 1', newReading: '18.4', oldReading: '11.9' })
    expect(document.rows[8]).toMatchObject({ label: 'New Kiosk', newReading: '5', oldReading: '1' })
    expect(document.charges[0]).toMatchObject({ applicationMode: 'single_unit', targetRowId: document.rows[8]!.id })
    expect(document.title).toBe('December 2026 Electricity Bill')
    expect(document.id).toBe(current.id)
  })

  it('replaces the bill with only the imported units and produces a valid calculation', () => {
    const current = { ...newDocument(), ratePerKwh: '300' }
    const { document } = applyImport(current, parseImport('A 10 5\nB 20 10'), 'replace')
    expect(document.rows.map(row => row.label)).toEqual(['A', 'B'])
    expect(document.ratePerKwh).toBe('300')
    expect(document.id).not.toBe(current.id)
    expect(calculateBill(document).errors).toEqual([])
  })

  it('opens complete bill files under a new id', () => {
    const bill = sampleDocument()
    const { document } = applyImport(newDocument(), parseImport(JSON.stringify(bill)), 'merge')
    expect(document.id).not.toBe(bill.id)
    expect(document.rows).toEqual(bill.rows)
  })
})
