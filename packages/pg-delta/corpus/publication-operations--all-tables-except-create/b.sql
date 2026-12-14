CREATE SCHEMA pub_test;
CREATE TABLE pub_test.orders (id SERIAL PRIMARY KEY, note text);
CREATE TABLE pub_test.secrets (id SERIAL PRIMARY KEY, note text);
-- PG19: an excluded table is a pg_publication_rel row with prexcept = true.
-- It must not be read as a member, or pub_test.secrets ends up published.
CREATE PUBLICATION pub_except FOR ALL TABLES EXCEPT (TABLE pub_test.secrets);
