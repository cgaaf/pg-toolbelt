CREATE SCHEMA pub_test;
CREATE TABLE pub_test.orders (id SERIAL PRIMARY KEY, note text);
CREATE TABLE pub_test.secrets (
  id integer NOT NULL DEFAULT 1,
  created_on date NOT NULL DEFAULT '2024-06-01',
  period date NOT NULL DEFAULT '2024-06-01'
) PARTITION BY RANGE (created_on);
CREATE TABLE pub_test.secrets_2024 PARTITION OF pub_test.secrets
  FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');
CREATE PUBLICATION pub_except FOR ALL TABLES EXCEPT (TABLE pub_test.secrets);
