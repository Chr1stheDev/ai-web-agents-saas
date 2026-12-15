-- Schema for the agents platform.
--
-- Tenant isolation is enforced by PostgreSQL row level security, not only by application code.
-- The role that connects (and runs this file) owns the tables, so system tasks such as the job
-- worker and the Stripe webhook run as the owner. Every request made on behalf of a customer
-- switches to the app_user role inside its transaction and sets app.tenant_id, and from then on
-- the database itself only returns and accepts that customer's rows.

DO $$ BEGIN
  CREATE ROLE app_user NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

GRANT app_user TO CURRENT_USER;

CREATE TABLE IF NOT EXISTS tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  plan        text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email           text NOT NULL,
  password_hash   text NOT NULL,
  failed_logins   int NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users (lower(email));

CREATE TABLE IF NOT EXISTS subscriptions (
  tenant_id               uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  stripe_customer_id      text UNIQUE,
  stripe_subscription_id  text UNIQUE,
  status                  text NOT NULL,
  plan                    text NOT NULL,
  current_period_end      timestamptz,
  last_event_at           timestamptz NOT NULL,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- Every Stripe event id is recorded once, so a redelivered webhook can never apply twice.
CREATE TABLE IF NOT EXISTS stripe_events (
  id           text PRIMARY KEY,
  type         text NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name              text NOT NULL,
  instruction       text NOT NULL,
  sources           jsonb NOT NULL DEFAULT '[]',
  criteria          jsonb NOT NULL DEFAULT '{}',
  schedule_minutes  int NOT NULL DEFAULT 60 CHECK (schedule_minutes >= 5),
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agents_tenant ON agents (tenant_id);

CREATE TABLE IF NOT EXISTS runs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  agent_id            uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status              text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  started_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz,
  sources_total       int NOT NULL DEFAULT 0,
  sources_unreadable  int NOT NULL DEFAULT 0,
  attempts            int NOT NULL DEFAULT 0,
  new_results         int NOT NULL DEFAULT 0,
  cost_usd            numeric(12, 6) NOT NULL DEFAULT 0,
  error               text
);
CREATE INDEX IF NOT EXISTS runs_agent ON runs (agent_id, started_at DESC);

CREATE TABLE IF NOT EXISTS results (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  agent_id         uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id           uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  source_url       text NOT NULL,
  item_url         text,
  title            text NOT NULL,
  snippet          text,
  score            numeric(5, 3) NOT NULL,
  reasons          jsonb NOT NULL DEFAULT '[]',
  method           text NOT NULL,
  fingerprint      text NOT NULL,
  screenshot_path  text,
  found_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, agent_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS results_agent_score ON results (agent_id, score DESC);

-- A source that could not be read is recorded as unreadable, with the reason and what was seen.
CREATE TABLE IF NOT EXISTS unreadable (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id           uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  source_url       text NOT NULL,
  reason           text NOT NULL,
  last_method      text NOT NULL,
  detail           text,
  screenshot_path  text,
  at               timestamptz NOT NULL DEFAULT now()
);

-- What each retrieval method did on each domain, per customer.
CREATE TABLE IF NOT EXISTS domain_memory (
  tenant_id             uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  domain                text NOT NULL,
  method                text NOT NULL,
  successes             int NOT NULL DEFAULT 0,
  failures              int NOT NULL DEFAULT 0,
  consecutive_failures  int NOT NULL DEFAULT 0,
  total_cost_usd        numeric(12, 6) NOT NULL DEFAULT 0,
  last_error            text,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, domain, method)
);

-- A customer's own logged-in session for a site, encrypted at rest.
CREATE TABLE IF NOT EXISTS connected_sessions (
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  domain           text NOT NULL,
  encrypted_state  text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, domain)
);

CREATE TABLE IF NOT EXISTS cost_log (
  id         bigserial PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id     uuid REFERENCES runs(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  detail     text,
  cost_usd   numeric(12, 6) NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);

-- Background jobs. System only: customers never touch this table directly.
CREATE TABLE IF NOT EXISTS jobs (
  id            bigserial PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  agent_id      uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'dead')),
  attempts      int NOT NULL DEFAULT 0,
  max_attempts  int NOT NULL DEFAULT 3,
  run_after     timestamptz NOT NULL DEFAULT now(),
  locked_by     text,
  locked_at     timestamptz,
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS jobs_ready ON jobs (run_after, id) WHERE status = 'queued';
-- At most one queued or running job per agent.
CREATE UNIQUE INDEX IF NOT EXISTS jobs_one_active_per_agent ON jobs (agent_id) WHERE status IN ('queued', 'running');

-- Row level security on every customer table.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'subscriptions', 'agents', 'runs', 'results', 'unreadable',
                           'domain_memory', 'connected_sessions', 'cost_log']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO app_user
         USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
  END LOOP;
END $$;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_self ON tenants;
CREATE POLICY tenant_self ON tenants TO app_user
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT ON tenants TO app_user;

GRANT USAGE ON SEQUENCE cost_log_id_seq TO app_user;
