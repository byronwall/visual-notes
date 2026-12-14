-- CreateEnum
CREATE TYPE "TaskImportance" AS ENUM ('normal', 'high', 'urgent');

-- AlterTable
ALTER TABLE "TaskItem" ADD COLUMN     "importance" "TaskImportance" NOT NULL DEFAULT 'normal',
ADD COLUMN     "notes" TEXT;
