-- Роль для застосунку (міграції виконує власник БД). Запуск після кожної міграції:
--   psql "$OWNER_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/runtime-role.sql
-- Пароль задається окремо: ALTER ROLE central_app PASSWORD '...';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'central_app') THEN
    CREATE ROLE central_app LOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO central_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO central_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "AuditLog" FROM central_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "ProductVersion", "Feature", "ProductVersionFeature" FROM central_app;
REVOKE DELETE, TRUNCATE ON "Product" FROM central_app;
REVOKE DELETE, TRUNCATE ON "Customer", "Instance", "InstanceCredential", "License" FROM central_app;
REVOKE TRUNCATE ON "Domain" FROM central_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "PlanVersion", "PlanFeature" FROM central_app;
REVOKE DELETE, TRUNCATE ON "Plan" FROM central_app;
REVOKE TRUNCATE ON "PlanDraft" FROM central_app;
REVOKE DELETE, TRUNCATE ON "Subscription", "Invoice", "Payment" FROM central_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "SubscriptionTerm", "Notification" FROM central_app;
REVOKE DELETE, TRUNCATE ON "EntitlementState", "InstanceHeartbeat" FROM central_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "InstanceEvent" FROM central_app;
REVOKE DELETE, TRUNCATE ON "Expense" FROM central_app;
REVOKE DELETE, TRUNCATE ON "Server", "Deployment" FROM central_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "DeploymentEvent" FROM central_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO central_app;
REVOKE ALL ON "_prisma_migrations" FROM central_app;
