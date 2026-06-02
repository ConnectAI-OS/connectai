-- M5b (product UI feed): additive, nullable only. No destructive change.
--   - Insight.dismissedAt: the founder's UI dismissal state (REQ-U8). NULL = open.
--     A UI flag the feed filters on (GET /insights?status=open), not brain learning.

-- AlterTable
ALTER TABLE "Insight" ADD COLUMN     "dismissedAt" TIMESTAMP(3);
