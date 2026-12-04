# Releasing wywa

`.github/workflows/release.yml` builds the six npm packages, checks them, installs them on clean machines and publishes them. Nothing has been published. A real publish needs the owner's setup below, then a `v*` tag.

## What a run does

| Job | Runs on | What it does |
|---|---|---|
| plan | `CI_RUNS_ON` when a maintainer sets it, else ubuntu-latest | Reads the version from `cli/package.json`. On a tag, the tag must be `v<version>`. A real publish needs a `v*` tag and a passed `Checks` run for the same commit |
| mac | `CI_MAC_RUNS_ON` when a maintainer sets it, else macos-latest | `wywa-darwin-arm64` and `wywa-darwin-x64` |
| linux | `CI_RUNS_ON` when a maintainer sets it, else ubuntu-latest | `wywa-linux-x64` and `wywa-linux-arm64` with cargo-zigbuild, and `wywa` itself |
| windows | windows-latest | `wywa-win32-x64` with MSVC, as `Checks`' `windows-e2e` builds it, and a check that its binaries import no Visual C++ runtime (they are linked with `+crt-static`) |
| check | `CI_RUNS_ON` when a maintainer sets it, else ubuntu-latest | `scripts/release/check-packages.mjs` checks that the packages agree on the version, supported platforms and licence, and point to `wywa-dev/wywa`. It checks each platform's `os`, `cpu` and binaries against its name. Uploads `npm-packages` with `SHA256SUMS` |
| smoke | ubuntu-latest, ubuntu-24.04-arm, macos-latest, macos-15-intel, windows-latest | `scripts/release/smoke.mjs` installs `wywa` and that machine's platform package from the tarballs with no registry, under Node 18, then runs `npx wywa --help` and a full run on a synthetic home |
| dry-run | `CI_RUNS_ON` when a maintainer sets it, else ubuntu-latest | `npm publish --dry-run` for each package, platform packages first |
| publish | ubuntu-latest | `npm publish` in the same order, skipping any version already on the registry |

The two build jobs pin Rust with `RUSTUP_TOOLCHAIN` and build into `~/.cache/agent-wrapped/release-mac` or `release-linux` (`WYWO_BUILD_CACHE`), so they never share a folder with local builds or the `Checks` jobs.

A dry run, at any time: **Actions → Release → Run workflow** on `main`, with "dry run" ticked (the default), or `gh workflow run release.yml --ref main`. It publishes nothing.

## How a publish authenticates

The publish job uses npm's [trusted publishing](https://docs.npmjs.com/trusted-publishers): npm trusts this workflow file in this repository, and the job proves it is that workflow with a short-lived OIDC token from GitHub (`id-token: write`). No npm token exists anywhere, so none can leak.

- Trusted publishing works only on **GitHub-hosted runners**; self-hosted runners are not supported yet ([npm docs](https://docs.npmjs.com/trusted-publishers#supported-cicd-providers)). The publish job therefore runs on `ubuntu-latest` and publishes the tarballs the build jobs made.
- It needs npm 11.5.1 or later ([same page](https://docs.npmjs.com/trusted-publishers)); `publish.mjs` stops on an older one.
- **Provenance** comes with it, without `--provenance`, only when the source repository is **public** ([trusted publishing](https://docs.npmjs.com/trusted-publishers#automatic-provenance-generation), [provenance](https://docs.npmjs.com/generating-provenance-statements#provenance-limitations)). From a private repository the packages would publish without it.
- `cli/package.json` sets `repository.url` for `wywa` and every platform package. The check job expects `git+https://github.com/wywa-dev/wywa.git`. A real publish also checks that the URL names the repository running the workflow.
- npm cannot publish the **first** version of a package through trusted publishing, and a trusted publisher can only be added to a package that already exists ([npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust#prerequisites), [npm/cli#8544](https://github.com/npm/cli/issues/8544)). The first version of each name is published by hand, below.

## Before the first real publish

1. **Licence.** MIT, in `LICENSE`, and every `package.json` and `Cargo.toml` says so. `build.sh` copies `LICENSE` into every package. A real publish stops while a package names no licence, uses npm's word for none, or has no `LICENSE`; a dry run lists the same blockers and goes on.
2. **Publish from the public repository.** Leave `CI_RUNS_ON` and `CI_MAC_RUNS_ON` unset so every job runs on GitHub's free runners. A fork's pull request can run its own workflow on any self-hosted runner the repository has. [Public repository](https://github.com/wywa-dev/wywa)
3. **npm account.** Turn on two-factor authentication. Trusted publishing and `npm trust` need it.
4. **Claim the six npm package names.** `wywa`, `wywa-darwin-arm64`, `wywa-darwin-x64`, `wywa-linux-x64`, `wywa-linux-arm64`, `wywa-win32-x64`. Publish a placeholder `0.0.0` of each from your own machine, logged in with `npm login`:

   ```sh
   repo_url=$(node -p 'require("./cli/package.json").repository.url')
   cd "$(mktemp -d)"
   for n in wywa-darwin-arm64 wywa-darwin-x64 wywa-linux-x64 wywa-linux-arm64 wywa-win32-x64 wywa; do
     mkdir "$n" && printf '{"name":"%s","version":"0.0.0","description":"while you were away: not released yet","license":"MIT","repository":{"type":"git","url":"%s"}}\n' "$n" "$repo_url" > "$n/package.json"
     (cd "$n" && npm publish --access public)
   done
   ```

   If npm refuses a name, you find out now rather than on launch day. Until 0.1.0 is out, `npx wywa` finds the placeholder and stops with "could not determine executable to run". The alternative is publishing 0.1.0 itself by hand from a dry run's `npm-packages` artifact (`npm publish <file> --access public` for each, platform packages first, after `shasum -a 256 -c SHA256SUMS`); that version then has no provenance.

   On 3 December 2026 npm refused `wywo` with 403 "Package name too similar to existing package yo". The previous release plan used `whileyouwereout` and five `wywo-<os>-<cpu>` packages. npm had accepted those platform placeholders. The current release uses `wywa` and five `wywa-<os>-<cpu>` packages.
5. **A trusted publisher on each of the six packages** (`wywa` and the five `wywa-<os>-<cpu>` packages; the repository is `wywa-dev/wywa`), within two days before the first tag: npm drops a configuration that has not published within two days ([expiry](https://docs.npmjs.com/trusted-publishers#trusted-publisher-configuration-expiry)). On npmjs.com, each package → Settings → Trusted publishing → GitHub Actions:

   | Field | Value |
   |---|---|
   | Organization or user | `wywa-dev` |
   | Repository | `wywa` |
   | Workflow filename | `release.yml` |
   | Environment | `npm` |
   | Allowed actions | tick **npm publish**. Configurations made since 3 September 2026 allow only `npm stage publish` unless you do |

   With npm 11.15.0 or later, use `npm trust github <package> --file release.yml --repo wywa-dev/wywa --env npm --allow-publish --yes` for each package.
   Once a publish has worked, set each package's Publishing access to "Require two-factor authentication and disallow tokens".
6. **GitHub, in the publishing repository.** The publish job runs in an environment called `npm`, which GitHub creates on first use. In a public repository, add yourself as its required reviewer (Settings → Environments → npm) so a pushed tag waits for your click before anything reaches npm, and limit its deployment tags to `v*`. A ruleset that lets only you create `v*` tags stops anyone else starting a release. On a private repository, GitHub's Free, Pro and Team plans have no required reviewers ([environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)).

## Publishing a version

1. Set `"version"` and all five `optionalDependencies` to the same version in `cli/package.json`. Commit to `main` and wait for `Checks` to pass on that commit.
2. `git tag v<version> && git push origin v<version>`. The run builds, checks and smoke-tests, then publishes the platform packages and then `wywa`. A version with a hyphen, such as `0.2.0-rc.1`, goes out under the `next` dist-tag instead of `latest`.
3. If it stops partway, re-run the failed jobs, or run the workflow on the tag with "dry run" unticked. Versions already on npm are skipped, so `wywa` still goes out last.

## Adding a platform

Add its Rust target to the `*_TARGETS` line of the job in `release.yml` that can build it (or a new job, as `windows` is), the package to `optionalDependencies` in `cli/package.json`, the platform to `SUPPORTED` in `cli/lib/bins.js`, and a row to the smoke matrix. Claim the name and add its trusted publisher as in steps 4 and 5. The check job fails until all of these agree.

## The public repository

This repository began as a one-commit export of an earlier private working repository. That repository's history stays private, because it holds identifying test data, and nothing here depends on it.

`scripts/release/export-public.sh` made that first commit, and it and its privacy scan stay so any tree can be checked before it is published:

```sh
sh scripts/release/export-public.sh [revision]   # default HEAD
```

Put private terms in `~/.config/agent-wrapped/private-terms`, one per line, before running the export. `WYWO_PRIVATE_TERMS` also accepts a comma-separated list.

It writes a new git repository with one commit to `~/.cache/agent-wrapped/public-export/<short sha>/`, never adds a remote and never pushes. `INCLUDE` at the top of the script lists what goes in: the product folders, `Makefile`, `scripts/`, `.github/workflows/`, `lefthook.yml`, `AGENTS.md`, `docs/SPEC.md`, `EVIDENCE.md`, the verify skill (`.agents/`, `.claude/`), `surface/feed-check/stars.ts` (the one prototype file the checks call), `README.md`, this file, `.gitignore` and `LICENSE`.

It refuses, and makes no repository, when there is no `LICENSE` or when `scripts/release/scan-public.mjs` finds any of: a home path other than the fixtures' placeholders; the owner's GitHub username, first name, host name, or a name or email from this repo's commits; an email address that is not a placeholder; a Tailscale name or address; words that tie a history or machine to the person who runs this repo; npm's word for "no licence" anywhere; a workflow that could run on a self-hosted runner without a repo variable set on purpose; a data or media file identical to one in `~/.cache/agent-wrapped/`; a recap that `fixtures/gen.ts` does not write; or a file `scripts/release/synthetic-assets.json` lists that its command does not remake byte for byte. That list is how a synthetic image or golden file is proven: `share-link/home/wide.png` is `wywo-render cards fixtures/recap.sample.json`'s wide card, and the scan builds `wywo-render` from the tree, renders it and compares. It also refuses a binary file (any NUL byte, or not UTF-8) that list does not remake and `scripts/release/pinned-binaries.json` does not pin by SHA-256 with its licence and source (the fonts, the reviewed story frames, test fixtures); a name or home path that a text file holds only encoded, as base64 or base64url of 16 or more characters, hex, percent-escapes or `\x`/`\u` escapes; a generated module `scripts/release/generated-modules.json` lists that its generator, run on the tree, does not make byte for byte, or whose declared fields do not decode canonically to their declared, remade or pinned files (only those fields are left out of the text scan); a base64 run of 64 or more characters in any other `*.gen.mjs`; and a binary with a copy anywhere in `~/.cache/agent-wrapped`, whatever its name or path. A binary is searched where it can hold words and not in its compressed pixels or samples, whose bytes spell words and addresses by chance (`scripts/release/media-text.mjs`): every JPEG segment (EXIF, XMP, ICC and comments among them, between scans too) but not the scan data after SOS, and any bytes after EOI; every PNG chunk but IDAT, with tEXt, iTXt, zTXt and iCCP decompressed, and any bytes after IEND; every MP4 box but `mdat`; a WOFF2's name, `meta`, `post` and `SVG ` tables (gzipped SVG documents decompressed) and its metadata (decompressed) and private blocks, with every table, block and record bounds-checked and the font stream wholly claimed by its tables. Each place is read as latin1, UTF-8 and UTF-16. Any other binary is searched whole. One that starts with one of those formats' signatures but does not parse, or whose compressed text would decompress past 8 MiB in all, is searched whole and refused until someone looks at it. An MP4 with a text, subtitle, caption or timed-metadata track is refused too, since that track's words sit in `mdat`, which is not read.
