// Local only. No application route or scheduled job. Never log DB or validation errors.
import { readFileSync, writeFileSync, openSync, closeSync } from 'node:fs'
import { getTrainingDatabase, type TrainingDatabase } from '../lib/training/database'
import { reconcile } from './reconcile-training'

export const readTables = [
  'actual_sessions',
  'planned_sessions',
  'training_blocks',
  'session_entries',
  'source_links',
  'source_evidence_revisions',
]
export const appendTables = [
  'exercise_benchmarks',
  'block_context_revisions',
  'body_measurements',
  'audit_events',
  'write_requests',
]

// Check on the same transaction and connection used by the importer, including
// the readback rehearsal. RLS subject is set locally by getTrainingDatabase.
export function restrictedWriter(database: TrainingDatabase): TrainingDatabase {
  return {
    transaction: (subject, work) =>
      database.transaction(subject, async (tx) => {
        const { rows } = await tx.query(
          `SELECT current_user='stunna_import' AND current_setting('stunna.subject',true)=$1
    AND current_setting('row_security')='on' AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreatedb
    AND NOT rolcreaterole AND NOT rolreplication AND NOT rolinherit
    AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid)
    AND has_column_privilege('stunna.athletes','id','UPDATE')
    AND has_column_privilege('stunna.athletes','id','INSERT')
    AND has_column_privilege('stunna.athletes','auth0_sub','INSERT')
    AND NOT has_schema_privilege(current_user,'stunna','CREATE') AS safe
    FROM pg_roles r WHERE rolname=current_user`,
          [subject],
        )
        if (rows[0]?.safe !== true) throw new Error('Unsafe import role')
        const inventory = await tx.query(`SELECT c.relname, row_security_active(c.oid) AS protected,
    has_table_privilege(c.oid,'SELECT') AS readable,has_table_privilege(c.oid,'INSERT') AS appendable,
    has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES') OR c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)
    OR (has_any_column_privilege(c.oid,'SELECT') AND NOT has_table_privilege(c.oid,'SELECT'))
    OR has_any_column_privilege(c.oid,'REFERENCES')
    OR EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
      AND ((has_column_privilege(c.oid,a.attnum,'UPDATE') AND NOT(c.relname='athletes' AND a.attname='id'))
       OR (has_column_privilege(c.oid,a.attnum,'INSERT') AND NOT has_table_privilege(c.oid,'INSERT')
           AND NOT(c.relname='athletes' AND a.attname IN ('id','auth0_sub'))))) AS excessive
    FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='stunna' AND c.relkind IN ('r','p')`)
        const required = new Set([...readTables, ...appendTables, 'athletes'])
        for (const t of inventory.rows) {
          if (
            t.excessive ||
            t.appendable !== appendTables.includes(t.relname) ||
            t.readable !== required.has(t.relname) ||
            (t.readable && !t.protected)
          )
            throw new Error('Unexpected import privileges')
          required.delete(t.relname)
        }
        if (required.size) throw new Error('Missing required storage')
        return work(tx)
      }),
  }
}

export async function executePrivate(
  database: TrainingDatabase,
  subject: string,
  input: unknown,
  digest?: string,
) {
  const db = restrictedWriter(database)
  const principal = { subject, source: 'api' as const, scopes: ['training.read', 'training.write'] as const }
  const result = await reconcile(db, principal, input, digest)
  if (!digest) return result
  const replay = await reconcile(db, principal, input)
  if (
    !replay.matches ||
    replay.results.some((r) => r.outcome === 'appended') ||
    JSON.stringify(replay.before) !== JSON.stringify(result.after)
  )
    throw new Error('Check committed state')
  return { ...result, verifiedReplay: true }
}

if (require.main === module) {
  const [mode, path, digest, ...extra] = process.argv.slice(2)
  async function main() {
    if (
      !path ||
      extra.length ||
      !(
        (mode === 'dry-run' && digest === undefined) ||
        (mode === 'apply' && digest && /^[a-f0-9]{64}$/.test(digest))
      )
    )
      throw new Error('Invalid invocation')
    const subject = process.env.AUTH0_ALLOWED_SUB
    if (!subject || process.env.STUNNA_ENABLED !== 'true') throw new Error('Missing owner')
    const input = JSON.parse(readFileSync(0, 'utf8'))
    // Reserve a private output path before allowing a commit.
    const fd = openSync(path, 'wx', 0o600)
    try {
      const raw = getTrainingDatabase()
      const direct: TrainingDatabase = {
        transaction: (owner, work) =>
          raw.transaction(owner, async (tx) => {
            if (!(await tx.query('SELECT current_user=session_user AS direct')).rows[0]?.direct)
              throw new Error('Direct login required')
            return work(tx)
          }),
      }
      const result = await executePrivate(direct, subject, input, digest)
      writeFileSync(fd, JSON.stringify(result, null, 2))
    } finally {
      closeSync(fd)
    }
  }
  main().catch(() => {
    console.error('Private reconciliation failed. Inspect authorization, inputs and committed state before retry.')
    process.exitCode = 1
  })
}
