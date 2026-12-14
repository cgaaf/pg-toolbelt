CREATE EXTENSION IF NOT EXISTS postgres_fdw;
CREATE PUBLICATION corpus_subsrv_pub FOR ALL TABLES;
CREATE SERVER corpus_subsrv_upstream FOREIGN DATA WRAPPER postgres_fdw
  OPTIONS (host 'localhost', dbname 'postgres');
CREATE SERVER corpus_subsrv_other FOREIGN DATA WRAPPER postgres_fdw
  OPTIONS (host 'localhost', dbname 'postgres');
-- ALTER SUBSCRIPTION ... SERVER resolves the connection and fails without a
-- user mapping for the owner or PUBLIC (CREATE ... WITH (connect = false) only
-- warns).
CREATE USER MAPPING FOR PUBLIC SERVER corpus_subsrv_upstream;
CREATE USER MAPPING FOR PUBLIC SERVER corpus_subsrv_other;
-- One subscription moves from a server to a connection string (and back in
-- reverse), the other from one server to another: ALTER SUBSCRIPTION ... SERVER
-- / CONNECTION, never a drop + create. Both servers stay (see
-- subscription-operations--server-create for why no scenario drops one).
CREATE SUBSCRIPTION corpus_subsrv_to_conninfo
  CONNECTION 'host=localhost dbname=postgres'
  PUBLICATION corpus_subsrv_pub
  WITH (connect = false, slot_name = NONE, enabled = false);
CREATE SUBSCRIPTION corpus_subsrv_to_other
  SERVER corpus_subsrv_other
  PUBLICATION corpus_subsrv_pub
  WITH (connect = false, slot_name = NONE, enabled = false);
