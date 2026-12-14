CREATE SCHEMA app;
CREATE FUNCTION app.agg_support(internal) RETURNS internal
  LANGUAGE internal AS 'int8inc_support';
-- PG19: CREATE AGGREGATE ... (SUPPORT = fn), stored in pg_proc.prosupport.
CREATE AGGREGATE app.count_add(*) (SFUNC = int8inc, STYPE = bigint, INITCOND = '0', SUPPORT = app.agg_support);
CREATE AGGREGATE app.count_remove(*) (SFUNC = int8inc, STYPE = bigint, INITCOND = '0');
CREATE AGGREGATE app.count_new(*) (SFUNC = int8inc, STYPE = bigint, INITCOND = '0', SUPPORT = app.agg_support);
