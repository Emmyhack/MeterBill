import { beforeEach, describe, expect, it } from 'vitest'
import { clearDraft, loadDraft, saveDraft } from '../src/lib/persistence'
import { sampleDocument } from '../src/lib/document'
describe('draft persistence',()=>{ beforeEach(()=>localStorage.clear()); it('round trips versioned documents',()=>{ const doc=sampleDocument(); saveDraft(doc); expect(loadDraft()?.rows).toHaveLength(8); clearDraft(); expect(loadDraft()).toBeNull() }); it('recovers from corruption and schema mismatch',()=>{ localStorage.setItem('light-bill:draft:v1','{nope'); expect(loadDraft()).toBeNull(); localStorage.setItem('light-bill:draft:v1',JSON.stringify({version:2,rows:[]})); expect(loadDraft()).toBeNull() }) })

it('rejects version 1 drafts with missing fields or malformed rows', () => {
  const document = sampleDocument()
  const key = 'light-bill:draft:v1'
  localStorage.setItem(key, JSON.stringify({ ...document, charges: undefined }))
  expect(loadDraft()).toBeNull()

  localStorage.setItem(key, JSON.stringify({
    ...document,
    rows: [{ ...document.rows[0], newReading: 12 }],
  }))
  expect(loadDraft()).toBeNull()
})
