/**
 * The change preview a tool offers for a call (the wire contract of its server's preview tool), and what the
 * review keeps of it: shared by the api, which reads and bounds it, and the ui, which shows it.
 */

export interface ChangePreview {
  target: { title?: string, label?: string, draft?: boolean }
  summary: {
    fields: { changed: number, added: number, removed: number }
    lines: { added: number, removed: number, unchanged: number }
    noChange: boolean
    /** only when a live read is declared */
    equalsLive?: boolean
    /** the call saves, and the session held earlier unsaved edits: they are in the change */
    unsavedIncluded?: boolean
    /**
     * Whether the call stores anything: `false` for a form edit that only changes the caller's form session (a draft,
     * nothing saved). Absent from a server that does not state it: read as storing.
     */
    persists?: boolean
  }
  changes: Change[]
  /** the list or one of its entries was capped */
  cut: boolean
}

export type Change =
  | { path: string, title?: string, kind: 'text', lines: { op: '+' | '-', text: string }[], unchanged: number, cut?: true }
  | { path: string, title?: string, kind: 'value', before?: unknown, after?: unknown, cut?: true } // no `before`: added; no `after`: removed
  | { path: string, title?: string, kind: 'items', added: unknown[], removed: unknown[], unchanged: number, cut?: true }

/** What the review holds of a call's change: the preview and when it was read, or that it could not be read. */
export type ReviewChange = (ChangePreview & { at: string }) | { unavailable: true, at: string }
