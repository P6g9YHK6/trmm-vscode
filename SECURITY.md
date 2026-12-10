# Security policy

## Supported versions

Only the latest release gets fixes. VS Code updates the extension by itself; check you are on the newest version before reporting.

## Reporting a vulnerability

Please don't open a public issue. Use **Report a vulnerability** on the [Security tab](https://github.com/P6g9YHK6/trmm-vscode/security/advisories/new) instead, so it stays private until a fix is out.

Include the extension or CLI version, the VS Code and Tactical RMM versions, and steps to reproduce. I'll reply within a few days.

## Scope

Things that matter most:

- The API key: leaking it from `SecretStorage` into settings, logs, the output panel, the git bundle or the side panel
- Script content or metadata from the API or an imported git repository running code on the developer's machine
- The side panel webview (XSS from script names, metadata or agent output)
- Pushes or test runs reaching the API without the confirmation that paranoid mode promises
- The `trmm-sync` CLI handling of environment variables and paths

Out of scope: what a script does once you choose to run it on an agent, and bugs in Tactical RMM itself (report those to [amidaware](https://github.com/amidaware/tacticalrmm)).
