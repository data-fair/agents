/**
 * The change preview a tool offers for a call (the wire contract of its server's preview tool), and what the
 * review keeps of it: shared by the api, which reads and bounds it, and the ui, which shows it.
 */

export interface ChangePreview {
  /** `destructive`: the server states the call is destructive (a save of a form over a live document publishes) */
  target: { title?: string, label?: string, draft?: boolean, destructive?: true }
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
    /**
     * A save only: static defaults the form filled where the target had nothing stored, which the save writes for the
     * first time (data paths, at most 10). Not always visual no-ops: a renderer may treat absent and default apart.
     */
    defaultsStored?: { count: number, paths: string[] }
  }
  changes: Change[]
  /** the list or one of its entries was capped */
  cut: boolean
  /**
   * Form previews only: an opaque token of the session state the preview was computed on, sent back on the call
   * (`_meta["data-fair/preview-revision"]`) so a storing call is refused when the session moved since.
   */
  revision?: string
}

export type Change =
  | { path: string, title?: string, kind: 'text', lines: { op: '+' | '-', text: string }[], unchanged: number, cut?: true }
  | { path: string, title?: string, kind: 'value', before?: unknown, after?: unknown, cut?: true } // no `before`: added; no `after`: removed
  | { path: string, title?: string, kind: 'items', added: unknown[], removed: unknown[], unchanged: number, cut?: true }

/**
 * What the review holds of a call's change: the preview and when it was read, or that it could not be read.
 * `external`: the tool's server is not the platform's own; its change goes to the person's card as that server's
 * description, never to the reviewer.
 */
/**
 * Why a change is unavailable, for an admin reading the export (never shown to the reviewer): the server's answer came
 * after the budget (`timeout`), the call was aborted (`aborted`), the server answered an error or the call threw
 * (`error`), or the answer was not a change preview (`malformed`).
 */
export type UnavailableCause = 'timeout' | 'aborted' | 'error' | 'malformed'

export type ReviewChange = (ChangePreview & { at: string, external?: true }) | { unavailable: true, at: string, external?: true, cause?: UnavailableCause }
