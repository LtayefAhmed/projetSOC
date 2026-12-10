-- One database + one owner per service. No cross grants (database-per-service).
-- Passwords are dev defaults; override via .env + compose (POSTGRES init runs once on an empty volume).
CREATE USER cnam WITH PASSWORD 'cnam_pw';
CREATE DATABASE cnam OWNER cnam;
REVOKE CONNECT ON DATABASE cnam FROM PUBLIC;

CREATE USER portal WITH PASSWORD 'portal_pw';
CREATE DATABASE portal OWNER portal;
REVOKE CONNECT ON DATABASE portal FROM PUBLIC;

CREATE USER ward WITH PASSWORD 'ward_pw';
CREATE DATABASE ward OWNER ward;
REVOKE CONNECT ON DATABASE ward FROM PUBLIC;

CREATE USER telemetry WITH PASSWORD 'telemetry_pw';
CREATE DATABASE telemetry OWNER telemetry;
REVOKE CONNECT ON DATABASE telemetry FROM PUBLIC;

CREATE USER orchestrator WITH PASSWORD 'orchestrator_pw';
CREATE DATABASE orchestrator OWNER orchestrator;
REVOKE CONNECT ON DATABASE orchestrator FROM PUBLIC;

CREATE USER keycloak WITH PASSWORD 'keycloak_pw';
CREATE DATABASE keycloak OWNER keycloak;
REVOKE CONNECT ON DATABASE keycloak FROM PUBLIC;

GRANT CONNECT ON DATABASE cnam TO cnam;
GRANT CONNECT ON DATABASE portal TO portal;
GRANT CONNECT ON DATABASE ward TO ward;
GRANT CONNECT ON DATABASE telemetry TO telemetry;
GRANT CONNECT ON DATABASE orchestrator TO orchestrator;
GRANT CONNECT ON DATABASE keycloak TO keycloak;
