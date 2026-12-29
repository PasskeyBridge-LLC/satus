---
slug: a-failed-dry-run-sends-a-fingerprint-only-after-two-opt-ins
title: A failed dry run sends a fingerprint only after two opt-ins
description: A 0.3.14 dry run that exits 2 posted one run record only when telemetry.enabled and share_failure_fingerprints were both true. DO_NOT_TRACK blocked it.
date: 2027-05-14
publishAt: 2027-05-14T09:00:00-04:00
author: satus.sh
tags: [cli, telemetry, ci, seeding]
draft: false
---

On `@passkeybridge/satus@0.3.14`, a dry run that exits 2 posts a run record only when two switches are on: the run record itself, and `telemetry.share_failure_fingerprints`. `DO_NOT_TRACK=1` blocks the post even when the config enables both. A local HTTP sink on `127.0.0.1:8765` counted the posts. `SATUS_API_URL` pointed at that sink.

The privacy pages say telemetry is off unless the user turns it on, and that `DO_NOT_TRACK` wins. This run checks those two sentences against the binary.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7, `psql` 16.16, Node v24.21.0, and `satus` 0.3.14. No provider key was set. The schema was `currencies(id, code char(3) unique)`. `--rows 25` makes every simulated `code` equal `cod`, so the dry run exits 2.

```
$ satus --version
0.3.14
```

| Setup | Sink posts |
| --- | --- |
| Default: no config, `SATUS_TELEMETRY` unset | 0 |
| `SATUS_TELEMETRY=1`, `share_failure_fingerprints` off | 0 |
| Config `enabled` and `share_failure_fingerprints` both true | 1 |
| Same config, `DO_NOT_TRACK=1` | 0 |
| Same config, `SATUS_TELEMETRY=0` | 0 |

## Default: no post

No `satus.config.json`. `SATUS_TELEMETRY` unset. The dry run exited 2. The sink received 0 requests.

```
$ satus generate --dry-run --rows 25
```

```
  findings: 24 error / 0 warn
  error currencies.code                      unique_duplicate   x24  rows[1,2,3+]
         Duplicate value in UNIQUE column "code" within the same batch
```

`SATUS_TELEMETRY=1` without `share_failure_fingerprints` also posted 0 times on the same failing dry run.

## Both config flags on

```json
{
  "databaseUrl": "postgresql://postgres:postgres@127.0.0.1:5432/april_dev",
  "telemetry": { "enabled": true, "share_failure_fingerprints": true }
}
```

```
$ satus generate --dry-run --rows 25
```

The process exited 2. The sink received one POST to `/api/public/cli/run`:

```
{"id":"5bed8755-3aa5-48fa-b32a-2604feeec1f4","cli_version":"0.3.14","environment":"dev","profile":"saas","provider":"openai","model":"gpt-6-luna","table_count":1,"status":"failed","error_class":"dry_run_validation_failed","schema_fingerprint":"1e823d940f43bcb5f81b915917b976dfc96121d68ef917f8cec4ddbf720b36e1","validator_class":"unique_duplicate","invocation_sequence":["generate","--dry-run","--rows"]}
```

The payload has no table name, no column name, and no row value. `invocation_sequence` keeps flag names and drops flag values.

## DO_NOT_TRACK wins

The same config, with `DO_NOT_TRACK=1`:

```
$ DO_NOT_TRACK=1 satus generate --dry-run --rows 25
```

The process exited 2. The sink received 0 requests. `SATUS_TELEMETRY=0` with that config also posted 0 times.

A successful dry run on this fixture is the wrong probe: `--rows 3` still exits 2 because three `cod` values already collide. The sink still received 0 posts on that run when telemetry was left at the default.

References: [`telemetry.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/telemetry.ts) and [the 7 May fingerprint post](/blog/schema-fingerprints-ignore-column-names-and-nullability).
