-- CreateEnum
CREATE TYPE "InsightPillar" AS ENUM ('SALES', 'OPS', 'FINANCE', 'MARKETING');

-- CreateEnum
CREATE TYPE "ProcedureCategory" AS ENUM ('VOICE', 'POLICY', 'PLAYBOOK');

-- AlterTable
ALTER TABLE "Insight" ADD COLUMN     "pillar" "InsightPillar";

-- AlterTable
ALTER TABLE "ProceduralRecord" ADD COLUMN     "category" "ProcedureCategory";
