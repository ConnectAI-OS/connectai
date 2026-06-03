-- CreateTable
CREATE TABLE "ToolRequest" (
    "id" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "url" TEXT,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolRequest_pkey" PRIMARY KEY ("id")
);
