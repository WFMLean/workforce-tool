Workforce Tool - internal Lean Solutions Group WFM tool. Sign-in required.

### Attendance audit regression checks

Run `node --test tests/attendance-audit.test.cjs`. The checks use synthetic records and never connect to Supabase or Microsoft Shifts.

- For a CSV or Excel login import, include a timestamp offset when the export provides one. Offset-free times are interpreted in the matched employee's shift time zone. Time-only cells need a date column. A missing logout is not inferred as work time.
- No-login findings require coverage for that specific employee and day. Missing records and unverified logout durations are excluded from work-hours percentages. A login outside scheduled work is flagged separately.
- Daily Out starts with **Exceptions only**. Changing **Show** applies the same row selection to the screen, Outlook copy, and CSV. Outlook's summary totals still describe everyone scheduled in the selected account/location.
- A local PTO decision or successful flow response is not Shifts confirmation. Refresh the Shifts feed for the authoritative status. Backend authorization and end-to-end reconciliation still require a staging check before rollout.

The Excel reader is pinned to the official SheetJS 0.20.3 browser build with subresource integrity.
