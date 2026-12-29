---
slug: postgres-extensions-that-trip-up-seeders
title: "Postgres extensions that trip up seeders"
description: citext, pgvector, and pgcrypto change what a valid seed row is. satus 0.3.14 reads column types and does not query pg_extension.
date: 2026-07-27
author: satus.sh
tags: [postgres, extensions]
draft: false
---

Most Postgres columns accept any value that matches the type. An extension can narrow "valid" further: a `vector(n)` has a fixed length, a `citext` unique key folds case, and a `bytea` that holds OpenPGP ciphertext has to decrypt. A seeder that only looks at `information_schema.columns` sees the type name and misses the rest.

Every transcript below ran on 2026-12-28 against PostgreSQL 18.7 (`PostgreSQL 18.7 (Debian 18.7-1.pgdg13+5)`), `psql` 16.16, Node v24.21.0, and `@passkeybridge/satus@0.3.14`. `npm view @passkeybridge/satus version` printed `0.3.14`. No provider key was set. `DATABASE_URL` is `postgres://postgres:postgres@127.0.0.1:5432/wave1`. This server has `citext` 1.8, `pgcrypto` 1.4, and `vector` 1.0.0 installed. PostGIS is not in `pg_available_extensions` on this image.

```sql
select extname, extversion from pg_extension order by 1;
```

```
 extname  | extversion
----------+------------
 citext   | 1.8
 pgcrypto | 1.4
 plpgsql  | 1.0
 vector   | 1.0.0
(4 rows)
```

## What satus 0.3.14 reads

Introspection reads `information_schema.columns` and joins `pg_type` for `typcategory`, enum labels, and domain checks ([`introspect.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/introspect.ts)). The shipped binary contains no `pg_extension` string. Column type names still arrive: a `citext` column has `udt_name` `citext`, a pgvector column has `udt_name` `vector`.

Unmapped types fail before any row is planned:

```
error: Unsupported Postgres type "vector" on docs.embedding.
```

```
error: Unsupported Postgres type "point" on places.loc.
```

Both commands exit 1. Native `point` is the geometric type this image has. PostGIS `geometry` is the same class of unmapped `udt_name` on a server that has the extension.

## citext

`citext` maps to a JSON string, the same mapping as `text` ([`schema.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/schema.ts)).

```sql
create table ext.emails (
  id integer generated always as identity primary key,
  email citext not null
);
```

```
$ satus generate --dsn "$DATABASE_URL" --schema ext --dry-run --rows 3 --profile saas

satus generate
  schema:   ext
  profile:  saas
  provider: openai
  model:    gpt-6-luna
  rows:     3 per table
  tables:   emails

  emails                            3 rows  ~$0.0002

  estimated cost: $0.0002

  simulating + validating...
  emails . (dry-run)

  ✓ no validation findings across 1 tables
```

The exit code is 0. Case folding on a unique `citext` column is covered in [The CITEXT trap in Postgres unique indexes](/blog/the-citext-trap). `pg_dump` hiding the extension behind `CREATE EXTENSION` is covered in [What pg_dump does not tell you](/blog/what-pg-dump-doesnt-tell-you).

## pgvector

pgvector's `vector(n)` requires length `n` ([pgvector README](https://github.com/pgvector/pgvector)). On this server:

```sql
create table ext.docs (
  id integer generated always as identity primary key,
  embedding vector(3) not null
);
insert into ext.docs (embedding) values ('[1,0,0]');
insert into ext.docs (embedding) values ('[1,0]');
insert into ext.docs (embedding) values ('[0,0,0]');
select id, embedding, embedding <=> '[1,0,0]' as cosine_to_e1
from ext.docs order by id;
```

```
INSERT 0 1
ERROR:  expected 3 dimensions, not 2
INSERT 0 1
 id | embedding | cosine_to_e1
----+-----------+--------------
  1 | [1,0,0]   |            0
  2 | [0,0,0]   |          NaN
(2 rows)
```

A length-3 vector inserts. A length-2 vector is rejected. Cosine distance against the zero vector is `NaN`. satus 0.3.14 never reaches those checks: the dry run exits 1 with `Unsupported Postgres type "vector"`.

pagila on this machine has `film_embedding.embedding vector(20)`. A copy of that column on `wave1` fails the same way:

```
$ satus generate --dsn "$DATABASE_URL" --schema public --dry-run --rows 3 --profile saas
error: Unsupported Postgres type "vector" on film_embedding.embedding.
```

The exit code is 1. A free-tier dry run of the full pagila schema plans the first five tables (`actor`, `category`, `country`, `language`, `city`) and never reaches `film_embedding`.

Random unit vectors can fill a `vector(n)` column for a row-count test. Search tests need embeddings from the same model the application uses. satus 0.3.14 does not generate either shape.

## pgcrypto and bytea

pgcrypto stores `pgp_sym_encrypt` output in `bytea` ([pgcrypto](https://www.postgresql.org/docs/current/pgcrypto.html)). 0.3.14 maps `bytea` to a hex string matching `\\x` plus hex digits.

```sql
create table ext.secrets (
  id integer generated always as identity primary key,
  ciphertext bytea not null
);
```

```
$ satus generate --dsn "$DATABASE_URL" --schema ext --dry-run --rows 3 --profile saas
  tables:   secrets
  ✓ no validation findings across 1 tables
```

The exit code is 0. [`simulate.ts` at tag v0.3.14](https://github.com/PasskeyBridge-LLC/satus/blob/v0.3.14/packages/cli/src/generate/simulate.ts) emits `\x01` for row 0 of a `bytea` column. Postgres accepts that value as `bytea`. Decrypting it fails:

```sql
insert into ext.secrets (ciphertext) values (pgp_sym_encrypt('hello', 'stand-in-key'));
insert into ext.secrets (ciphertext) values ('\x00010203');
select id, pgp_sym_decrypt(ciphertext, 'stand-in-key') as plain
from ext.secrets where id = 1;
select id, pgp_sym_decrypt(ciphertext, 'stand-in-key') as plain
from ext.secrets where id = 2;
```

```
INSERT 0 1
INSERT 0 1
 id | plain
----+-------
  1 | hello
(1 row)

ERROR:  Wrong key or corrupt data
```

The same gap applies to `digest(..., 'sha256')` and `crypt` hashes stored in ordinary columns. The type accepts the bytes. The application lookup does not.

## PostGIS on a server that has it

PostGIS `geometry` and `geography` values have to match the column typmod, including subtype and SRID ([PostGIS documentation](https://postgis.net/documentation/)). Random bytes fail at parse time. A valid EWKB value of the wrong subtype fails with a type or SRID mismatch. A self-intersecting polygon can still load and then fail [`ST_IsValid`](https://postgis.net/docs/ST_IsValid.html). This image cannot `CREATE EXTENSION postgis`. The native `point` dry run above is the 0.3.14 result for an unmapped geometric type: exit 1, no rows planned.

The runnable SQL for PostGIS, pgvector, and pgcrypto lives in [`examples/extension-pitfalls`](https://github.com/PasskeyBridge-LLC/satus/tree/main/examples/extension-pitfalls). Those scripts talk to Postgres directly. They do not invoke satus.

## Summary

| Column | Postgres check | satus 0.3.14 dry run |
| --- | --- | --- |
| `citext` | type and unique folding | exit 0, planned as string |
| `vector(3)` | length must be 3 | exit 1, unsupported type `vector` |
| `bytea` holding `pgp_sym_encrypt` | decrypt must succeed | exit 0, planned as hex `bytea` |
| `point` | native geometric input | exit 1, unsupported type `point` |
| `pg_extension` queried? | catalog exists | no |

The profiles `saas`, `ecommerce`, and `b2b` are prose hints. They do not add PostGIS, pgvector, or pgcrypto generators.

The published v0.x limits still apply: multi-column `UNIQUE` constraints are not enforced during generation, cross-column arithmetic is not reconciled, and there is no `--seed`, so output is not deterministic.

## References

- [Runnable examples for this post](https://github.com/PasskeyBridge-LLC/satus/tree/main/examples/extension-pitfalls)
- [PostGIS documentation](https://postgis.net/documentation/)
- [pgvector README](https://github.com/pgvector/pgvector)
- [Postgres pgcrypto docs](https://www.postgresql.org/docs/current/pgcrypto.html)
- [When faker.js is exactly the wrong answer](/blog/when-faker-is-the-wrong-answer)
- [The schema I couldn't reproduce](/blog/the-schema-i-couldnt-reproduce)

Source-visible and commercially licensed. Not open source. See `LICENSE`.
