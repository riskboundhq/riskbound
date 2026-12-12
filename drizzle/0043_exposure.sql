-- What a decision exposes (docs/adr/0047): whether the action reaches a
-- customer, the public, money or data outside the organisation, and
-- whether the caller said so or it was read from the tool's name. Null for
-- decisions made before this existed.
ALTER TABLE "decisions" ADD COLUMN "exposure" jsonb;
