---
"@supabase/pg-delta": minor
---

Support PostgreSQL 19 `FOR ALL TABLES EXCEPT (TABLE …)` and `FOR ALL SEQUENCES` publications. On a PostgreSQL 19 server an excluded table was read as a published one: a new publication was created as plain `FOR ALL TABLES`, so the excluded table was published, and a change to the exclusion list planned `ALTER PUBLICATION … ADD TABLE` or `DROP TABLE`, which PostgreSQL rejects on such a publication. `FOR ALL SEQUENCES` was dropped. The exclusion list is now one `publicationExcept` fact per publication, changed in place with `ALTER PUBLICATION … SET ALL TABLES [EXCEPT (…)] [, ALL SEQUENCES]`, which always restates the whole list. A schema filter does not remove an exclusion. Adding or removing `ALL SEQUENCES` on an existing publication replaces it, as changing `FOR ALL TABLES` does. Nothing changes on PostgreSQL 14–18. A snapshot or plan taken from a PostgreSQL 19 database that uses either form must be taken again.
