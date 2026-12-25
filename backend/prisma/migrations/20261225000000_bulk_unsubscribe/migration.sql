-- Someone who asked, from the link in an email, to get no more church-wide messages.
ALTER TABLE "opt_in_preferences" ADD COLUMN "bulk_unsubscribed_at" TIMESTAMP(3);
-- Keeps the address stopped after staff change or move it.
ALTER TABLE "opt_in_preferences" ADD COLUMN "bulk_unsubscribed_address_hash" TEXT;
CREATE INDEX "opt_in_preferences_org_id_bulk_unsubscribed_address_hash_idx" ON "opt_in_preferences"("org_id", "bulk_unsubscribed_address_hash");
