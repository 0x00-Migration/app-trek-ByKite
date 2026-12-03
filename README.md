# TREK for Dopame OS (WIP — Migration Scaffold)

- **Upstream**: [liketrek/TREK](https://github.com/liketrek/TREK)
- **License**: AGPL-3.0
- **Status**: Initialized repository scaffold to lock Star Hunter claim slot. Migration work in progress.

## Planned Migration Scope
1. Replace `better-sqlite3` with `bun:sqlite` adapter for MikroORM and store all persistent data in the Dopame app data directory.
2. Bundle all frontend assets locally with zero external CDN ESM imports and ensure full offline list-view fallback.
3. Implement full semantic accessibility tree (`role` / accessible `name`) and `acde:actions` (`>=3` core actions) for Dopame OS system agent control.
4. Add 4 practical enhancements and automated two-pass `*.e2e.ts` persistence/stability tests.
