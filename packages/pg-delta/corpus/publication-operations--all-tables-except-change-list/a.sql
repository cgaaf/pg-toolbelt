CREATE SCHEMA pub_test;
CREATE TABLE pub_test.orders (id SERIAL PRIMARY KEY, note text);
CREATE TABLE pub_test.secrets (id SERIAL PRIMARY KEY, note text);
CREATE TABLE pub_test.audit (id SERIAL PRIMARY KEY, note text);
CREATE PUBLICATION pub_except FOR ALL TABLES EXCEPT (TABLE pub_test.secrets, pub_test.orders);
