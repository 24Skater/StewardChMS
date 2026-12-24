-- When a send to this recipient was last started, so that an interrupted run can be told from a slow one.
ALTER TABLE "message_recipients" ADD COLUMN "attempted_at" TIMESTAMP(3);
