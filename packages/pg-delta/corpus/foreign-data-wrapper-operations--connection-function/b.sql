CREATE SCHEMA app;
CREATE FUNCTION app.fdw_conn(oid, oid, internal) RETURNS text
  LANGUAGE c AS '$libdir/postgres_fdw', 'postgres_fdw_connection';
-- PG19: CREATE/ALTER FOREIGN DATA WRAPPER ... CONNECTION fn | NO CONNECTION
-- (pg_foreign_data_wrapper.fdwconnection).
-- corpus_conn_add's function exists only on this side, so the ALTER must run
-- after CREATE FUNCTION (forward) and before DROP FUNCTION (reverse).
CREATE FUNCTION app.fdw_conn_added(oid, oid, internal) RETURNS text
  LANGUAGE c AS '$libdir/postgres_fdw', 'postgres_fdw_connection';
CREATE FOREIGN DATA WRAPPER corpus_conn_add CONNECTION app.fdw_conn_added;
CREATE FOREIGN DATA WRAPPER corpus_conn_remove;
CREATE FOREIGN DATA WRAPPER corpus_conn_new CONNECTION app.fdw_conn;
