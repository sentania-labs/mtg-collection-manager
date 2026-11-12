-- Reverses 0005_import_places.up.sql. Locations an import made stay; only the
-- record of which line went where is dropped.
ALTER TABLE import_row
  DROP CONSTRAINT import_row_place_check,
  DROP CONSTRAINT import_row_place_fkey,
  DROP COLUMN place_new,
  DROP COLUMN place_id,
  DROP COLUMN place_name;
