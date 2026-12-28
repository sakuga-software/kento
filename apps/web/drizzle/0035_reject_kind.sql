-- KNT-219. The kind of a reject. Only adds a nullable column: the release before runs on it.
ALTER TABLE "finding_events" ADD COLUMN "reject_kind" text;
