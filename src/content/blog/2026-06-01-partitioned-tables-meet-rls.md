---
slug: partitioned-tables-meet-rls
title: Row-level security on partitioned Postgres tables
description: ENABLE ROW LEVEL SECURITY on a partitioned parent leaves each child with its own flag. satus 0.3.14 seeds the parent and prints no RLS warning.
date: 2026-06-01
author: satus.sh
tags: [postgres, rls, partitioning, seeding]
draft: false
---

`ENABLE ROW LEVEL SECURITY` on a partitioned parent does not enable RLS on the partitions. Each partition is a table with its own `pg_class.relrowsecurity` flag. Policies attached to the parent apply to queries that go through the parent. A query aimed at a child sees only that child's policies.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5)`), `psql` 16.16, Node v24.21.0, and `@passkeybridge/satus@0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgres://postgres:postgres@127.0.0.1:5432/wave1`.

```sql
select version();
```

```
 PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit
(1 row)
```

```
$ npm view @passkeybridge/satus version
0.3.14
$ satus --version
0.3.14
```

## The schema

A range-partitioned events table, with RLS enabled and forced on the parent only:

```sql
create schema part2;

create table part2.events (
  id          bigint generated always as identity,
  tenant_id   uuid    not null,
  occurred_at timestamptz not null,
  note        text    not null
) partition by range (occurred_at);

create table part2.events_2026_05 partition of part2.events
  for values from ('2026-05-01') to ('2026-06-01');
create table part2.events_2026_06 partition of part2.events
  for values from ('2026-06-01') to ('2026-07-01');

alter table part2.events enable row level security;
alter table part2.events force row level security;

create policy tenant_isolation on part2.events
  using (tenant_id = current_setting('app.tenant_id')::uuid)
  with check (tenant_id = current_setting('app.tenant_id')::uuid);
```

The catalog after those statements:

```sql
select c.relname, c.relkind, c.relispartition, c.relrowsecurity, c.relforcerowsecurity,
       (select count(*) from pg_policy p where p.polrelid = c.oid) as policies
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'part2' and c.relkind in ('r','p')
order by c.relname;
```

```
    relname     | relkind | relispartition | relrowsecurity | relforcerowsecurity | policies
----------------+---------+----------------+----------------+---------------------+----------
 events         | p       | f              | t              | t                   |        1
 events_2026_05 | r       | t              | f              | f                   |        0
 events_2026_06 | r       | t              | f              | f                   |        0
(3 rows)
```

The parent has `relkind` `p`, RLS on, FORCE on, and one policy. Each child has `relispartition` true, RLS off, FORCE off, and zero policies. Postgres documentation is explicit that policies are per table ([CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html)). Superusers and roles with `BYPASSRLS` skip row security. Table owners skip it unless `FORCE ROW LEVEL SECURITY` is set ([Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

## Direct access to a partition

Two rows were inserted through the parent, one tenant per month. Role `wave1_app` then connected with `app.tenant_id` set to tenant A:

```
              tenant_id               |      occurred_at
--------------------------------------+------------------------
 aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa | 2026-05-15 00:00:00+00
(1 row)
```

The same role, same setting, reading the June partition directly:

```
              tenant_id               |      occurred_at
--------------------------------------+------------------------
 bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb | 2026-06-15 00:00:00+00
(1 row)
```

That June row belongs to tenant B. The parent policy did not apply. A direct insert of tenant B into the May partition succeeded:

```
INSERT 0 1
              tenant_id
--------------------------------------
 aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
 bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb
(2 rows)
```

| Access path | Parent policy enforced? | Child RLS in this schema |
| --- | --- | --- |
| `SELECT` from `part2.events` | yes | children have RLS off |
| `INSERT` into `part2.events` (routed) | yes | children have RLS off |
| `SELECT` from `part2.events_2026_06` | no | RLS off, both tenants visible to a role that can read the child |
| `INSERT` into `part2.events_2026_05` | no | RLS off, insert of the other tenant succeeded |

After `ENABLE` and `FORCE ROW LEVEL SECURITY` on the children, still with no child policies, the same `wave1_app` session counted 0 rows on `events_2026_05`. Default deny applied. A further insert failed with `new row violates row-level security policy for table "events_2026_05"`.

The connecting role `postgres` is a superuser with `rolbypassrls` true. `select count(*) from part2.events` returned 2 even with `app.tenant_id` set. A seed job that connects as that role never sees the policy.

## Inserts through the parent

Postgres routes a parent insert to the matching partition:

```sql
insert into part2.events (tenant_id, occurred_at, note) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-05-15 12:00+00', 'may'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '2026-06-15 12:00+00', 'jun');
select tableoid::regclass as partition, tenant_id, occurred_at, note
from part2.events order by occurred_at;
```

```
      partition       |              tenant_id               |      occurred_at       | note
----------------------+--------------------------------------+------------------------+------
 part2.events_2026_05 | aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa | 2026-05-15 12:00:00+00 | may
 part2.events_2026_06 | bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb | 2026-06-15 12:00:00+00 | jun
(2 rows)
```

A timestamp outside every range fails:

```
ERROR:  no partition of relation "events" found for row
DETAIL:  Partition key of the failing row contains (occurred_at) = (2026-07-15 12:00:00+00).
```

The dry-run simulator's first timestamptz is `2026-01-01T00:00:00.000Z` ([`simulate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/simulate.ts)). Inserting that value into this schema fails the same way:

```
ERROR:  no partition of relation "events" found for row
DETAIL:  Partition key of the failing row contains (occurred_at) = (2026-01-01 00:00:00+00).
```

A dry run does not insert, so that range check never runs.

## What satus 0.3.14 does

Introspection keeps `relkind` `r` and `p` and drops partition children (`relispartition`). Foreign keys declared on a child are re-attributed to `pg_partition_root()`. The planner therefore seeds the parent. The query is in [`introspect.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/introspect.ts). The shipped binary contains no `relrowsecurity` string and no `--route-through-parent` option.

```
$ satus generate --dsn "$DATABASE_URL" --schema part2 --dry-run --rows 5 --profile saas

satus generate
  schema:   part2
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     5 per table
  tables:   events

  events                            5 rows  ~$0.0006

  estimated cost: $0.0006

  simulating + validating...
  events . (dry-run)

  ✓ no validation findings across 1 tables
```

The exit code is 0. The plan names `events` and omits `events_2026_05` and `events_2026_06`. Nothing in the output mentions RLS, FORCE, or a missing child policy.

```
$ satus generate --dsn "$DATABASE_URL" --schema part2 --dry-run --rows 5 --route-through-parent
error: unknown option '--route-through-parent'
```

The exit code is 1. `satus generate --help` lists `--profile`, `--rows`, `--max-cost`, `--batch-size`, `--dsn`, `--schema`, `--provider`, `--model`, `--truncate`, `--force`, `--dry-run`, `--verbose`, and `--json`.

The local pagila fixture on this machine has one partitioned parent, `payment`, and no RLS on it. The 2026-06-01 corpus audit recorded the same shape: one partitioned parent across five schemas, and zero parents with RLS ([`corpus/audit-2026-06-01.json`](https://satus.sh/corpus/audit-2026-06-01.json)).

## What a seed job still has to handle

satus 0.3.14 inserts into the parent, so Postgres routes each row and a parent policy can apply when the connecting role is subject to RLS. The partition range is a separate constraint. Simulated dates start at 2026-01-01 and walk backward one day per row, so a schema whose partitions cover May and June 2026 will reject those timestamps on a real insert. The dry run still exits 0.

Child tables remain independently securable. Enable RLS on every partition, and FORCE it when the parent forces it. An event trigger on `CREATE TABLE` can apply the same flags to the next partition ([Event Triggers](https://www.postgresql.org/docs/current/event-triggers.html)). Revoking direct privileges on children is a privilege fix, separate from RLS.

The published v0.x limits still apply: multi-column `UNIQUE` constraints are not enforced during generation, cross-column arithmetic is not reconciled, and there is no `--seed`, so output is not deterministic.

## References

- PostgreSQL documentation, [Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html).
- PostgreSQL documentation, [CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html).
- PostgreSQL documentation, [Table Partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html).
- PostgreSQL documentation, [ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html).
- Earlier in this log: [Cyclic foreign keys in the wild](/blog/cyclic-fks-in-the-wild), [Seeding into a multi-tenant schema](/blog/seeding-into-a-multi-tenant-schema).
- Dry-run gate: [A $0 dry-run that catches FK and constraint bugs before the LLM call](/blog/dry-run-validation).
- Corpus: [`corpus/audit-2026-06-01.json`](https://satus.sh/corpus/audit-2026-06-01.json).

Source-visible and commercially licensed. Not open source. See `LICENSE`.
