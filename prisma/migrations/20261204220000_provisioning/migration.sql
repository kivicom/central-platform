-- CreateEnum
CREATE TYPE "DeploymentStatus" AS ENUM ('IN_PROGRESS', 'FAILED', 'SUCCEEDED', 'ROLLED_BACK');

-- AlterTable
ALTER TABLE "Instance" ADD COLUMN "serverId" TEXT;
ALTER TABLE "Domain" ADD COLUMN "component" TEXT;

-- CreateTable
CREATE TABLE "Server" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "cpuMillis" INTEGER NOT NULL,
    "memoryMb" INTEGER NOT NULL,
    "diskMb" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Server_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Deployment" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "productVersionId" TEXT NOT NULL,
    "configRevision" INTEGER NOT NULL,
    "status" "DeploymentStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "completedSteps" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Deployment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DeploymentEvent" (
    "seq" SERIAL NOT NULL,
    "deploymentId" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeploymentEvent_pkey" PRIMARY KEY ("seq")
);

-- CreateIndex
CREATE UNIQUE INDEX "Server_name_key" ON "Server"("name");
CREATE INDEX "Instance_serverId_idx" ON "Instance"("serverId");
CREATE UNIQUE INDEX "Domain_instanceId_component_key" ON "Domain"("instanceId", "component");
CREATE INDEX "Deployment_instanceId_createdAt_idx" ON "Deployment"("instanceId", "createdAt");
CREATE INDEX "Deployment_serverId_idx" ON "Deployment"("serverId");
CREATE INDEX "DeploymentEvent_deploymentId_idx" ON "DeploymentEvent"("deploymentId");
CREATE UNIQUE INDEX "Deployment_one_live" ON "Deployment"("instanceId") WHERE "status" <> 'ROLLED_BACK';

-- AddForeignKey
ALTER TABLE "Instance" ADD CONSTRAINT "Instance_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DeploymentEvent" ADD CONSTRAINT "DeploymentEvent_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "Deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Server" ADD CONSTRAINT "Server_values_check" CHECK ("cpuMillis" > 0 AND "memoryMb" > 0 AND "diskMb" > 0);

-- Історія розгортань не видаляється; billing_immutable створена в міграції підписок.
CREATE TRIGGER deployment_no_delete BEFORE DELETE ON "Deployment" FOR EACH ROW EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER deployment_no_truncate BEFORE TRUNCATE ON "Deployment" FOR EACH STATEMENT EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER deployment_event_immutable BEFORE UPDATE OR DELETE ON "DeploymentEvent" FOR EACH ROW EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER deployment_event_no_truncate BEFORE TRUNCATE ON "DeploymentEvent" FOR EACH STATEMENT EXECUTE FUNCTION billing_immutable();
