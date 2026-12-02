CREATE TABLE webhook_organizations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 100)
);

CREATE TABLE webhook_projects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES webhook_organizations (id),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    UNIQUE (organization_id, name)
);

CREATE TABLE webhook_environments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES webhook_projects (id),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    UNIQUE (project_id, name)
);

INSERT INTO webhook_organizations (id, name)
VALUES ('00000000-0000-4000-8000-000000000001', 'Default organization');

INSERT INTO webhook_projects (id, organization_id, name)
VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'Default application');

INSERT INTO webhook_environments (id, project_id, name)
VALUES ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002', 'Unassigned');

ALTER TABLE webhook_endpoints
    ADD COLUMN environment_id uuid NOT NULL DEFAULT '00000000-0000-4000-8000-000000000003'
    REFERENCES webhook_environments (id);

CREATE INDEX webhook_endpoints_environment_id_idx ON webhook_endpoints (environment_id, id);
