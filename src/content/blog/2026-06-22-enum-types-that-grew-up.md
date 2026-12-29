---
slug: enum-types-that-grew-up
title: Postgres enum changes and satus enum handling
description: Postgres stores enum labels in pg_enum. satus 0.3.14 reads those labels, and a dry run on order_status exits 0.
date: 2026-06-22
author: satus.sh
tags: [postgres, enums, schema, seeding]
draft: false
---

Postgres stores each enum label as a row in `pg_enum`. Comparison uses `enumsortorder`, a `real`. `ALTER TYPE ... ADD VALUE` appends or inserts a label. A new label cannot be used in the same transaction that added it. There is no `DROP VALUE`.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5)`), `psql` 16.16, Node v24.21.0, and `@passkeybridge/satus@0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgres://postgres:postgres@127.0.0.1:5432/wave1`.

A 0.3.12 write-up of the same column is [What satus 0.3.12 does with a Postgres enum column](/blog/what-satus-0-3-11-does-with-an-enum-column). That binary mapped an enum to an unconstrained string. 0.3.14 reads the labels.

## Create the type

```sql
create schema en;
create type en.order_status as enum ('pending', 'paid', 'shipped');

create table en.orders (
  id integer generated always as identity primary key,
  status en.order_status not null,
  created_at timestamptz not null
);
```

```sql
select e.enumlabel, e.enumsortorder
from pg_enum e
join pg_type t on t.oid = e.enumtypid
join pg_namespace n on n.oid = t.typnamespace
where n.nspname = 'en' and t.typname = 'order_status'
order by e.enumsortorder;
```

```
 enumlabel | enumsortorder
-----------+---------------
 pending   |             1
 paid      |             2
 shipped   |             3
(3 rows)
```

Postgres documents enum types in [Enumerated Types](https://www.postgresql.org/docs/current/datatype-enum.html) and `ADD VALUE` in [ALTER TYPE](https://www.postgresql.org/docs/current/sql-altertype.html).

## What satus 0.3.14 does

`satus introspect` prints `error: unknown command 'introspect'` and exits 1. `satus plan` prints `error: unknown command 'plan'` and exits 1. The commands that exist are `init`, `generate`, `activate`, and `whoami`.

Introspection joins `pg_enum` and returns labels in `enumsortorder` ([`introspect.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/introspect.ts)). The row schema maps an enum column to a JSON string and, when labels were returned, sets `enum` to that list ([`schema.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/schema.ts)). The dry-run simulator cycles through those labels ([`simulate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/simulate.ts)). The validator rejects a string that is not in the list ([`validate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/validate.ts)).

```
$ satus generate --dsn "$DATABASE_URL" --schema en --dry-run --rows 6 --profile saas

satus generate
  schema:   en
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     6 per table
  tables:   orders

  orders                            6 rows  ~$0.0005

  estimated cost: $0.0005

  simulating + validating...
  orders . (dry-run)

  ✓ no validation findings across 1 tables
```

The exit code is 0. If the simulator still emitted `status_1`, the 0.3.14 validator would report `enum_label` and the dry run would exit 2. Exit 0 is the live check that the labels reached the simulator.

Inserting the old string fallback still fails. Inserting a real label succeeds:

```sql
insert into en.orders (status, created_at)
values ('status_1', timestamptz '2026-12-28 00:00+00');
insert into en.orders (status, created_at)
values ('pending', timestamptz '2026-12-28 00:00+00');
```

```
ERROR:  invalid input value for enum en.order_status: "status_1"
INSERT 0 1
```

The first three labels, inserted in simulator order, round-trip:

```
 id | status  |       created_at
----+---------+------------------------
  1 | pending | 2026-01-01 00:00:00+00
  2 | paid    | 2025-12-31 00:00:00+00
  3 | shipped | 2025-12-30 00:00:00+00
(3 rows)
```

A column whose name contains `status` still gets the description `A status keyword. Prefer values typical for the domain (active, pending, archived, etc.).` When labels are present, the JSON Schema `enum` list is the constraint the simulator and a structured-output provider see.

## ADD VALUE

One label per statement. `BEFORE` and `AFTER` place it. In this catalog, adding `authorized` before `paid` stored `enumsortorder` 1.5. Adding `draft` before the first label stored 0. Appending `archived` stored 4.

```sql
alter type en.order_status add value 'authorized' before 'paid';
alter type en.order_status add value 'draft' before 'pending';
alter type en.order_status add value 'archived';
```

```
 enumlabel  | enumsortorder
------------+---------------
 draft      |             0
 pending    |             1
 authorized |           1.5
 paid       |             2
 shipped    |             3
 archived   |             4
(6 rows)
```

A new label cannot be used in the transaction that added it:

```
BEGIN
ALTER TYPE
ERROR:  unsafe use of new value "held" of enum type en.order_status
HINT:  New enum values must be committed before they can be used.
ROLLBACK
```

```sql
alter type en.order_status drop value 'archived';
```

```
ERROR:  dropping an enum value is not implemented
```

Removing a label means a new type and a table rewrite.

After those three labels were committed, the same dry run still exits 0:

```
$ satus generate --dsn "$DATABASE_URL" --schema en --dry-run --rows 6 --profile saas
  ✓ no validation findings across 1 tables
```

satus re-reads `pg_enum` on each run, so a label added and committed before the run is in the list.

To assign existing rows across every current label:

```sql
update orders
set status = (enum_range(null::en.order_status))[
  1 + (id - 1) % cardinality(enum_range(null::en.order_status))
];
```

`enum_range` returns labels in sort order, including labels added after the type was created.

## Summary

| Step | Result on 0.3.14 |
| --- | --- |
| Dry run, three labels | exit 0, no findings |
| Insert `'status_1'` | Postgres error, invalid enum value |
| Insert `'pending'` | `INSERT 0 1` |
| `ADD VALUE` then commit, dry run again | exit 0 |
| Use a new label in the adding transaction | `unsafe use of new value` |
| `DROP VALUE` | `dropping an enum value is not implemented` |
| `satus introspect` / `satus plan` | unknown command, exit 1 |

If `status` has a default, `schema.ts` omits the column from the generated insert and Postgres applies the default.

The published v0.x limits still apply: multi-column `UNIQUE` constraints are not enforced during generation, cross-column arithmetic is not reconciled, and there is no `--seed`, so output is not deterministic.

## References

- PostgreSQL, [Enumerated Types](https://www.postgresql.org/docs/current/datatype-enum.html)
- PostgreSQL, [ALTER TYPE](https://www.postgresql.org/docs/current/sql-altertype.html)
- 0.3.12 behavior: [What satus 0.3.12 does with a Postgres enum column](/blog/what-satus-0-3-11-does-with-an-enum-column)
- Dry-run gate: [A $0 dry-run that catches FK and constraint bugs before the LLM call](/blog/dry-run-validation)
- CHECK constraints, which the dry-run validator still skips: [Check constraints that lie](/blog/check-constraints-that-lie)

Source-visible and commercially licensed. Not open source. See `LICENSE`.
