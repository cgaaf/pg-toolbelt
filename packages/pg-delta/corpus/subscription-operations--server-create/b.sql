CREATE EXTENSION IF NOT EXISTS postgres_fdw;
CREATE PUBLICATION corpus_subsrv_pub FOR ALL TABLES;
CREATE SERVER corpus_subsrv_upstream FOREIGN DATA WRAPPER postgres_fdw
  OPTIONS (host 'localhost', dbname 'postgres');
-- PG19: the connection comes from a foreign server (pg_subscription.subserver)
-- and subconninfo is NULL.
--
-- The server stays on both sides on purpose. The proof clones the source with
-- CREATE DATABASE ... TEMPLATE, which on 19.0 copies the subscription's
-- pg_depend row but not the subscription (a shared-catalog row), so DROP SERVER
-- fails in the clone, even with CASCADE ("cannot drop server ... because
-- subscription ... depends on it", or "cache lookup failed for subscription"
-- once the original is gone). Create ordering and release-before-drop are
-- pinned in src/plan/rules/publications.test.ts and
-- tests/subscription-server.test.ts instead.
CREATE SUBSCRIPTION corpus_subsrv
  SERVER corpus_subsrv_upstream
  PUBLICATION corpus_subsrv_pub
  WITH (connect = false, slot_name = NONE, enabled = false);
