-- Inventory: what each account owns, where it is kept, and how it got there.
-- See docs/adr/0004-inventory-and-import.md.
--
-- Every table here is owner-scoped in the way ADR 0002 lays down: owner_id
-- NOT NULL, row-level security enabled and forced, the one owner_isolation
-- policy, and composite foreign keys so a row cannot point at another
-- account's parent. Inventory refers to the card catalog by printing_id and
-- oracle_id; the catalog never refers back.

-- ---------------------------------------------------------------------------
-- Locations: where cards are physically kept
-- ---------------------------------------------------------------------------
CREATE TABLE location (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid        NOT NULL REFERENCES app_user (id),
  name       text        NOT NULL,
  kind       text        NOT NULL DEFAULT 'other',
  -- A location may sit inside another: a page in a binder, a box on a shelf.
  parent_id  uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT location_owner_id_id_key UNIQUE (owner_id, id),
  CONSTRAINT location_parent_fkey
    FOREIGN KEY (owner_id, parent_id) REFERENCES location (owner_id, id),
  CONSTRAINT location_name_check
    CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  CONSTRAINT location_kind_check CHECK (kind IN ('binder', 'box', 'deck_box', 'other')),
  CONSTRAINT location_not_own_parent CHECK (parent_id <> id)
);

-- One name per place: two locations side by side cannot share a name,
-- whatever its capitalisation. Top-level locations are side by side too.
CREATE UNIQUE INDEX location_sibling_name_key
  ON location (owner_id, parent_id, lower(name)) NULLS NOT DISTINCT;

-- A location cannot end up inside itself, however long the way round.
CREATE FUNCTION location_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_at    uuid := NEW.parent_id;
  v_steps integer := 0;
BEGIN
  WHILE v_at IS NOT NULL LOOP
    IF v_at = NEW.id OR v_steps >= 64 THEN
      RAISE EXCEPTION 'a location cannot be inside itself'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'location_no_cycle';
    END IF;
    v_steps := v_steps + 1;
    v_at := (SELECT l.parent_id FROM public.location l WHERE l.id = v_at);
  END LOOP;
  RETURN NEW;
END
$$;

CREATE TRIGGER location_guard BEFORE INSERT OR UPDATE OF parent_id ON location
  FOR EACH ROW EXECUTE FUNCTION location_guard();

ALTER TABLE location ENABLE ROW LEVEL SECURITY;
ALTER TABLE location FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON location TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON location TO arcana_app;

-- ---------------------------------------------------------------------------
-- Lots: a quantity of identical cards in one place
-- ---------------------------------------------------------------------------
-- "Identical" means the same printing, finish, condition and language, kept
-- in the same location. A lot is never deleted, because its ledger refers to
-- it: a lot whose cards have all gone stays, at quantity zero, as the record
-- that they were once there.
CREATE TABLE inventory_lot (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid        NOT NULL REFERENCES app_user (id),
  printing_id uuid        NOT NULL REFERENCES printing (printing_id),
  finish      text        NOT NULL,
  condition   text        NOT NULL,
  -- The language of the physical cards. The catalog holds one printing per
  -- set and collector number, in English where there is one (decision D7).
  language    text        NOT NULL,
  -- Null when the cards have not been put anywhere in particular.
  location_id uuid,
  quantity    integer     NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_lot_owner_id_id_key UNIQUE (owner_id, id),
  CONSTRAINT inventory_lot_location_fkey
    FOREIGN KEY (owner_id, location_id) REFERENCES location (owner_id, id),
  CONSTRAINT inventory_lot_quantity_check CHECK (quantity >= 0),
  CONSTRAINT inventory_lot_finish_check CHECK (finish IN ('nonfoil', 'foil', 'etched')),
  CONSTRAINT inventory_lot_condition_check CHECK (condition IN ('NM', 'LP', 'MP', 'HP', 'DMG')),
  CONSTRAINT inventory_lot_language_check CHECK (language ~ '^[a-z]{2,3}$')
);

-- One lot per kind of card per place, among the lots that hold cards. Empty
-- lots are history and are left out, so that an emptied lot never stands in
-- the way of a move, a merge or the removal of its location.
CREATE UNIQUE INDEX inventory_lot_key
  ON inventory_lot (owner_id, printing_id, finish, condition, language, location_id)
  NULLS NOT DISTINCT
  WHERE quantity > 0;

CREATE INDEX inventory_lot_location ON inventory_lot (location_id) WHERE location_id IS NOT NULL;

ALTER TABLE inventory_lot ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_lot FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON inventory_lot TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

-- No DELETE: see above.
GRANT SELECT, INSERT, UPDATE ON inventory_lot TO arcana_app;

-- ---------------------------------------------------------------------------
-- Physical copies: one particular card out of a lot
-- ---------------------------------------------------------------------------
-- A copy is a member of its lot, not an addition to it: four cards of which
-- one is individually identified are still four cards. Alter images and
-- provenance, when they are built, are new tables that refer to
-- (owner_id, id) here.
CREATE TABLE physical_copy (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid        NOT NULL REFERENCES app_user (id),
  lot_id     uuid        NOT NULL,
  label      text        NOT NULL,
  note       text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT physical_copy_owner_id_id_key UNIQUE (owner_id, id),
  CONSTRAINT physical_copy_lot_fkey
    FOREIGN KEY (owner_id, lot_id) REFERENCES inventory_lot (owner_id, id),
  CONSTRAINT physical_copy_label_check
    CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 80),
  CONSTRAINT physical_copy_note_check CHECK (char_length(note) <= 2000)
);

CREATE INDEX physical_copy_lot ON physical_copy (lot_id);

ALTER TABLE physical_copy ENABLE ROW LEVEL SECURITY;
ALTER TABLE physical_copy FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON physical_copy TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON physical_copy TO arcana_app;

-- ---------------------------------------------------------------------------
-- Imports: a file, previewed line by line, then applied
-- ---------------------------------------------------------------------------
-- A batch is written when a file is previewed. Committing it applies the rows
-- that were previewed; nothing is parsed a second time.
CREATE TABLE import_batch (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      uuid        NOT NULL REFERENCES app_user (id),
  -- "Import #3": counted per account, given when the batch is committed.
  number        integer,
  source_format text        NOT NULL,
  filename      text,
  -- SHA-256 of the file's text, to recognise the same file imported again.
  file_sha256   text        NOT NULL,
  mode          text        NOT NULL,
  -- Where the imported cards go. Null: nowhere in particular.
  location_id   uuid,
  status        text        NOT NULL DEFAULT 'preview',
  -- Counts from the last reconciliation; fixed when the batch is committed.
  summary       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  committed_at  timestamptz,
  undone_at     timestamptz,
  CONSTRAINT import_batch_owner_id_id_key UNIQUE (owner_id, id),
  CONSTRAINT import_batch_owner_number_key UNIQUE (owner_id, number),
  -- Removing a location leaves the record of what was imported into it.
  CONSTRAINT import_batch_location_fkey
    FOREIGN KEY (owner_id, location_id) REFERENCES location (owner_id, id)
    ON DELETE SET NULL (location_id),
  CONSTRAINT import_batch_format_check CHECK (source_format IN ('manabox', 'moxfield', 'text')),
  CONSTRAINT import_batch_mode_check CHECK (mode IN ('add', 'set')),
  CONSTRAINT import_batch_status_check CHECK (status IN ('preview', 'committed', 'undone')),
  CONSTRAINT import_batch_sha256_check CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT import_batch_filename_check CHECK (char_length(filename) <= 255),
  CONSTRAINT import_batch_committed_check
    CHECK ((status = 'preview') = (number IS NULL) AND (status = 'preview') = (committed_at IS NULL)),
  CONSTRAINT import_batch_undone_check CHECK ((status = 'undone') = (undone_at IS NOT NULL))
);

CREATE INDEX import_batch_file ON import_batch (owner_id, file_sha256);

ALTER TABLE import_batch ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_batch FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON import_batch TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

-- DELETE is for discarding a preview. The application never deletes a batch
-- that was committed.
GRANT SELECT, INSERT, UPDATE, DELETE ON import_batch TO arcana_app;

CREATE TABLE import_row (
  id                  bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id            uuid        NOT NULL REFERENCES app_user (id),
  batch_id            uuid        NOT NULL,
  -- The line of the file this row was read from, counted from 1.
  line_no             integer     NOT NULL,
  -- The line as the parser read it, before anything was decided about it.
  raw                 jsonb       NOT NULL,
  -- What the account chose for this line in the preview:
  -- { oracleId?, printingId?, finish?, condition?, language? }
  fix                 jsonb       NOT NULL DEFAULT '{}'::jsonb,

  -- Resolution: what the line turned out to mean. It depends on the file, the
  -- catalog and the fix, and not on what the account already owns.
  oracle_id           uuid        REFERENCES oracle_card (oracle_id),
  -- The cards a printing may be chosen from, when the line names more than one.
  candidates          uuid[]      NOT NULL DEFAULT '{}',
  printing_id         uuid        REFERENCES printing (printing_id),
  finish              text,
  condition           text,
  language            text,
  quantity            integer,
  issue               text,
  message             text,
  -- { kind: 'card' | 'finish' | 'condition' | 'language', ... }
  suggestion          jsonb,

  -- Reconciliation: what committing the line would do to the collection.
  status              text        NOT NULL,
  -- The earlier line of the same file this one names the same cards as. Its
  -- quantity is counted on that line.
  combined_into       integer,
  -- The lot the line's cards join, once known: the existing lot in a
  -- preview, the lot written to after a commit.
  lot_id              uuid,
  lot_quantity_before integer,
  -- This line's quantity plus that of the lines combined into it.
  effective_quantity  integer,
  delta               integer     NOT NULL DEFAULT 0,

  CONSTRAINT import_row_batch_line_key UNIQUE (batch_id, line_no),
  CONSTRAINT import_row_batch_fkey
    FOREIGN KEY (owner_id, batch_id) REFERENCES import_batch (owner_id, id) ON DELETE CASCADE,
  CONSTRAINT import_row_lot_fkey
    FOREIGN KEY (owner_id, lot_id) REFERENCES inventory_lot (owner_id, id),
  CONSTRAINT import_row_status_check
    CHECK (status IN ('new', 'merge', 'needs_printing', 'problem')),
  CONSTRAINT import_row_quantity_check CHECK (quantity >= 1)
);

ALTER TABLE import_row ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_row FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON import_row TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON import_row TO arcana_app;

-- ---------------------------------------------------------------------------
-- The ledger: every change to a lot's quantity, and why
-- ---------------------------------------------------------------------------
-- Append-only: no UPDATE or DELETE grant exists. A lot's quantity is always
-- the sum of its ledger rows, which the constraint trigger below enforces.
CREATE TABLE inventory_ledger (
  id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id        uuid        NOT NULL REFERENCES app_user (id),
  lot_id          uuid        NOT NULL,
  delta           integer     NOT NULL,
  reason          text        NOT NULL,
  import_batch_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_ledger_lot_fkey
    FOREIGN KEY (owner_id, lot_id) REFERENCES inventory_lot (owner_id, id),
  CONSTRAINT inventory_ledger_batch_fkey
    FOREIGN KEY (owner_id, import_batch_id) REFERENCES import_batch (owner_id, id),
  CONSTRAINT inventory_ledger_delta_check CHECK (delta <> 0),
  CONSTRAINT inventory_ledger_reason_check
    CHECK (reason IN ('add', 'adjust', 'move', 'import', 'import_undo')),
  CONSTRAINT inventory_ledger_batch_check
    CHECK ((reason IN ('import', 'import_undo')) = (import_batch_id IS NOT NULL))
);

CREATE INDEX inventory_ledger_lot ON inventory_ledger (lot_id);
CREATE INDEX inventory_ledger_batch ON inventory_ledger (import_batch_id)
  WHERE import_batch_id IS NOT NULL;

ALTER TABLE inventory_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_ledger FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON inventory_ledger TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

GRANT SELECT, INSERT ON inventory_ledger TO arcana_app;

-- ---------------------------------------------------------------------------
-- What must hold for every lot when a transaction commits
-- ---------------------------------------------------------------------------
-- 1. Its quantity equals the sum of its ledger rows.
-- 2. It has no more individually identified copies than it has cards.
--
-- Checked at commit, not statement by statement, so that a transaction may
-- write the lot and its ledger row in either order, and may move a copy to
-- another lot before or after moving the card. The check runs as the role
-- that made the change, under its row-level security; a lot that role cannot
-- see is refused, never waved through.
CREATE FUNCTION inventory_lot_check() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_lot_id   uuid;
  v_quantity integer;
  v_ledger   bigint;
  v_copies   bigint;
BEGIN
  IF TG_TABLE_NAME = 'inventory_lot' THEN
    v_lot_id := (pg_catalog.to_jsonb(NEW) ->> 'id')::pg_catalog.uuid;
  ELSE
    v_lot_id := (pg_catalog.to_jsonb(NEW) ->> 'lot_id')::pg_catalog.uuid;
  END IF;

  SELECT l.quantity INTO v_quantity FROM public.inventory_lot l WHERE l.id = v_lot_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'lot % cannot be checked by the session that changed it', v_lot_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'inventory_lot_visible';
  END IF;

  SELECT coalesce(sum(g.delta), 0) INTO v_ledger
    FROM public.inventory_ledger g WHERE g.lot_id = v_lot_id;
  IF v_ledger <> v_quantity THEN
    RAISE EXCEPTION 'lot % holds % but its ledger adds up to %', v_lot_id, v_quantity, v_ledger
      USING ERRCODE = 'check_violation', CONSTRAINT = 'inventory_lot_ledger_balance';
  END IF;

  SELECT count(*) INTO v_copies FROM public.physical_copy c WHERE c.lot_id = v_lot_id;
  IF v_copies > v_quantity THEN
    RAISE EXCEPTION 'lot % holds % but has % individually identified copies',
        v_lot_id, v_quantity, v_copies
      USING ERRCODE = 'check_violation', CONSTRAINT = 'inventory_lot_copies_fit';
  END IF;

  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER inventory_lot_check
  AFTER INSERT OR UPDATE OF quantity ON inventory_lot
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION inventory_lot_check();

CREATE CONSTRAINT TRIGGER inventory_ledger_check
  AFTER INSERT ON inventory_ledger
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION inventory_lot_check();

CREATE CONSTRAINT TRIGGER physical_copy_check
  AFTER INSERT OR UPDATE OF lot_id ON physical_copy
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION inventory_lot_check();
