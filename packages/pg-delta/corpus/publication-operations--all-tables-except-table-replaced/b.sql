CREATE SCHEMA pub_test;
CREATE TABLE pub_test.orders (id SERIAL PRIMARY KEY, note text);
-- A partition key change replaces the excluded table (DROP + CREATE). DROP
-- TABLE removes its exclusion row, so the plan has to restore it or the
-- recreated table is published.
CREATE TABLE pub_test.secrets (
  id integer NOT NULL DEFAULT 1,
  created_on date NOT NULL DEFAULT '2024-06-01',
  period date NOT NULL DEFAULT '2024-06-01'
) PARTITION BY RANGE (period);
CREATE TABLE pub_test.secrets_2024 PARTITION OF pub_test.secrets
  FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');
CREATE PUBLICATION pub_except FOR ALL TABLES EXCEPT (TABLE pub_test.secrets);
