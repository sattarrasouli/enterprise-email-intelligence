-- withOrg switches to this role. It owns nothing, so row security always applies to it.
-- Roles are cluster-wide: another database in the cluster may have created it already.
DO $$
BEGIN
	IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'eei_app') THEN
		CREATE ROLE eei_app NOLOGIN;
	END IF;
END
$$;
--> statement-breakpoint
GRANT eei_app TO CURRENT_USER;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO eei_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO eei_app;
