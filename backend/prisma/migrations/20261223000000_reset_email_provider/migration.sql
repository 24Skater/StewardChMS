-- No saved mail account was ever used before this version, and setup could be changed
-- without signing in. Each church checks its server and chooses the provider again.
UPDATE "settings" SET "value" = '"none"'::jsonb, "updated_at" = CURRENT_TIMESTAMP
WHERE "category" = 'email' AND "key" = 'provider';
