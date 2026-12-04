-- CreateTable
CREATE TABLE "EntitlementState" (
    "instanceId" TEXT NOT NULL,
    "revision" BIGINT NOT NULL,
    "contentHash" TEXT NOT NULL,

    CONSTRAINT "EntitlementState_pkey" PRIMARY KEY ("instanceId")
);

-- CreateTable
CREATE TABLE "InstanceHeartbeat" (
    "instanceId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sentAt" TIMESTAMPTZ(3) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL,
    "metrics" JSONB,

    CONSTRAINT "InstanceHeartbeat_pkey" PRIMARY KEY ("instanceId")
);

-- CreateTable
CREATE TABLE "InstanceEvent" (
    "instanceId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "metadata" JSONB,
    "payloadHash" TEXT NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InstanceEvent_pkey" PRIMARY KEY ("instanceId","eventId")
);

-- AddForeignKey
ALTER TABLE "EntitlementState" ADD CONSTRAINT "EntitlementState_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstanceHeartbeat" ADD CONSTRAINT "InstanceHeartbeat_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstanceEvent" ADD CONSTRAINT "InstanceEvent_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Revision лише росте, рядок не видаляється: інакше SDK прийняв би старий snapshot або відхиляв нові.
CREATE FUNCTION entitlement_state_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR NEW."revision" < OLD."revision" OR NEW."instanceId" <> OLD."instanceId" THEN
    RAISE EXCEPTION 'EntitlementState is monotonic';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER entitlement_state_change BEFORE UPDATE OR DELETE ON "EntitlementState" FOR EACH ROW EXECUTE FUNCTION entitlement_state_guard();
CREATE TRIGGER entitlement_state_no_truncate BEFORE TRUNCATE ON "EntitlementState" FOR EACH STATEMENT EXECUTE FUNCTION entitlement_state_guard();

CREATE FUNCTION instance_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'InstanceEvent is append-only';
END;
$$;
CREATE TRIGGER instance_event_no_change BEFORE UPDATE OR DELETE ON "InstanceEvent" FOR EACH ROW EXECUTE FUNCTION instance_event_immutable();
CREATE TRIGGER instance_event_no_truncate BEFORE TRUNCATE ON "InstanceEvent" FOR EACH STATEMENT EXECUTE FUNCTION instance_event_immutable();
