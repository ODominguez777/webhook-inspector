\set ON_ERROR_STOP on
\getenv database POSTGRES_DB
\getenv migrator_password PG_MIGRATOR_PASSWORD
\getenv app_password PG_APP_PASSWORD

CREATE ROLE webhook_migrator LOGIN PASSWORD :'migrator_password';
CREATE ROLE webhook_app LOGIN PASSWORD :'app_password';
ALTER DATABASE :"database" OWNER TO webhook_migrator;
REVOKE CONNECT ON DATABASE :"database" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"database" TO webhook_app;
GRANT USAGE ON SCHEMA public TO webhook_app;
ALTER DEFAULT PRIVILEGES FOR ROLE webhook_migrator IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE ON TABLES TO webhook_app;
