---
"@supabase/pg-delta": patch
---

Keep the `SUPPORT` function of a PostgreSQL 19 aggregate (`CREATE AGGREGATE … (SUPPORT = fn)`). It was dropped when the aggregate was created, and a change to it produced no plan. Adding or removing it replaces the aggregate, like its other definition options. Nothing changes on PostgreSQL 14–18.
