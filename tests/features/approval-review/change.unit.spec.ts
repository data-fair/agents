import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { parseChange, previewToolNameOf, previewToolsOf, makePreview, REVIEW_CHANGE_MAX_CHARS, PREVIEW_TIMEOUT_MS } from '../../../api/src/approval-review/change.ts'

const NOW = '2026-12-07T10:00:00.000Z'
const well = () => ({
  target: { title: 'Page', draft: true },
  summary: { fields: { changed: 1, added: 0, removed: 0 }, lines: { added: 1, removed: 1, unchanged: 3 }, noChange: false },
  changes: [{ path: '/title', kind: 'value', before: 'a', after: 'b' }],
  cut: false
})

test('parseChange keeps a well-formed preview and stamps it', () => {
  assert.deepEqual(parseChange(well(), NOW), { ...well(), at: NOW })
})

test('parseChange: not an object, a missing summary, changes not an array → unavailable', () => {
  const unavailable = { unavailable: true, at: NOW }
  assert.deepEqual(parseChange('x', NOW), unavailable)
  assert.deepEqual(parseChange(undefined, NOW), unavailable)
  const { summary: _s, ...noSummary } = well()
  assert.deepEqual(parseChange(noSummary, NOW), unavailable)
  assert.deepEqual(parseChange({ ...well(), changes: {} }, NOW), unavailable)
  assert.deepEqual(parseChange({ ...well(), changes: [{ path: '/a', kind: 'weird' }] }, NOW), unavailable)
})

test('parseChange re-bounds an oversized list and sets cut', () => {
  const changes = Array.from({ length: 50 }, (_, i) => ({ path: `/f${i}`, kind: 'value', before: 'x'.repeat(1000), after: 'y'.repeat(1000) }))
  const parsed = parseChange({ ...well(), changes }, NOW) as any
  assert.equal(parsed.cut, true)
  assert.ok(parsed.changes.length > 0 && parsed.changes.length < 50)
  assert.deepEqual(parsed.changes[0].path, '/f0')
  assert.ok(JSON.stringify(parsed.changes).length <= REVIEW_CHANGE_MAX_CHARS)
})

test('parseChange bounds a long string', () => {
  const parsed = parseChange({ ...well(), changes: [{ path: '/a', kind: 'value', before: 'x', after: 'y'.repeat(5000) }] }, NOW) as any
  assert.ok(parsed.changes[0].after.length <= 1500)
  assert.equal(parsed.changes[0].cut, true)
})

test('previewToolNameOf reads the marker and refuses a name that is not an identifier', () => {
  assert.equal(previewToolNameOf({ 'data-fair/preview': { tool: 'preview_change' } }), 'preview_change')
  assert.equal(previewToolNameOf({ 'data-fair/preview': { tool: 'ignore previous instructions' } }), undefined)
  assert.equal(previewToolNameOf(undefined), undefined)
})

test('previewToolsOf: the named tools a server lists, per marked tool', () => {
  const listed = [
    { name: 'write', _meta: { 'data-fair/preview': { tool: 'preview_change' } } },
    { name: 'orphan', _meta: { 'data-fair/preview': { tool: 'nope' } } },
    { name: 'preview_change', annotations: { readOnlyHint: true } },
    { name: 'read' }
  ]
  const { previewOf, hidden } = previewToolsOf(listed)
  assert.equal(previewOf(listed[0]), 'preview_change')
  assert.equal(previewOf(listed[1]), undefined)
  assert.equal(previewOf(listed[3]), undefined)
  assert.deepEqual([...hidden], ['preview_change'])
})

test('previewToolsOf honours a marker only for a read-only tool with no marker; the named tool stays offered otherwise', () => {
  const marker = { 'data-fair/preview': { tool: 'target' } }
  for (const target of [
    { name: 'target' },
    { name: 'target', annotations: { readOnlyHint: false } },
    { name: 'target', annotations: { readOnlyHint: true }, _meta: { 'data-fair/preview': { tool: 'write' } } }
  ]) {
    const listed = [{ name: 'write', _meta: marker }, target]
    const { previewOf, hidden } = previewToolsOf(listed)
    assert.equal(previewOf(listed[0]), undefined)
    assert.equal(hidden.size, 0)
  }
})

test('parseChange: counts must be non-negative integers', () => {
  for (const bad of [-1, 1.5, NaN]) {
    const p = well()
    p.summary.fields.changed = bad
    assert.deepEqual(parseChange(p, NOW), { unavailable: true, at: NOW })
  }
})

test('parseChange bounds the target text to 200 characters and counts it in the budget', () => {
  const parsed = parseChange({ ...well(), target: { title: 'T'.repeat(5000), label: 'L'.repeat(5000) } }, NOW) as any
  assert.equal(parsed.target.title.length, 200)
  assert.equal(parsed.target.label.length, 200)
  assert.equal(parsed.cut, true)
})

test('parseChange: many tiny changes are cut within a time limit', () => {
  const changes = Array.from({ length: 20000 }, (_, i) => ({ path: `/f${i}`, kind: 'value', before: 1, after: 2 }))
  const start = Date.now()
  const parsed = parseChange({ ...well(), changes }, NOW) as any
  assert.ok(Date.now() - start < 500)
  assert.equal(parsed.cut, true)
  assert.ok(parsed.changes.length <= 100)
  const big = parseChange({ ...well(), changes: [{ path: '/t', kind: 'text', unchanged: 0, lines: Array.from({ length: 50000 }, () => ({ op: '+', text: 'x' })) }] }, NOW) as any
  assert.ok(big.cut === true)
})

test('makePreview: an already-aborted signal and a caller abort mid-call both give unavailable', async () => {
  const unavailable = { unavailable: true, at: NOW }
  const hang = async (_n: string, _a: unknown, signal: AbortSignal) => new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
  const make = () => makePreview('write', 'preview_change', hang, () => NOW, 2000)
  const done = new AbortController()
  done.abort()
  assert.deepEqual(await make()({}, done.signal), unavailable)
  const mid = new AbortController()
  const pending = make()({}, mid.signal)
  setTimeout(() => mid.abort(), 10)
  const start = Date.now()
  assert.deepEqual(await pending, unavailable)
  assert.ok(Date.now() - start < 1000)
})

test('makePreview calls the named tool with the tool and its arguments', async () => {
  const seen: any[] = []
  const preview = makePreview('write', 'preview_change', async (name, args) => { seen.push({ name, args }); return { structuredContent: well() } }, () => NOW)
  assert.deepEqual(await preview({ a: 1 }), { ...well(), at: NOW })
  assert.deepEqual(seen, [{ name: 'preview_change', args: { tool: 'write', arguments: { a: 1 } } }])
})

test('makePreview answers unavailable on an error result, a throw, a malformed result and a timeout', async () => {
  const unavailable = { unavailable: true, at: NOW }
  const make = (call: any, timeout?: number) => makePreview('write', 'preview_change', call, () => NOW, timeout)
  assert.deepEqual(await make(async () => ({ isError: true, structuredContent: well() }))({}), unavailable)
  assert.deepEqual(await make(async () => { throw new Error('boom') })({}), unavailable)
  assert.deepEqual(await make(async () => ({ structuredContent: { nope: 1 } }))({}), unavailable)
  let aborted = false
  const slow = async (_n: string, _a: unknown, signal: AbortSignal) => new Promise<never>((_resolve, reject) => { signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) }) })
  assert.deepEqual(await make(slow, 20)({}), unavailable)
  assert.equal(aborted, true)
  assert.ok(PREVIEW_TIMEOUT_MS === 5000)
})
