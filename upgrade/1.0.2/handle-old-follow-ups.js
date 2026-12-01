// Closes the needs-attention task runs that are more than 7 days old.
//
// WHY: a needs-attention run is now an open follow-up until an admin continues or dismisses it, and the
// dashboard counts them. Without this, it would open on a backlog of every needs-attention run ever made,
// which the notifications already reported at the time. Those get `handled.how = 'migrated'`; the recent
// ones (under 7 days) stay open, so what an admin may not have seen yet is still there.
//
// In the 1.0.2 folder because 1.0.2 is the last released version (see the upgrade-scripts convention).
//
// exec() is idempotent: it selects only runs with no `handled` yet.

/** @type {import('@data-fair/lib-node/upgrade-scripts.js').UpgradeScript} */
export default {
  description: 'close the needs-attention task runs older than 7 days as handled',

  async exec (db, debug) {
    const now = new Date()
    const cutoff = new Date(now.getTime() - 7 * 86400_000).toISOString()
    const result = await db.collection('runs').updateMany(
      { kind: 'task', 'outcome.status': 'needs-attention', handled: { $exists: false }, startedAt: { $lt: cutoff } },
      { $set: { handled: { at: now.toISOString(), how: 'migrated' } } }
    )
    debug(`marked ${result.modifiedCount} old follow-ups as handled`)
  }
}
