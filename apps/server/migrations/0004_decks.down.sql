-- Reverses 0004_decks.up.sql. Dropping a table drops its indexes, triggers,
-- policies and grants with it. Every account's decks and every revision of
-- them go with these tables.
ALTER TABLE deck DROP CONSTRAINT deck_head_revision_fkey;

DROP TABLE deck_revision_entry;
DROP TABLE deck_revision;
DROP TABLE deck_entry;
DROP TABLE deck;

DROP FUNCTION deck_revision_entry_check();
DROP FUNCTION deck_revision_check();
DROP FUNCTION deck_revision_verify(uuid);
DROP FUNCTION deck_revision_entry_guard();
DROP FUNCTION deck_revision_guard();
DROP FUNCTION deck_revision_hash(uuid);
DROP FUNCTION deck_list_hash(uuid);
DROP FUNCTION deck_entry_line(text, uuid, uuid, integer);
