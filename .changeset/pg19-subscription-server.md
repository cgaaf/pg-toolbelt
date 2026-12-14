---
"@supabase/pg-delta": patch
---

Support PostgreSQL 19 server-based subscriptions and foreign-data wrapper connection functions. `CREATE SUBSCRIPTION … SERVER srv` is now extracted (`pg_subscription.subserver`) and replayed as `SERVER srv` instead of a placeholder `CONNECTION`, with a dependency on the server. Moving between `CONNECTION` and `SERVER`, or from one server to another, is a single `ALTER SUBSCRIPTION`, ordered after the new server and its user mapping and before the old server is dropped. A plan that would drop and recreate a server a subscription still uses now fails at plan time instead of at apply. `CREATE FOREIGN DATA WRAPPER … CONNECTION fn` is extracted (`fdwconnection`) and changes plan `ALTER FOREIGN DATA WRAPPER … CONNECTION fn | NO CONNECTION`. The SQL formatter keeps both clauses. Nothing changes on PostgreSQL 14–18 or for subscriptions and wrappers that do not use these forms.
