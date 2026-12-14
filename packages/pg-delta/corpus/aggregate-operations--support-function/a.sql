CREATE SCHEMA app;
CREATE FUNCTION app.agg_support(internal) RETURNS internal
  LANGUAGE internal AS 'int8inc_support';
CREATE AGGREGATE app.count_add(*) (SFUNC = int8inc, STYPE = bigint, INITCOND = '0');
CREATE AGGREGATE app.count_remove(*) (SFUNC = int8inc, STYPE = bigint, INITCOND = '0', SUPPORT = app.agg_support);
