CREATE SCHEMA pub_test;
CREATE TABLE pub_test.orders (id SERIAL PRIMARY KEY, note text);
CREATE TABLE pub_test.audit (id SERIAL PRIMARY KEY, note text);
-- pub_test.secrets is gone, and DROP TABLE removed its exclusion row with it.
-- Reverse creates the table and excludes it in the same plan.
CREATE PUBLICATION pub_except FOR ALL TABLES EXCEPT (TABLE pub_test.audit);
