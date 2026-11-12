-- Reverses 0003_inventory.up.sql. Dropping a table drops its indexes,
-- triggers, policies and grants with it. Every account's inventory, locations
-- and import history go with these tables.
DROP TABLE inventory_ledger;
DROP TABLE import_row;
DROP TABLE import_batch;
DROP TABLE physical_copy;
DROP TABLE inventory_lot;
DROP TABLE location;

DROP FUNCTION inventory_lot_check();
DROP FUNCTION location_guard();
