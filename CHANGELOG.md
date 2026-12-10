# Changelog

Not updated after 0.40.0. The release notes of every version since are on [GitHub Releases](https://github.com/P6g9YHK6/trmm-vscode/releases).

## 0.40.0
2026-06-11

- Fix meta_hash stale on webview edits, refactor pull to compare full file content, expand test coverage to 20 files (260 tests), add CI workflow_dispatch + coverage reporting

## 0.39.0
2026-06-11

- Add pull normalization of metadata format, fix sortable list blur handler
- Encode multi-line metadata values as \n on single line, fix normalization placement in script section
- Fix normalization placement in script section, remove misplaced snippet normalization

## 0.37.0
2026-06-11

- Fix pull ignoring metadata-only API changes, fix multi-line metadata round-trip, add sortable drag-and-drop args/env_vars UI

## 0.36.0
2026-06-11

- Fix false pull conflict by trimming API code, add meta_hash tracking for metadata-only changes, move strip_metadata to global setting

## 0.35.0
2026-06-11

- Block editor on snippet files, add DocumentLinkProvider for {{ }} references

## 0.34.0
2026-06-10

No user-facing changes.

## 0.33.0
2026-06-10

- Add strip_metadata toggle, fix metadata block edit preserving empty lines

## 0.32.0
2026-06-10

- Move script file on disk when category changes

## 0.31.0
2026-06-10

- Fix category clear and forEach el shadowing bug

## 0.30.0
2026-06-10

- Fix test suite: coverage flat lookup, gitSync sync throw, metadata marker check; add syncEngine tests (20); fix report tests for type-based template extension
- Add inline tag editing, improve category dropdown, fix test strategy params

## 0.28.0
2026-06-10

- Add agent hierarchy grouping, conflict resolution with diff/ALL options, side panel fixes, and test output channel

## 0.27.0
2026-06-10

- Add tests and CI workflow
- Update CI matrix to Node 20/22, add engines.node requirement

## 0.24.0
2026-06-10

- Add report template sync with granular settings

## 0.23.0
2026-06-09

No user-facing changes.

## 0.22.0
2026-06-09

No user-facing changes.

## 0.21.0
2026-06-09

No user-facing changes.

## 0.20.0
2026-06-09

No user-facing changes.

## 0.19.0
2026-06-09

No user-facing changes.

## 0.18.0
2026-06-09

No user-facing changes.

## 0.17.0
2026-06-09

No user-facing changes.

## 0.14.0
2026-06-09

- Fix all @typescript-eslint/no-explicit-any warnings and metadata variable shadowing bug

## 0.13.0
2026-06-09

- Split CI/CD into sections, add automated changelog, change version to 0.X

## 0.1.10
2026-06-09

- Add TRMM Script Editor side panel with live sync and agent testing
- Trim verbosity from readme, descriptions, changelog

## 0.1.9
2026-06-09

No user-facing changes.

## 0.1.8
2026-06-09

No user-facing changes.

## 0.1.7
2026-06-09

No user-facing changes.

## 0.1.6
2026-06-09

No user-facing changes.

## 0.1.5
2026-06-09

No user-facing changes.

## 0.1.1
2026-06-09

- Initial release v0.1.0
