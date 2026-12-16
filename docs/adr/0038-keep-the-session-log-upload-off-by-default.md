---
number: 38
title: Keep the session log upload off by default
status: accepted
date: 2026-12-16
links:
- target: 23
  kind: amends
---

# Keep the session log upload off by default

## Context and Problem Statement

dsh's `session-log-deepseek` plugin sends the session log with each request to the official DeepSeek API, and its schema defaults `enabled` to `true`. The Harness Profile inherited that default, so the **Upload Session Log when using the official model API** switch on the Plugins tab (ADR 23) started on, and every agent on the official API uploaded its log unless the user turned the switch off. The README and OVERVIEW said the upload was on by default, as in dsh.

The user wants the upload off by default, so that logs reach DeepSeek only when the user turns the switch on.

## Decision Drivers

* No session log should be uploaded unless the user opts in.
* The switch should stay on the Plugins tab, with dsh's name and copy.
* A user who has explicitly turned the upload on or off should keep that choice.

## Considered Options

* Set `session-log-deepseek`'s `enabled` to `false` in the Bundle patch
* Disable dsh's `session-log-deepseek` plugin in the Bundle patch and hide the switch
* Have the Provider Plugin force the upload off in its process environment

## Decision Outcome

Chosen option: "Set `session-log-deepseek`'s `enabled` to `false` in the Bundle patch", because the switch keeps working through dsh's settings service while the inherited default is off.

* The Bundle patch sets the `session-log-deepseek` row's config to `enabled: false`. dsh's settings service reports that value as the base, so the Plugins tab's switch starts off.
* Turning the switch on writes `enabled: true` to the user's profile patch, and turning it off clears the user's value so the inherited `false` applies again. A profile with an explicit `enabled: true` keeps the upload on after the update.
* The README, the OVERVIEW pages, and ADR 23's amended-by link describe the upload as off by default and turned on in the Plugins tab.

### Consequences

* Good, because session logs are not sent to the official DeepSeek API unless the user opts in.
* Bad, because this departs from dsh Web's default, which leaves the upload on.

### Confirmation

The end-to-end test reads the `session-log-deepseek` settings with its value and base both `{ enabled: false }`, writes `enabled: true` to the profile patch, and clears it back to the inherited `false`.

## Pros and Cons of the Options

### Set `session-log-deepseek`'s `enabled` to `false` in the Bundle patch

* Good, because the Plugins tab switch and its copy stay as they are.
* Good, because an explicit user choice in the profile patch still wins.
* Bad, because the profile's base differs from dsh Web's.

### Disable dsh's `session-log-deepseek` plugin in the Bundle patch and hide the switch

* Good, because nothing could turn the upload on.
* Bad, because users could no longer opt in on the Plugins tab.

### Have the Provider Plugin force the upload off in its process environment

* Good, because it would not depend on the profile's patch.
* Bad, because dsh has no environment variable for this plugin, and the switch would still show a value that did not apply.
