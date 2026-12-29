---
slug: the-citext-trap
title: The CITEXT trap in Postgres unique indexes
description: A CITEXT unique constraint folds Alice and alice into one key. satus 0.3.14 maps citext to a string and prints no CITEXT warning.
date: 2026-06-03
author: satus.sh
tags: [postgres, citext, unique, collations, seeding]
draft: false
---

`CITEXT` is a contrib type whose equality folds case. A `UNIQUE` constraint on a `citext` column treats `Alice.Smith@example.com` and `alice.smith@example.com` as the same key. Postgres rejects the second insert. A seed tool that treats the column as ordinary text can still emit both strings.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5)`), `psql` 16.16, Node v24.21.0, and `@passkeybridge/satus@0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgres://postgres:postgres@127.0.0.1:5432/wave1`.

## What CITEXT does on insert

```sql
create extension if not exists citext;

create table cit.users (
  id        bigint generated always as identity primary key,
  email     citext  not null unique,
  full_name text    not null
);
```

```sql
select column_name, data_type, udt_name
from information_schema.columns
where table_schema = 'cit' and table_name = 'users'
order by ordinal_position;
```

```
 column_name |  data_type   | udt_name
-------------+--------------+----------
 id          | bigint       | int8
 email       | USER-DEFINED | citext
 full_name   | text         | text
(3 rows)
```

```sql
insert into cit.users (email, full_name) values ('Alice.Smith@example.com', 'Alice');
insert into cit.users (email, full_name) values ('alice.smith@example.com', 'Alice again');
```

```
INSERT 0 1
ERROR:  duplicate key value violates unique constraint "users_email_key"
DETAIL:  Key (email)=(alice.smith@example.com) already exists.
```

The constraint catalog names a single-column unique:

```
         conname          | contype | pg_get_constraintdef
--------------------------+---------+----------------------
 users_email_key          | u       | UNIQUE (email)
 users_pkey               | p       | PRIMARY KEY (id)
```

`CITEXT` lower-cases both sides of a comparison ([PostgreSQL: citext](https://www.postgresql.org/docs/current/citext.html)). The fold follows `lower()`, which follows the database locale. The extension documentation recommends nondeterministic ICU collations for new work.

## The other two ways schemas fold case

Postgres 12 added nondeterministic ICU collations ([Collation Support](https://www.postgresql.org/docs/current/collation.html#COLLATION-NONDETERMINISTIC)). A `text` column can take `COLLATE` with `deterministic = false`. `LIKE` is not supported on a nondeterministic collation.

The pattern that showed up in the 2026-06-01 corpus is a third one: keep `text`, store the case the user typed, and enforce uniqueness with a unique index on `lower(email)`. Across listmonk, lemmy, powerdns, penpot, and pagila the audit counted 0 `citext` columns and 9 email-named `text` or `varchar` columns ([`corpus/audit-2026-06-01.json`](https://satus.sh/corpus/audit-2026-06-01.json)).

That third pattern, reproduced here:

```sql
create table uq.users (
  id integer generated always as identity primary key,
  email text not null
);
create unique index users_email_lower_idx on uq.users (lower(email));
```

```sql
insert into uq.users (email) values ('Alice@example.com');
insert into uq.users (email) values ('alice@example.com');
```

```
INSERT 0 1
ERROR:  duplicate key value violates unique constraint "users_email_lower_idx"
DETAIL:  Key (lower(email))=(alice@example.com) already exists.
```

| Concern | CITEXT | Nondeterministic collation | `text` plus `unique (lower(email))` |
| --- | --- | --- | --- |
| How uniqueness folds | type operators call `lower()` | ICU equality on the column | expression index |
| Catalog type name | `udt_name` `citext` | `udt_name` `text` | `udt_name` `text` |
| `LIKE` on the column | works | not supported | works on the stored case |
| satus 0.3.14 unique check | sees `UNIQUE (email)` | sees a unique on `text` if declared as a constraint | skips a bare unique index |

satus 0.3.14 reads single-column `UNIQUE` constraints. A unique index created with `CREATE UNIQUE INDEX` is outside that query. The longer treatment of that gap is [Multi-column uniques, and why satus v0.x skips them](/blog/multi-column-uniques-why-v0x-skips-them).

## What satus 0.3.14 does with citext

The row schema maps `citext` to a JSON string, the same mapping as `text` ([`schema.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/schema.ts)). The dry-run validator checks that the value is a string and, when the column is in `uniqueColumns`, that `String(value)` is unique inside the batch ([`validate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/validate.ts)). The shipped binary contains the type name `citext`. It does not contain `case_insensitive_unique`.

```
$ satus generate --dsn "$DATABASE_URL" --schema cit --dry-run --rows 5 --profile saas

satus generate
  schema:   cit
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     5 per table
  tables:   users

  users                             5 rows  ~$0.0004

  estimated cost: $0.0004

  simulating + validating...
  users . (dry-run)

  ✓ no validation findings across 1 tables
```

The exit code is 0. The output contains no CITEXT warning. The simulator fills a column named `email` with `user1@example.test`, `user2@example.test`, and so on ([`simulate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/simulate.ts)). Those five strings are unique even after case folding, so this dry run never asked Postgres to arbitrate `Alice` against `alice`.

The same dry run against the `lower(email)` unique index also exits 0:

```
$ satus generate --dsn "$DATABASE_URL" --schema uq --dry-run --rows 5 --profile saas
  ✓ no validation findings across 1 tables
```

A real run needs a provider key. Without one, 0.3.14 prints:

```
OPENAI_API_KEY is not set.
  Export it before running, or pass --dry-run to plan without calling the model.
```

The writer issues `INSERT ... RETURNING`. It does not add `ON CONFLICT DO NOTHING` ([`writer.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/writer.ts)). A unique violation from Postgres fails the statement. Generation runs in one transaction, so a failed run leaves the database unchanged.

## Summary

| Check | Result on 2026-12-28 |
| --- | --- |
| `citext` unique folds `Alice.Smith@...` and `alice.smith@...` | Postgres error `users_email_key` |
| `satus generate --dry-run` on `cit.users` | exit 0, no findings, no CITEXT warning |
| Config key or flag for case folding | none in `satus generate --help` |
| Unique index on `lower(email)` | Postgres rejects the second insert; dry run exits 0 |
| Writer conflict clause | plain `INSERT` |

If a real run emits two emails that differ only by case, Postgres is the check that rejects the second row. The dry-run simulator does not emit that pair on a column named `email`.

The published v0.x limits still apply: multi-column `UNIQUE` constraints are not enforced during generation, cross-column arithmetic is not reconciled, and there is no `--seed`, so output is not deterministic.

## References

- PostgreSQL documentation, [citext](https://www.postgresql.org/docs/current/citext.html).
- PostgreSQL documentation, [Collation Support](https://www.postgresql.org/docs/current/collation.html), specifically [Nondeterministic Collations](https://www.postgresql.org/docs/current/collation.html#COLLATION-NONDETERMINISTIC).
- PostgreSQL documentation, [Unique Indexes](https://www.postgresql.org/docs/current/indexes-unique.html).
- PostgreSQL documentation, [Indexes on Expressions](https://www.postgresql.org/docs/current/indexes-expressional.html).
- Earlier in this log: [Row-level security on partitioned Postgres tables](/blog/partitioned-tables-meet-rls), [What pg_dump does not tell you](/blog/what-pg-dump-doesnt-tell-you).
- Generated columns that store `lower(email)`: [How satus handles generated columns](/blog/generated-columns-are-load-bearing-now).
- Corpus: [`corpus/audit-2026-06-01.json`](https://satus.sh/corpus/audit-2026-06-01.json).

Source-visible and commercially licensed. Not open source. See `LICENSE`.
