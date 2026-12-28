# Unvee

Git-style source control for Unity Version Control (Plastic SCM), right inside VS Code.

- **See every change:** edited, new, deleted and moved files in the Source Control panel
- **Click to diff:** compare any text file or image with its committed version
- **Stage what you want:** commit only the files you pick
- **Never forget a `.meta` file:** each one is staged together with its asset
- **Commit & Push in one step:** the check icon or Ctrl+Enter sends your staged files to the server
- **Pull, discard, create and switch branches** without leaving VS Code

> **Early version.** So far Unvee has only been tested against a simulated `cm`, not a real Unity Version Control server. Try it on a test workspace first.

## What you need

- [Unity Version Control](https://docs.unity.com/en-us/unity-version-control/install-uvcs-cli), installed and signed in. Unvee uses its `cm` command-line tool.
- VS Code 1.90 or newer.

Open a folder that is a Unity Version Control workspace and Unvee appears in the Source Control panel.

## How it compares to Git

| Git | Unvee |
| --- | --- |
| Commit, then push | One step. A commit goes straight to the server. |
| Staging area | A list Unvee keeps for you. It holds whole files, and commits what is in them at that moment. |
| Pull | `cm update` |
| Discard | New files go to the trash. Edits to existing files can't be recovered. |
| Switch branches with uncommitted changes | Not possible. Commit or discard them first. |

## Good to know

- A new or moved folder is always committed together with the tracked changes inside it. Unvee tells you before that includes something you didn't stage.
- Partial (Gluon) workspaces are view-only for now.
- Merge conflicts are handled by Unity Version Control's own tools.
- Unity's official Plastic SCM extension can stay installed, but you'll see two entries in the Source Control panel.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `unvee.enabled` | `true` | Turns Unvee on for this workspace |
| `unvee.cmPath` | empty | Full path to `cm`, if it isn't found automatically |
| `unvee.autoRefresh` | `true` | Refreshes the list when files change |
| `unvee.pairMetaFiles` | `true` | Stages `.meta` files with their asset |

## Working on Unvee

```
npm install
npm test
npm run build
npm run package
```

To try it, install the resulting `.vsix` from the Extensions panel (**...** > **Install from VSIX**).

`src/core` talks to `cm` and has no VS Code code in it. The tests run it against `test/fake-cm`, a small stand-in that follows Unity's documented rules.

## License

[MIT](LICENSE)

---

Unvee is an unofficial extension. It is not affiliated with or endorsed by Unity Technologies.
