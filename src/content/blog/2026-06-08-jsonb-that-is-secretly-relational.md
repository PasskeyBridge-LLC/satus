---
slug: jsonb-that-is-secretly-relational
title: References stored inside JSONB columns
description: A jsonb column can hold IDs that no foreign key checks. satus 0.3.14 plans jsonb as encoded JSON text and has no jsonb_array_of_ids key.
date: 2026-06-08
author: satus.sh
tags: [postgres, jsonb, modeling, seeding]
draft: false
---

A `jsonb` column tells the catalog its type, its nullability, and maybe a default of `'{}'` or `'[]'`. The catalog does not say whether the value is a bag of attributes or a list of IDs that name rows in another table. Seed data that ignores that difference still inserts, because Postgres accepts any parseable JSON.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5)`), `psql` 16.16, Node v24.21.0, and `@passkeybridge/satus@0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgres://postgres:postgres@127.0.0.1:5432/wave1`.

## Two shapes that share one catalog type

The 2026-06-01 corpus audit did not break JSONB columns out as their own metric. A grep of the pinned schemas still finds both shapes:

| Schema | Table | Column | Shape | Names another row? |
| --- | --- | --- | --- | --- |
| listmonk v3.0.0 | `subscribers` | `attribs` | free-form object, default `'{}'` | no |
| penpot 2.4.3 | `comment_thread` | `participants` | set of profile IDs | yes, with no foreign key |
| lemmy 0.19.5 | `activity` | `data` | ActivityPub envelope | yes, as URIs |

penpot declares `participants jsonb NOT NULL` next to real foreign keys `file_id` and `owner_id` ([`0031-add-conversation-related-tables.sql`](https://github.com/penpot/penpot/blob/2.4.3/backend/src/app/migrations/sql/0031-add-conversation-related-tables.sql)). The write site stores a set of `profile.id` values. listmonk declares `subscribers.attribs` as `JSONB NOT NULL DEFAULT '{}'` ([`schema.sql`](https://github.com/knadh/listmonk/blob/v3.0.0/schema.sql)). Same catalog type, different contract.

## Worked schema

```sql
create schema js;

create table js.profile (
  id uuid primary key,
  handle text not null unique
);

create table js.comment_thread (
  id uuid primary key,
  owner_id uuid not null references js.profile(id),
  participants jsonb not null
);

create table js.subscribers (
  id integer generated always as identity primary key,
  attribs jsonb not null default '{}'::jsonb
);
```

`profile.id` and `comment_thread.id` have no default, so the generator has to fill them. `owner_id` is a foreign key, so satus injects it from inserted parent rows. `attribs` has a default, so satus leaves it to Postgres. `participants` has no default, so the generator has to fill it.

Postgres accepts both an object and an array in `participants`. It also accepts a dangling UUID, because there is no foreign key:

```sql
insert into js.profile (id, handle)
values ('00000000-0000-4000-8000-000000000001', 'ada');
insert into js.comment_thread (id, owner_id, participants)
values ('00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000001',
        '{"foo":"bar"}');
insert into js.comment_thread (id, owner_id, participants)
values ('00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000001',
        '["11111111-1111-4111-8111-111111111111"]');
select id, participants from js.comment_thread order by id;
```

```
                  id                  |               participants
--------------------------------------+------------------------------------------
 00000000-0000-4000-8000-000000000002 | {"foo": "bar"}
 00000000-0000-4000-8000-000000000003 | ["11111111-1111-4111-8111-111111111111"]
(2 rows)
```

The second row names a profile that does not exist. The insert still succeeded.

A string that is not JSON fails:

```sql
insert into js.comment_thread (id, owner_id, participants)
values ('00000000-0000-4000-8000-000000000099',
        '00000000-0000-4000-8000-000000000001',
        'participants_1');
```

```
ERROR:  invalid input syntax for type json
DETAIL:  Token "participants_1" is invalid.
```

## What satus 0.3.14 plans for jsonb

[`schema.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/schema.ts) maps `json` and `jsonb` to a JSON string whose description is `A JSON value encoded as a string, for example {"ok":true}.` OpenAI and xAI reject an open object under `strict: true`, which is why the mapping is a string. The 280-character cap used for ordinary strings is not applied to these columns.

The dry-run simulator fills a string column named `participants` with `participants_1`, `participants_2`, and so on ([`simulate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/simulate.ts)). The validator then runs `JSON.parse` on that string ([`validate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/validate.ts)).

```
$ satus generate --dsn "$DATABASE_URL" --schema js --dry-run --rows 5 --profile saas

satus generate
  schema:   js
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     5 per table
  tables:   profile -> subscribers -> comment_thread

  profile                           5 rows  ~$0.0003
  subscribers                       5 rows  ~$0.0003
  comment_thread                    5 rows  ~$0.0004

  estimated cost: $0.0010

  simulating + validating...
  profile . (dry-run)
  subscribers  (dry-run)
  comment_thread . (dry-run)

  findings: 5 error / 0 warn
  error comment_thread.participants          json_invalid       x5  rows[0,1,2+]
         Column "participants" is jsonb but string value is not valid JSON
```

The exit code is 2. `subscribers.attribs` produced no finding because the default kept it out of the generated row. `--json` writes the same five `json_invalid` findings and `"status":"dry_run_invalid"`.

The earlier 0.3.13 mapping asked for an object and the simulator emitted `{}`. That run is recorded in [What satus 0.3.13 fills in for bool, uuid, date, and jsonb](/blog/what-satus-0-3-13-fills-in-for-bool-uuid-date-and-jsonb). 0.3.14 changed the mapping.

## Defaults skip the generator

A second schema gave both JSONB columns a default:

```sql
create table js2.comment_thread (
  id uuid primary key,
  owner_id uuid not null references js2.profile(id),
  participants jsonb not null default '[]'::jsonb
);
create table js2.subscribers (
  id integer generated always as identity primary key,
  attribs jsonb not null default '{}'::jsonb
);
```

```
$ satus generate --dsn "$DATABASE_URL" --schema js2 --dry-run --rows 5 --profile saas

satus generate
  schema:   js2
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     5 per table
  tables:   profile -> subscribers -> comment_thread

  profile                           5 rows  ~$0.0003
  subscribers                       5 rows  ~$0.0003
  comment_thread                    5 rows  ~$0.0004

  estimated cost: $0.0010

  simulating + validating...
  profile . (dry-run)
  subscribers  (dry-run)
  comment_thread . (dry-run)

  ✓ no validation findings across 3 tables
```

The exit code is 0. On a real insert, Postgres would store `'[]'` in `participants` and `'{}'` in `attribs`. Those defaults are valid JSON. They are empty collections. An application that expects participant IDs still sees an empty thread.

## Config keys 0.3.14 actually reads

[`satus.config.json` in 0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/config.ts) accepts `databaseUrl`, `schema`, `profile`, `provider`, `model`, `exclude`, and `telemetry`. A file that also contains a `tables` object with `kind: jsonb_array_of_ids` was loaded for this dry run. Zod strips unknown keys. The dry run printed the same five `json_invalid` findings and exited 2. The shipped binary contains no `jsonb_array_of_ids` string.

| Claim | 0.3.14 result |
| --- | --- |
| `jsonb` planned as encoded JSON text | yes, `schema.ts` |
| Dry run of `participants jsonb not null` with no default | exit 2, `json_invalid` |
| Dry run when `participants` defaults to `'[]'` | exit 0 |
| Per-column override `jsonb_array_of_ids` | ignored; dry run unchanged |
| Foreign key inside JSON | none; Postgres accepted a dangling UUID |

## Finding the columns on a live schema

```sql
select table_schema, table_name, column_name, column_default
from information_schema.columns
where udt_name in ('json', 'jsonb')
  and table_schema not in ('pg_catalog', 'information_schema')
order by table_schema, table_name, column_name;
```

Then sample values. An object with stable keys is usually a bag. An array of UUIDs or integers that also appear in a primary-key column is a relation the catalog cannot see. The array version of the same modeling choice is [Postgres arrays and junction tables for related rows](/blog/arrays-vs-junction-tables).

The published v0.x limits still apply: multi-column `UNIQUE` constraints are not enforced during generation, cross-column arithmetic is not reconciled, and there is no `--seed`, so output is not deterministic.

## References

- penpot `comment_thread.participants`: [`0031-add-conversation-related-tables.sql`](https://github.com/penpot/penpot/blob/2.4.3/backend/src/app/migrations/sql/0031-add-conversation-related-tables.sql)
- listmonk `subscribers.attribs`: [`schema.sql`](https://github.com/knadh/listmonk/blob/v3.0.0/schema.sql)
- lemmy `activity.data`: [`up.sql`](https://github.com/LemmyNet/lemmy/blob/0.19.5/migrations/2020-03-26-192410_add_activitypub_tables/up.sql)
- ActivityPub: [W3C ActivityPub](https://www.w3.org/TR/activitypub/)
- Dry-run gate: [A $0 dry-run that catches FK and constraint bugs before the LLM call](/blog/dry-run-validation)
- Corpus: [`corpus/audit-2026-06-01.json`](https://satus.sh/corpus/audit-2026-06-01.json)

Source-visible and commercially licensed. Not open source. See `LICENSE`.
