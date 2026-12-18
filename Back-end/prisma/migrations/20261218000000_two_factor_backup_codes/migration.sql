-- one-time backup codes for two-step login (hashes only)
ALTER TABLE "users" ADD COLUMN "two_factor_backup_codes" TEXT[] DEFAULT ARRAY[]::TEXT[];
