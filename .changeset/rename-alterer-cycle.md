---
"@supabase/pg-delta": patch
---

Fix a dependency cycle when a rename is planned together with an alter that names the renamed object by its new name, such as a column rename and the trigger whose `UPDATE OF` list or `WHEN` clause reads that column. The alter now runs after the rename.
