-- Migration 0012: Track dry_run mode on positions to isolate Practice vs Live hydration.

alter table positions add column dry_run integer;
