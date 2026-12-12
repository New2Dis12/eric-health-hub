# Private historical reconciliation

Only the coordinator runs this local command on a trusted, isolated machine. This procedure grants no authority. The PR exercises a disposable synthetic database only. Even a rehearsal issues writes before rollback. Stop without separate authorization for the intended environment, owner, window, access changes and source inventory. No public endpoints, provider refreshes, runtime grants or application secrets are needed.

## Prepare and review

Follow the [inventory, provider and baseline checklist](HISTORICAL_PERFORMANCE.md). Use the strict manifest exported by `scripts/reconcile-training.ts` and the synthetic fixtures in `tests/training-history.test.ts`. Include cutover, optional from date, independently calculated expectedEligible, immutable inventory references and exactly one fact per reference. Use new UUIDs and versioned source references for revisions. Preserve raw evidence privately. Never use the source delimiter “ · ” in a reference.

* Use the reviewed groups in lib/training/identity.ts only for matching movements. Check equipment, grip, technique, assistance, context, load basis and variant separately. Compare exactKey reads with the canonical union. Resolve split sets once per comparable exposure. Record ambiguous mappings as uncertain dispositions.
* Use event for a completed session. Bind sessionId, sessionRevision, planId, planRevision, originalKind and originalAt to the receipt. expectedRevision starts at zero for the review chain. Supply the complete replacement of corrected fields on each revision. Use modality and/or actual local date, with offset at only when recorded. Retain planned dates and original timestamps. For reversal use reverse true with no replacements. Apply event facts before dependent sets.
* Use set for the same exposure, including effort corrections. Bind sessionId, sessionRevision, pinned occurrenceId, positive ordinal, exact latest entryId, entryRevision and original JSON. For an evidenced extra set use a vacant ordinal with null ID, zero entry revision and null original. Supply the complete confirmed actual, retaining unknowns and only explicit lifting RPE/RIR. Never promote session effort. expectedRevision tracks that slot's review independently. To restore the original or remove an addition append actual null at the current review revision. Read original entries with nextOffset. Independently follow each numeric nextReviewOffset (including zero) as reviewOffset with entry offset zero until absent or null. Reduce limit to 1 for large responses. Compare saved entries, reviewedSets and effective history, including raw and corrected values. Never encode this case as an independent benchmark.
* For independent observation facts include only confirmed distinct same-day IDs in independentOf. Preserve partial observations and use explicit dispositions for unsupported rows. Verify linked device IDs, one summary per paired session and separate same-day workouts. No copying raw telemetry.
* A status of missed or skipped on an unfinished receipt requires an empty session and its exact revision. Restore with in_progress. Subsequent logging invalidates the flag. Preserve completed receipts. Use week only for existing approved plans, with exact strategy and context revisions. Check six-day overlap for legacy Sunday/Monday boundaries and count each session once.
* Submit one ownerConfirmed measurement per fact. Supply kind, value, unit and date for date-only evidence, or the existing measuredAt and timeZone contract for recorded instants. Chicago noon is a marked sorting anchor only. Compare each metric's periods independently. Never fill the other series.

## Proposed temporary access, subject to separate authorization

Have the database administrator inspect owner policies, public grants, memberships, default privileges and accessible functions first. Refuse inherited access, unexpected grants, ownership, untrusted search paths or bypass. The following is proposed SQL for a fresh role only. Substitute the verified database identifier. Provision a short-lived direct login through the approved private channel with expiry at the window end. Never grant membership to an app user or use an administrator connection for the runner.

```sql
CREATE ROLE stunna_import LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS
  NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 1;
GRANT CONNECT ON DATABASE "<database>" TO stunna_import;
GRANT USAGE ON SCHEMA stunna TO stunna_import;
GRANT SELECT ON stunna.athletes, stunna.actual_sessions, stunna.planned_sessions,
  stunna.training_blocks, stunna.session_entries, stunna.source_links,
  stunna.source_evidence_revisions TO stunna_import;
GRANT INSERT (id, auth0_sub), UPDATE (id) ON stunna.athletes TO stunna_import;
GRANT SELECT, INSERT ON stunna.exercise_benchmarks, stunna.block_context_revisions,
  stunna.body_measurements, stunna.audit_events, stunna.write_requests TO stunna_import;
```

The athlete must already exist. The column permissions support the existing measurement service's conflict-safe insert and SELECT FOR UPDATE. The runner locks the owner row, checks direct login, role flags, subject, table access and active RLS on each transaction. The trusted process supplies the owner through transaction-local stunna.subject. This setting is not an identity boundary against someone holding the login. Restrict the credential to that process.

## Rehearse, authorize, apply and verify

Pin the reviewed SHA and locked dependencies. Disable tracing and external logs. Inject DATABASE_URL (direct verified TLS), AUTH0_ALLOWED_SUB (independently verified single owner) and STUNNA_ENABLED=true from a secure environment. Use a private directory outside the checkout on encrypted storage with mode 0700. Use fresh paths each time.

```sh
umask 077
node --conditions=react-server --import tsx scripts/private-reconciliation.ts dry-run /private/new-review.json < /private/input.json
# Separate exact owner authorization of the reviewed subject and normalized digest required here.
node --conditions=react-server --import tsx scripts/private-reconciliation.ts apply /private/new-result.json "$APPROVED_DIGEST" < /private/input.json
```

Inspect every disposition and source against before and projected after, actual dates, original receipts, reader IDs, eligible counts, period baselines and chart points. Require matches true. A digest binds the normalized manifest and subject, not approval or a database snapshot. Stop on drift or concurrent activity. Apply commits once and rehearses the identical input in a fresh transaction. Require verifiedReplay true, no new appends and identical committed coverage. Repeat private reader and chart comparisons. Any error after commit or missing report is an uncertain outcome. Inspect audit/request IDs and rehearse the unchanged manifest before considering a retry. Never issue new IDs to retry. Reverse committed mistakes only with separately authorized compensating facts. Keep private audit evidence per owner retention policy.

## Close access on every exit

Disable the temporary login immediately, terminate remaining sessions and revoke access through the authorized administrator. If anything is unexpected, keep login disabled and investigate dependencies without cascading.

```sql
ALTER ROLE stunna_import NOLOGIN;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='stunna_import';
REVOKE INSERT (id, auth0_sub), UPDATE (id) ON stunna.athletes FROM stunna_import;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA stunna FROM stunna_import;
REVOKE USAGE ON SCHEMA stunna FROM stunna_import;
REVOKE CONNECT ON DATABASE "<database>" FROM stunna_import;
DROP ROLE stunna_import;
SELECT rolname FROM pg_roles WHERE rolname='stunna_import';
SELECT pid FROM pg_stat_activity WHERE usename='stunna_import';
```

Require both checks empty, retire the credential and discard the ephemeral environment. Technical review does not certify private source completeness or authorize data writes.
