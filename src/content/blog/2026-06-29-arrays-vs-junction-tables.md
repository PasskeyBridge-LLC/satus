---
slug: arrays-vs-junction-tables
title: Postgres arrays and junction tables for related rows
description: pagila stores film.special_features as text[]. satus 0.3.14 plans _text as an array. Use a junction when elements name other rows.
date: 2026-06-29
author: satus.sh
tags: [postgres, modeling, seeding]
draft: false
---

Postgres array types, GIN indexes, and operators such as `@>`, `&&`, `ANY`, and `unnest` make a `text[]` column cheap to declare. The modeling question is whether any element names a row in another table. If it does, the array is a foreign key with no constraint.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5)`), `psql` 16.16, Node v24.21.0, and `@passkeybridge/satus@0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set.

## When an array is the right column

An array earns its place when the elements are scalars, the set stays small, and every read loads the whole array with the parent row.

pagila's `film.special_features` is that shape. On the local pagila fixture:

```sql
select table_name, column_name, data_type, udt_name
from information_schema.columns
where table_schema = 'public' and data_type = 'ARRAY'
order by 1, 2;
```

```
 table_name |   column_name    | data_type | udt_name
------------+------------------+-----------+----------
 film       | special_features | ARRAY     | _text
(1 row)
```

The values are labels such as Trailers and Commentaries. They are not rows in another table. The [pagila schema](https://github.com/devrimgunduz/pagila/blob/master/pagila-schema.sql) is the source of that column. listmonk stores free-form tags the same way on `lists.tags` and `campaigns.tags` ([`schema.sql`](https://github.com/knadh/listmonk/blob/v3.0.0/schema.sql)).

## When the array is a hidden relation

```sql
create table arr.thread (
  id integer generated always as identity primary key,
  participants uuid[] not null
);
```

Nothing in that declaration says each UUID exists in a `profile` table. Delete a profile and the array keeps the UUID. "Which threads include this profile" needs `participants @> ARRAY[$1]::uuid[]` and usually a GIN index ([GIN](https://www.postgresql.org/docs/17/gin.html)). There is no `ON DELETE CASCADE`. The JSONB form of the same gap is [References stored inside JSONB columns](/blog/jsonb-that-is-secretly-relational).

A junction table puts the constraint back:

```sql
create table thread_participant (
  thread_id  integer not null references comment_thread(id) on delete cascade,
  profile_id uuid    not null references profile(id)        on delete cascade,
  added_at   timestamptz not null default now(),
  primary key (thread_id, profile_id)
);
```

Per-element metadata, uniqueness, and `GROUP BY` over the element all land on ordinary columns. Postgres arrays do not enforce element uniqueness: `ARRAY['x','x']` is a valid `text[]`.

## Catalog names and a worked schema

```sql
create schema arr;

create table arr.film (
  id integer generated always as identity primary key,
  title text not null,
  special_features text[] not null
);

create table arr.thread (
  id integer generated always as identity primary key,
  participants uuid[] not null
);
```

```
 table_name |   column_name    | data_type | udt_name
------------+------------------+-----------+----------
 film       | id               | integer   | int4
 film       | title            | text      | text
 film       | special_features | ARRAY     | _text
 thread     | id               | integer   | int4
 thread     | participants     | ARRAY     | _uuid
(5 rows)
```

`information_schema.columns` reports `data_type` `ARRAY` and `udt_name` `_text` or `_uuid`. Postgres array literal syntax and the constructors are in [Arrays](https://www.postgresql.org/docs/17/arrays.html).

A scalar string is the wrong wire format for `text[]`:

```sql
insert into arr.film (title, special_features)
values ('film_1', array['special_features_1']);
insert into arr.film (title, special_features)
values ('film_2', 'special_features_2');
```

```
INSERT 0 1
ERROR:  malformed array literal: "special_features_2"
DETAIL:  Array value must start with "{" or dimension information.
```

## What satus 0.3.14 does with arrays

[`schema.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/schema.ts) treats `typcategory` `A` as an array and maps the element type. `_text` becomes `{ type: "array", items: { type: "string" } }`. `_uuid` becomes an array of UUID strings. The dry-run simulator emits one to three elements, deterministic on the row index ([`simulate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/simulate.ts)). The writer passes a JavaScript array through to `pg` ([`writer.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/writer.ts)).

```
$ satus generate --dsn "$DATABASE_URL" --schema arr --dry-run --rows 5 --profile saas

satus generate
  schema:   arr
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     5 per table
  tables:   film -> thread

  film                              5 rows  ~$0.0004
  thread                            5 rows  ~$0.0003

  estimated cost: $0.0007

  simulating + validating...
  film . (dry-run)
  thread . (dry-run)

  ✓ no validation findings across 2 tables
```

The exit code is 0. `--json` reports `"status":"dry_run"` and an empty findings list. The dry run does not print the simulated arrays.

The simulator rules above produce these first three `film` rows. Inserting them succeeds:

```
 id |  title  |                       special_features
----+---------+---------------------------------------------------------------
  1 | title_1 | {special_features_1}
  2 | title_2 | {special_features_11,special_features_12}
  3 | title_3 | {special_features_21,special_features_22,special_features_23}
(3 rows)
```

The matching `uuid[]` values use the simulator's deterministic UUIDs, including `00000000-0000-4000-8000-000000000001` on row 0. Those UUIDs do not have to exist in any other table. The dry run still exits 0.

A one-table copy of pagila's `film` shape, with `special_features text[]`, also exits 0:

```
$ satus generate --dsn "$DATABASE_URL" --schema public --dry-run --rows 5 --profile saas
  tables:   film
  ✓ no validation findings across 1 tables
```

0.3.13 planned array `udt_name`s as strings. The 0.3.14 changelog records the array mapping as a fix. A dry run on 0.3.14 is the check that the installed binary has that mapping.

## Decision table

| Question | Array | Junction |
| --- | --- | --- |
| Do elements name rows in another table? | no | yes |
| Will an element ever carry a timestamp, actor, or status? | no | yes |
| Will you `GROUP BY` the element across many rows? | no | yes |
| Must the database enforce uniqueness or order inside the set? | no | yes |
| Is the set bounded, scalar, and read with the parent? | yes | no |
| Is order part of the value (a short sequence of labels)? | yes | no |

`satus.config.json` in 0.3.14 has no per-column generator override. Arrays do not need one: the planner already emits arrays.

The published v0.x limits still apply: multi-column `UNIQUE` constraints are not enforced during generation, cross-column arithmetic is not reconciled, and there is no `--seed`, so output is not deterministic.

## References

- pagila `film.special_features`: [`pagila-schema.sql`](https://github.com/devrimgunduz/pagila/blob/master/pagila-schema.sql)
- listmonk tags: [`schema.sql`](https://github.com/knadh/listmonk/blob/v3.0.0/schema.sql)
- PostgreSQL arrays: [Postgres 17 §8.15](https://www.postgresql.org/docs/17/arrays.html)
- GIN: [Postgres 17 §70](https://www.postgresql.org/docs/17/gin.html)
- JSONB form of the hidden relation: [References stored inside JSONB columns](/blog/jsonb-that-is-secretly-relational)
- Dry-run gate: [A $0 dry-run that catches FK and constraint bugs before the LLM call](/blog/dry-run-validation)

Source-visible and commercially licensed. Not open source. See `LICENSE`.
