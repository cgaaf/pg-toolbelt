CREATE SCHEMA pub_test;
CREATE TABLE pub_test.orders (id SERIAL PRIMARY KEY, note text);
CREATE TABLE pub_test.secrets (id SERIAL PRIMARY KEY, note text);
CREATE TABLE pub_test.audit (id SERIAL PRIMARY KEY, note text);
CREATE TABLE pub_test.staging (id SERIAL PRIMARY KEY, note text);
-- One exclusion kept (secrets), one removed (orders), two added (audit, and
-- staging, a table this plan creates), all in one plan.
CREATE PUBLICATION pub_except FOR ALL TABLES EXCEPT (TABLE pub_test.secrets, pub_test.audit, pub_test.staging);
