# Choosing an output destination

A developer’s workflow doesn’t always end with creating a pull request. Sometimes they want to update a changelog locally, preview the generated content, or use the release notes in another tool.

[Changelog-Bot](https://github.com/necoz-oss/changelog-bot) provides three output destinations through the `--output` option: **pull-request**, **file**, and **stdout**.

It also provides two modes that deliver nothing: `--dry-run` previews the result, and `--check` verifies that the committed changelog is current. Neither is an `--output` value.

Let’s see how a developer named Aditya might use them.

## 1. Update the changelog file directly

Aditya has been working on his project. He has added new features, fixed some bugs, and improved existing functionality.

Now he wants to update the project’s `CHANGELOG.md` with the changes from his latest development work.

He runs:

```
pnpm dlx @nyaomaru/changelog-bot \
  --release-tag HEAD \
  --release-name 1.2.0 \
  --changelog-path CHANGELOG.md \
  --output file
```

The file destination updates the specified changelog file directly on disk.

Aditya doesn’t need a new Git branch or a pull request. He can continue working with the updated file in his local project.

## 2. Preview the changelog before updating it

Before making changes to the file, Aditya wants to check what the updated changelog would look like.

He doesn’t want to modify `CHANGELOG.md` yet. He only wants to preview the proposed result and check the provider diagnostics.

He runs the same generation command with `--dry-run`:

```
pnpm dlx @nyaomaru/changelog-bot \
  --release-tag HEAD \
  --release-name 1.2.0 \
  --changelog-path CHANGELOG.md \
  --dry-run
```

The `dry-run` prints the full updated changelog and provider diagnostics to the terminal without writing anything to disk or creating a pull request.

Once Aditya is satisfied with the preview, he can run the command with `--output file` to update the actual file.

**Note:** `--dry-run` is a **preview mode**, not another output destination. It cannot be combined with `--output file` or `--output stdout`. The same restriction applies to `--dry-run-json-report`.

## 3. Use release notes in another tool

Aditya has another requirement. He wants to publish the generated release notes through a separate announcement tool.

He doesn’t need the entire updated `CHANGELOG.md`. He only needs the newly generated release section.

For this, he uses the `stdout` destination:

```
pnpm dlx @nyaomaru/changelog-bot \
  --release-tag HEAD \
  --release-name 1.2.0 \
  --output stdout
```

With **stdout**, changelog-bot prints only the generated release section as Markdown to standard output. Informational logs and status messages are sent to standard error.

Aditya can also redirect the output into a separate file:

```
pnpm dlx @nyaomaru/changelog-bot \
  --release-tag HEAD \
  --release-name 1.2.0 \
  --output stdout > release-notes.md
```

Now _release-notes.md_ contains the generated release section, ready to be used by another tool or shared separately.

## 4. Let changelog-bot create a pull request

Finally, suppose Aditya wants the changelog update to be reviewed before it becomes part of the project’s main branch.

He doesn’t need to specify an output destination because pull-request is the default:

```
pnpm dlx @nyaomaru/changelog-bot \
  --release-tag HEAD \
  --release-name 1.2.0
```

Changelog-bot creates a branch, updates the changelog, and opens a pull request.

This requires GitHub authentication with permission to push a branch and create a pull request.

## 5. Verify the committed changelog in CI

Aditya’s project now updates `CHANGELOG.md` through a pull request, and he wants CI to fail when someone merges a release without regenerating it.

He doesn’t want CI to write a file, push a branch, or open a pull request. He only wants to know whether the committed changelog already matches what the CLI would generate.

For this, he uses `--check`:

```
pnpm dlx @nyaomaru/changelog-bot \
  --release-tag HEAD \
  --release-name 1.2.0 \
  --changelog-path CHANGELOG.md \
  --check
```

The check compares the generated content with the committed file and modifies nothing. It exits `0` when the changelog is current, and exits non-zero with a diff of the added and removed lines when the file is out of date or missing.

In the composite Action and the reusable workflow, the same check runs with `check: 'true'`.

**Note:** like `--dry-run`, `--check` is a **mode**, not an output destination. Because it never delivers anything, it cannot be combined with `--dry-run`, `--dry-run-json-report`, or `--output file|stdout`.

## Repository identity and authentication

When running the CLI directly outside GitHub Actions, repository identity may need to be supplied through `REPO_FULL_NAME` in `owner/repo` format if it cannot be inferred automatically.

Pull-request creation requires GitHub authentication with the necessary write permissions. File and stdout destinations do not require GitHub write authentication. However, private repositories and authenticated GitHub API lookups may still require credentials.

## Quick comparison

Two different choices appear in this table. `--output` selects a **delivery destination**. `--dry-run` and `--check` are **modes**: they deliver nothing and are not additional `--output` values.

| Option                            | Kind                 | What you get                                                                  | Writes the changelog file | Branch / pull request | GitHub write auth |
| :-------------------------------- | :------------------- | :---------------------------------------------------------------------------- | :------------------------ | :-------------------- | :---------------- |
| `--output pull-request` (default) | Delivery destination | Status logs on stdout, ending with the created PR number                      | Yes, on the pushed branch | Yes, both             | Required          |
| `--output file`                   | Delivery destination | Status logs on stdout                                                         | Yes, in your working tree | No                    | Not required      |
| `--output stdout`                 | Delivery destination | Only the generated release section as Markdown on stdout; logs go to stderr   | No                        | No                    | Not required      |
| `--dry-run`                       | Mode                 | Provider diagnostics, then the full updated changelog, on stdout              | No                        | No                    | Not required      |
| `--check`                         | Mode                 | `<path> is up to date.` on success, or a diff of the changed lines on failure | No                        | No                    | Not required      |

Notes on the table:

- **Exit codes.** Every row exits `0` on success. `--check` exits non-zero when the changelog is missing or out of date; see the [exit code table](README.md#exit-codes) for the full list.
- **Workflow permissions.** Only `--output pull-request` needs write permissions: `contents: write` to push the changelog branch and `pull-requests: write` to open the PR. `issues: write` is optional and only applies labels. The other rows run with `contents: read` (add `pull-requests: read` if PR metadata should be read reliably).
- **Read credentials are a separate question.** “GitHub write auth: not required” does not mean “no credentials”. Every row reads Git history and looks up pull request metadata and release notes through the GitHub API. On a private repository those lookups need a token, and anonymous API quotas are small enough that a public repository can hit the rate limit and fall back to degraded metadata.
- **Nothing to release.** When a run produces no changes — including when `--audience user` filters every change out — each destination logs that and skips its delivery step instead of failing.

Mutually exclusive combinations, enforced by the CLI schema and reported as a usage error:

- `--dry-run` and `--dry-run-json-report` require the default `--output pull-request`; neither can be combined with `--output file` or `--output stdout`.
- `--check` cannot be combined with `--dry-run`, `--dry-run-json-report`, or a non-default `--output` destination.
- `--dry-run-json-report` prints the diagnostics block as JSON and is a variant of `--dry-run`, not a separate destination.
