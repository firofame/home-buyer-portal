# Handover

Static Kerala RERA project explorer (`kerala_projects.json`), logic in `lib.js` with tests.

## Decisions (why)

- EMI calculator removed: out of scope for the decision tool.
- Promoter PAN and unused project fields dropped from the data (privacy, size).
- CDN assets pinned with SRI; CSV export guards against formula injection.

## Rejected options

- None recorded yet. Add them here as they come up.
