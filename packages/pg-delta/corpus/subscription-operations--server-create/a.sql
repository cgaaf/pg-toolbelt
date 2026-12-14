CREATE EXTENSION IF NOT EXISTS postgres_fdw;
CREATE PUBLICATION corpus_subsrv_pub FOR ALL TABLES;
CREATE SERVER corpus_subsrv_upstream FOREIGN DATA WRAPPER postgres_fdw
  OPTIONS (host 'localhost', dbname 'postgres');
