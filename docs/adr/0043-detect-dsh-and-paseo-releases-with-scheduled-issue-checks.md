---
number: 43
title: Detect dsh and Paseo releases with scheduled issue checks
status: accepted
date: 2026-12-19
---

# Detect dsh and Paseo releases with scheduled issue checks

## Context and Problem Statement

Paseo Harness depends on two upstream products that change without notice: the dsh Managed Runtime, pinned by `MANAGED_DSH_VERSION` in `packages/provider/server/runtime/pins.ts` (ADR 10, ADR 29), and Paseo, whose plugin SDK is pinned as `@getpaseo/plugin` in `packages/provider/package.json`. A new dsh version can change Bundle APIs, settings schemas, or runtime behavior and requires a new lock and compatibility work; a new Paseo release can change plugin APIs or behavior.

Finding those releases by hand means nobody notices an update until a user reports a problem. `paseo-plugin-zcode-provider`, a provider plugin by the same author, already runs scheduled release checks that open a GitHub issue for each new upstream release and treat the issue history as the notification state.

## Decision Drivers

* New dsh and Paseo releases should surface as issues without manual polling.
* The comparison baseline should come from the existing pins, not a second copy.
* Re-running a workflow, or closing an issue, must not create duplicate issues.
* Use the standard GitHub token with minimal permissions and no extra state storage.
* dsh notifications should follow the npm `latest` release channel that setup installs, not every alpha version.
* Failure to fetch or parse an upstream source should fail the workflow rather than silently miss a release.

## Considered Options

* Scheduled workflows with a script per product, creating GitHub issues as notification history
* One scheduled workflow with one combined script
* Store the last-seen versions in a state file or branch

## Decision Outcome

Chosen option: "Scheduled workflows with a script per product, creating GitHub issues as notification history", because each product has its own release source and cadence, and the existing pins already define what support has been applied, so no notification state has to be stored.

* `.github/workflows/dsh-release-check.yml` and `.github/workflows/paseo-release-check.yml` run daily on separate cron schedules and on `workflow_dispatch`, with `contents: read` and `issues: write` permissions and a concurrency group per product.
* `scripts/check-dsh-releases.ts` compares `MANAGED_DSH_VERSION` with the `latest` dist-tag of `@deepseek-ai/dsh` from the npm registry, combines the GitHub release notes of every `dsh-v<version>` release from the pinned version up to that latest version, and opens an issue titled `Update dsh to <version>` with the label `upstream:dsh`. The issue names `MANAGED_DSH_VERSION` and `bun run lock:dsh`.
* `scripts/check-paseo-releases.ts` reads `https://paseo.sh/changelog`, keeps stable releases as `paseo-plugin-zcode-provider` does, compares them with `@getpaseo/plugin` in `packages/provider/package.json`, and opens an issue titled `Support Paseo <version>` with the label `upstream:paseo`.
* Both scripts share `scripts/releases/common.ts`. They fetch having verified the version is exact SemVer, order candidates oldest first, and detect an existing issue by exact title or the marker `<!-- paseo-harness:<product>-release:<version> -->` across open and closed issues, excluding pull requests. `gh api --paginate --slurp` lists issues and `gh issue create` creates them with each product's label. The labels are repository settings and are not created by the workflows. A failure in fetching, parsing, listing, or creating fails the run; a later run resumes without duplicating earlier issues.
* `bun run check:dsh-releases -- --dry-run` and `bun run check:paseo-releases -- --dry-run` preview candidates without GitHub access. Without `--dry-run`, `GH_TOKEN` and `GITHUB_REPOSITORY` are required.

### Consequences

* Good, because new dsh and Paseo releases become visible without manual polling, and updating the pins automatically changes the next comparison baseline.
* Good, because issues created by the checks can be filtered by the `upstream:dsh` or `upstream:paseo` label.
* Good, because there is no state file or external service; open and closed issues both prevent repeated notifications, and the standard GitHub token with narrow permissions is enough.
* Good, because dsh checks the npm `latest` tag that ADR 10 and ADR 29 install, so alpha-channel versions do not open issues that are not upgrade targets.
* Bad, because the checks depend on the npm dist-tags endpoint, GitHub Releases API, and `paseo.sh/changelog` HTML; a structural change in any source requires updating the script.
* Bad, because closing an issue without updating the pin suppresses that version until a newer release appears, as in the ZCode check.

### Confirmation

Unit tests in `scripts/releases.test.ts` run in `bun run test` and cover exact version validation, SemVer ordering, Paseo changelog parsing and stable filtering, dsh npm and GitHub reading, duplicate detection across issue states, product label assignment in issue drafts and `gh issue create` arguments, partial failure resumption, dry runs, and HTTP failures. Dry runs against the live sources reported the newer dsh `0.3.0-rc.4` and Paseo `0.18.2` candidates without creating issues.

## Pros and Cons of the Options

### Scheduled workflows with a script per product, creating GitHub issues as notification history

* Good, because each product keeps its own source, schedule, and failure domain.
* Good, because titles and markers make issues both searchable and idempotent.
* Bad, because two scripts and two workflows duplicate some structure compared with one combined check.

### One scheduled workflow with one combined script

* Good, because the repository has one workflow and one schedule to maintain.
* Bad, because one product's source outage delays or fails the other product's check.
* Bad, because the workflow mixes two products whose release channels and baselines differ.

### Store the last-seen versions in a state file or branch

* Good, because notification state would be independent of the issue tracker.
* Bad, because it duplicates the pins and needs a writable storage location and its own failure handling.
* Bad, because deleting state would resend all old notifications.

## More Information

The implementation follows the release-check pattern of `paseo-plugin-zcode-provider`, adapted to Bun scripts in this repository. The check tracks only the stable Paseo channel and the npm `latest` dsh channel; the changelog or release source should be revisited if upstream changes how it publishes releases.
