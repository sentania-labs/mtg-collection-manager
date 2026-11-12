-- Where an imported line's cards go, when the file says. A ManaBox export
-- names the binder each card is in; the import keeps that. See
-- docs/adr/0004-inventory-and-import.md.
--
-- place_name  the location name the file gave, or its existing spelling; null
--             when the file named none and the batch's own location applies.
-- place_id    the account's location of that name: found when the preview was
--             worked out, or made when the import was committed.
-- place_new   the location does not exist yet and committing will make it.
--
-- Removing a location leaves the record of what was imported into it.
ALTER TABLE import_row
  ADD COLUMN place_name text,
  ADD COLUMN place_id   uuid,
  ADD COLUMN place_new  boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT import_row_place_fkey
    FOREIGN KEY (owner_id, place_id) REFERENCES location (owner_id, id)
    ON DELETE SET NULL (place_id),
  ADD CONSTRAINT import_row_place_check
    CHECK (place_new = false OR (place_name IS NOT NULL AND place_id IS NULL));
