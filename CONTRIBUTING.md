# Contributing

Bug reports, ideas and pull requests are welcome. For anything bigger than a small fix, open an issue first so we can agree on the approach.

## Running it

```bash
npm ci
npm run compile
```

Then press F5 in VS Code to start an Extension Development Host with the extension loaded. A Tactical RMM instance with an API key is needed for anything beyond the setup wizard.

## Before opening a pull request

```bash
npm run check               # eslint, vitest and tsc, must pass
npm run test:integration    # runs the extension in a real VS Code
```

CI runs `npm run check` on Linux and Windows with Node 22 and 24, plus `npm audit`, actionlint and the integration tests.

Node 22 and VS Code 1.106 are the oldest supported versions (`engines` in `package.json`): don't use APIs newer than that.

## Releases

Every push to `main` that passes CI publishes a new version (`0.<run number>.0`) to the VS Code Marketplace, Open VSX and GitHub Releases. The release notes are the subjects of the commits that touch `src/` or `package.json`, so write those for users.

## Style

- Match the surrounding code; `eslint.config.js` covers the basics
- Keep pull requests focused on one thing
- Contributions are under the [MPL-2.0](LICENSE), same as the rest of the project
