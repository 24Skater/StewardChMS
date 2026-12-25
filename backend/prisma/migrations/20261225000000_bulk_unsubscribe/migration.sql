-- Someone who asked, from the link in an email, to get no more church-wide messages.
ALTER TABLE "opt_in_preferences" ADD COLUMN "bulk_unsubscribed_at" TIMESTAMP(3);
