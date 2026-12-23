# Reader connector page size

Production read-only flow 8e110543-4d7d-4bb8-bb29-023f42f28cdc, updated2026-12-23.

In Case read → List shifts, set Page Size ($top) to1000. Keep Pagination enabled with threshold5000. The Supabase reader refuses any slice at that ceiling, so capped results never replace a complete snapshot. Do not change connection references or the shared Shifts permissions.

Crane uses six durable weekly checkpoints with seven overlapping two-day windows per checkpoint. Each call has45 seconds; incomplete checkpoints retry and do not replace wft_shifts_feed. Existing automatic enqueue every2h and minute queue continue runs without an open browser.

The app consumes the completed feed by its existing Saved-event handler or30s visible-page poll. Pending tool drafts pause automatic application to avoid erasing edits.

Rollback for the connector-only change: remove List_shifts.inputs.parameters.$top. Before/after evidence: outputs/manila_sync_timeout_20261223/flow-paging-change.json in the vault root.

