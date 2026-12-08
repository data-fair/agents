/**
 * stateless unit tests for the rows an approval card draws from a call's change
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { changeRows, changeSource, defaultsStoredOf, foldsArguments } from '../../../ui/src/utils/change-diff.ts'
import type { ReviewChange } from '../../../shared/review-change.ts'

const preview = (changes: any[], extra: object = {}): ReviewChange => ({
  target: { title: 'Dataset' },
  summary: { fields: { changed: 1, added: 0, removed: 0 }, lines: { added: 0, removed: 0, unchanged: 0 }, noChange: false, persists: true },
  changes,
  cut: false,
  at: '2026-12-07T10:00:00.000Z',
  ...extra
})

test.describe('changeRows', () => {
  test('a text change gives one row per line and a context row counting the unchanged lines', () => {
    const { rows, hidden } = changeRows(preview([{ path: '/description', title: 'Description', kind: 'text', lines: [{ op: '+', text: 'new line' }, { op: '-', text: 'old line' }], unchanged: 6 }]))
    assert.equal(hidden, 0)
    assert.deepEqual(rows, [
      { path: '/description', title: 'Description', kind: 'add', text: 'new line' },
      { path: '/description', title: 'Description', kind: 'remove', text: 'old line' },
      { path: '/description', title: 'Description', kind: 'context', text: '6', unit: 'lines' }
    ])
  })

  test('a value change is one row, old then new', () => {
    const { rows } = changeRows(preview([{ path: '/title', kind: 'value', before: 'A', after: 'B' }]))
    assert.deepEqual(rows, [{ path: '/title', kind: 'value', text: 'A → B' }])
  })

  test('a value added or removed is a single side; non-strings are written as JSON', () => {
    const { rows } = changeRows(preview([
      { path: '/a', kind: 'value', after: { x: 1 } },
      { path: '/b', kind: 'value', before: 3 }
    ]))
    assert.deepEqual(rows, [
      { path: '/a', kind: 'add', text: '{"x":1}' },
      { path: '/b', kind: 'remove', text: '3' }
    ])
  })

  test('a cut value is text as it is, never parsed', () => {
    const truncated = '{"a": [1, 2, 3'
    const { rows } = changeRows(preview([{ path: '/c', kind: 'value', before: truncated, after: '{"a": [1, 2, 4', cut: true }]))
    assert.deepEqual(rows, [{ path: '/c', kind: 'value', text: `${truncated} → {"a": [1, 2, 4` }])
  })

  test('an items change lists the added and removed items and counts the others', () => {
    const { rows } = changeRows(preview([{ path: '/items', kind: 'items', added: [{ k: 1 }, 'x'], removed: ['y'], unchanged: 2 }]))
    assert.deepEqual(rows, [
      { path: '/items', kind: 'add', text: '{"k":1}' },
      { path: '/items', kind: 'add', text: 'x' },
      { path: '/items', kind: 'remove', text: 'y' },
      { path: '/items', kind: 'context', text: '2', unit: 'items' }
    ])
  })

  test('rows are capped, the rest counted', () => {
    const lines = Array.from({ length: 5000 }, (_, i) => ({ op: '+' as const, text: `l${i}` }))
    const { rows, hidden } = changeRows(preview([{ path: '/big', kind: 'text', lines, unchanged: 0 }]))
    assert.equal(rows.length, 200)
    assert.equal(hidden, 4800)
    assert.equal(changeRows(preview([{ path: '/big', kind: 'text', lines, unchanged: 0 }]), 10).rows.length, 10)
  })

  test('an unavailable change has no rows', () => {
    assert.deepEqual(changeRows({ unavailable: true, at: '2026-12-07T10:00:00.000Z' }), { rows: [], hidden: 0 })
  })
})

test('changeSource: the change of another server is labelled as its description, named when the server is known', () => {
  assert.deepEqual(changeSource(preview([])), { external: false })
  assert.deepEqual(changeSource(preview([]), 'dev'), { external: false })
  assert.deepEqual(changeSource(preview([], { external: true })), { external: true })
  assert.deepEqual(changeSource(preview([], { external: true }), 'cms-partner'), { external: true, server: 'cms-partner' })
  assert.deepEqual(changeSource({ unavailable: true, external: true, at: '2026-12-07T10:00:00.000Z' }, 'cms-partner'), { external: true, server: 'cms-partner' })
})

test('defaultsStoredOf: the count and paths of the defaults a save stores, none when absent or zero', () => {
  assert.equal(defaultsStoredOf(preview([])), undefined)
  const withDefaults = (defaultsStored: unknown) => preview([], { summary: { fields: { changed: 0, added: 0, removed: 0 }, lines: { added: 0, removed: 0, unchanged: 0 }, noChange: false, persists: true, defaultsStored } })
  assert.equal(defaultsStoredOf(withDefaults({ count: 0, paths: [] })), undefined)
  assert.deepEqual(defaultsStoredOf(withDefaults({ count: 3, paths: ['/elements/0/mb', '/elements/2/mb'] })), { count: 3, paths: '/elements/0/mb, /elements/2/mb' })
  assert.deepEqual(defaultsStoredOf(withDefaults({ count: 1, paths: [] })), { count: 1, paths: '' })
  assert.equal(defaultsStoredOf({ unavailable: true, at: '2026-12-07T10:00:00.000Z' }), undefined)
})

test('foldsArguments: the arguments fold behind the platform server\'s change only', () => {
  assert.equal(foldsArguments(preview([])), true)
  assert.equal(foldsArguments(preview([], { external: true })), false)
  assert.equal(foldsArguments({ unavailable: true, at: '2026-12-07T10:00:00.000Z' }), false)
  assert.equal(foldsArguments(undefined), false)
})
