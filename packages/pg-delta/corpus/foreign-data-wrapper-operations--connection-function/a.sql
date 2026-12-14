CREATE SCHEMA app;
CREATE FUNCTION app.fdw_conn(oid, oid, internal) RETURNS text
  LANGUAGE c AS '$libdir/postgres_fdw', 'postgres_fdw_connection';
CREATE FOREIGN DATA WRAPPER corpus_conn_add;
CREATE FOREIGN DATA WRAPPER corpus_conn_remove CONNECTION app.fdw_conn;
