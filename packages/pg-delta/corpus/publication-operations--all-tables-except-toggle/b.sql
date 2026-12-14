CREATE SCHEMA pub_test;
CREATE TABLE pub_test.orders (id SERIAL PRIMARY KEY, note text);
CREATE TABLE pub_test.secrets (id SERIAL PRIMARY KEY, note text);
-- Forward adds the first exclusion to an existing FOR ALL TABLES publication;
-- reverse removes the last one. PG19 rejects ADD/DROP TABLE on such a
-- publication: the list is only restated with SET ALL TABLES [EXCEPT (...)].
CREATE PUBLICATION pub_except FOR ALL TABLES EXCEPT (TABLE pub_test.secrets);
