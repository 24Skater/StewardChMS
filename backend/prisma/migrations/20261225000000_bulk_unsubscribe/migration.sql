-- Someone who asked, from the link in an email, to get no more church-wide messages.
ALTER TABLE "opt_in_preferences" ADD COLUMN "bulk_unsubscribed_at" TIMESTAMP(3);
-- Addresses a link was pressed at. SHA-256 of "orgId:address", never the address.
CREATE TABLE "stopped_addresses" (
    "org_id" TEXT NOT NULL,
    "address_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stopped_addresses_pkey" PRIMARY KEY ("org_id","address_hash")
);
ALTER TABLE "stopped_addresses" ADD CONSTRAINT "stopped_addresses_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "orgs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
