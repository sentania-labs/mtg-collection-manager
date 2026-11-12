-- Decks and their history: the list an account is working on, and immutable
-- snapshots of it. See docs/adr/0005-decks-and-history.md.
--
-- Every table here is owner-scoped in the way ADR 0002 lays down: owner_id
-- NOT NULL, row-level security enabled and forced, the one owner_isolation
-- policy, and composite foreign keys so a row cannot point at another
-- account's parent. A deck refers to the card catalog by oracle_id, and by
-- printing_id where a printing was chosen; the catalog never refers back.
-- Nothing here refers to inventory: a deck does not reserve the cards it
-- names.

-- ---------------------------------------------------------------------------
-- Decks
-- ---------------------------------------------------------------------------
CREATE TABLE deck (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id         uuid        NOT NULL REFERENCES app_user (id),
  name             text        NOT NULL,
  -- Scryfall's key for the format: legacy, modern, commander.
  format           text        NOT NULL,
  -- The latest revision: the one the working list is compared with. A deck
  -- that has never been saved has none. Its foreign key is added below, once
  -- deck_revision exists.
  head_revision_id uuid,
  -- The number given to the latest revision. Revisions are numbered per
  -- deck, from 1, and a number is never used twice.
  revision_count   integer     NOT NULL DEFAULT 0,
  -- When the working list last changed. A list that has changed since the
  -- latest revision, and then been left alone, is saved automatically.
  list_changed_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- A deleted deck keeps its rows and its history, so deleting can be undone.
  deleted_at       timestamptz,
  CONSTRAINT deck_owner_id_id_key UNIQUE (owner_id, id),
  CONSTRAINT deck_name_check
    CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 100),
  CONSTRAINT deck_format_check CHECK (format ~ '^[a-z0-9_]{1,40}$'),
  CONSTRAINT deck_revision_count_check CHECK (revision_count >= 0)
);

CREATE INDEX deck_owner ON deck (owner_id, updated_at DESC) WHERE deleted_at IS NULL;

ALTER TABLE deck ENABLE ROW LEVEL SECURITY;
ALTER TABLE deck FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON deck TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

-- No DELETE: a deck is marked deleted, never removed, because its revisions
-- refer to it and are never removed either.
GRANT SELECT, INSERT, UPDATE ON deck TO arcana_app;

-- ---------------------------------------------------------------------------
-- The working list: what the deck holds right now
-- ---------------------------------------------------------------------------
-- One row per card per zone per printing choice. A null printing_id means
-- "any printing". The application keeps one printing choice per card per
-- deck (decision D6), but the key allows the same card in two printings, so
-- lifting that rule later is not a migration.
CREATE TABLE deck_entry (
  id          bigint  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id    uuid    NOT NULL REFERENCES app_user (id),
  deck_id     uuid    NOT NULL,
  zone        text    NOT NULL,
  oracle_id   uuid    NOT NULL REFERENCES oracle_card (oracle_id),
  printing_id uuid    REFERENCES printing (printing_id),
  quantity    integer NOT NULL,
  CONSTRAINT deck_entry_deck_fkey
    FOREIGN KEY (owner_id, deck_id) REFERENCES deck (owner_id, id),
  CONSTRAINT deck_entry_key UNIQUE NULLS NOT DISTINCT (deck_id, zone, oracle_id, printing_id),
  -- Adding a zone (maybeboard, commander) is this one line.
  CONSTRAINT deck_entry_zone_check CHECK (zone IN ('main', 'side')),
  CONSTRAINT deck_entry_quantity_check CHECK (quantity BETWEEN 1 AND 999)
);

-- "Which of my decks use this card?"
CREATE INDEX deck_entry_card ON deck_entry (owner_id, oracle_id);

ALTER TABLE deck_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE deck_entry FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON deck_entry TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON deck_entry TO arcana_app;

-- ---------------------------------------------------------------------------
-- Revisions: immutable snapshots of a deck's list
-- ---------------------------------------------------------------------------
-- A revision is the whole list as it was at one moment, not a record of an
-- edit. Any two can be compared by comparing their rows; "the deck as it was
-- on a date" is the latest revision at or before that date.
--
-- parent_id is the revision this one was made on top of. Today that is
-- always the one before it, so history is a line; a branch is a second
-- revision with the same parent, and a table of named heads beside this one.
-- An event that needs to remember exactly what was played refers to
-- (owner_id, id) here.
CREATE TABLE deck_revision (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id         uuid        NOT NULL REFERENCES app_user (id),
  deck_id          uuid        NOT NULL,
  -- "r3": counted per deck, from 1.
  number           integer     NOT NULL,
  parent_id        uuid,
  -- saved: the account asked for it. auto: taken for them, after the list
  -- was left alone with unsaved changes, or before a restore or a replace
  -- would have overwritten unsaved changes. restore: an older revision
  -- brought back on top.
  kind             text        NOT NULL,
  -- The two things about a revision that may change after it is made.
  name             text,
  note             text,
  -- For a restore: the revision whose list this one repeats.
  restored_from_id uuid,
  -- SHA-256 of the list, as deck_revision_hash() works it out. Two
  -- revisions with the same hash hold the same list.
  content_hash     text        NOT NULL,
  main_count       integer     NOT NULL,
  side_count       integer     NOT NULL,
  -- The moment it was taken, not the moment its transaction began: an
  -- automatic revision and the restore that follows it are made in one
  -- transaction and are still in order. To the millisecond, so that the
  -- time the API reports is exactly the time stored, and asking for the deck
  -- "as of" a revision's own time finds that revision.
  created_at       timestamptz NOT NULL DEFAULT date_trunc('milliseconds', clock_timestamp()),
  CONSTRAINT deck_revision_owner_id_id_key UNIQUE (owner_id, id),
  CONSTRAINT deck_revision_owner_deck_id_key UNIQUE (owner_id, deck_id, id),
  CONSTRAINT deck_revision_deck_number_key UNIQUE (deck_id, number),
  CONSTRAINT deck_revision_deck_fkey
    FOREIGN KEY (owner_id, deck_id) REFERENCES deck (owner_id, id),
  -- A parent, and the revision a restore repeats, are revisions of the same deck.
  CONSTRAINT deck_revision_parent_fkey
    FOREIGN KEY (owner_id, deck_id, parent_id) REFERENCES deck_revision (owner_id, deck_id, id),
  CONSTRAINT deck_revision_restored_from_fkey
    FOREIGN KEY (owner_id, deck_id, restored_from_id)
    REFERENCES deck_revision (owner_id, deck_id, id),
  CONSTRAINT deck_revision_number_check CHECK (number >= 1),
  CONSTRAINT deck_revision_kind_check CHECK (kind IN ('saved', 'auto', 'restore')),
  CONSTRAINT deck_revision_restore_check CHECK ((kind = 'restore') = (restored_from_id IS NOT NULL)),
  CONSTRAINT deck_revision_name_check
    CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 100),
  CONSTRAINT deck_revision_note_check CHECK (char_length(note) BETWEEN 1 AND 2000),
  CONSTRAINT deck_revision_hash_check CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT deck_revision_counts_check CHECK (main_count >= 0 AND side_count >= 0)
);

ALTER TABLE deck_revision ENABLE ROW LEVEL SECURITY;
ALTER TABLE deck_revision FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON deck_revision TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

-- No DELETE, and UPDATE of the name and the note only. The trigger below
-- says the same thing to every role.
GRANT SELECT, INSERT ON deck_revision TO arcana_app;
GRANT UPDATE (name, note) ON deck_revision TO arcana_app;

CREATE TABLE deck_revision_entry (
  id          bigint  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id    uuid    NOT NULL REFERENCES app_user (id),
  revision_id uuid    NOT NULL,
  zone        text    NOT NULL,
  oracle_id   uuid    NOT NULL REFERENCES oracle_card (oracle_id),
  printing_id uuid    REFERENCES printing (printing_id),
  quantity    integer NOT NULL,
  CONSTRAINT deck_revision_entry_revision_fkey
    FOREIGN KEY (owner_id, revision_id) REFERENCES deck_revision (owner_id, id),
  CONSTRAINT deck_revision_entry_key
    UNIQUE NULLS NOT DISTINCT (revision_id, zone, oracle_id, printing_id),
  CONSTRAINT deck_revision_entry_zone_check CHECK (zone IN ('main', 'side')),
  CONSTRAINT deck_revision_entry_quantity_check CHECK (quantity BETWEEN 1 AND 999)
);

ALTER TABLE deck_revision_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE deck_revision_entry FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON deck_revision_entry TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

-- Written once, with its revision, and never again.
GRANT SELECT, INSERT ON deck_revision_entry TO arcana_app;

-- The head of a deck is one of that deck's own revisions.
ALTER TABLE deck ADD CONSTRAINT deck_head_revision_fkey
  FOREIGN KEY (owner_id, id, head_revision_id) REFERENCES deck_revision (owner_id, deck_id, id);

-- ---------------------------------------------------------------------------
-- What a list is, as one value
-- ---------------------------------------------------------------------------
-- A list is hashed as its rows, one line each, sorted, joined by newlines.
-- The working list and a revision are hashed the same way, so "has this deck
-- changed since its latest revision?" is one comparison. These run as the
-- caller, under its row-level security: a list the caller cannot see hashes
-- as an empty one.
CREATE FUNCTION deck_entry_line(p_zone text, p_oracle_id uuid, p_printing_id uuid, p_quantity integer)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT p_zone || ':' || p_oracle_id::text || ':'
      || coalesce(p_printing_id::text, '-') || ':' || p_quantity::text
$$;

CREATE FUNCTION deck_list_hash(p_deck_id uuid) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           coalesce(pg_catalog.string_agg(l.line, E'\n' ORDER BY l.line COLLATE "C"), ''),
           'UTF8')), 'hex')
    FROM (SELECT public.deck_entry_line(e.zone, e.oracle_id, e.printing_id, e.quantity) AS line
            FROM public.deck_entry e
           WHERE e.deck_id = p_deck_id) l
$$;

CREATE FUNCTION deck_revision_hash(p_revision_id uuid) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           coalesce(pg_catalog.string_agg(l.line, E'\n' ORDER BY l.line COLLATE "C"), ''),
           'UTF8')), 'hex')
    FROM (SELECT public.deck_entry_line(e.zone, e.oracle_id, e.printing_id, e.quantity) AS line
            FROM public.deck_revision_entry e
           WHERE e.revision_id = p_revision_id) l
$$;

REVOKE ALL ON FUNCTION deck_entry_line(text, uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION deck_list_hash(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION deck_revision_hash(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION deck_entry_line(text, uuid, uuid, integer) TO arcana_app;
GRANT EXECUTE ON FUNCTION deck_list_hash(uuid) TO arcana_app;
GRANT EXECUTE ON FUNCTION deck_revision_hash(uuid) TO arcana_app;

-- ---------------------------------------------------------------------------
-- A revision never changes
-- ---------------------------------------------------------------------------
-- Three guards. The grants above already keep the application role out; these
-- hold for every role, including the one that owns the tables, and would
-- still hold if a later migration granted too much by mistake.
--
-- 1. No revision is deleted, and nothing about one changes but its name and
--    its note.
CREATE FUNCTION deck_revision_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a deck revision is never deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deck_revision_immutable';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'name' - 'note')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'name' - 'note') THEN
    RAISE EXCEPTION 'only the name and the note of a deck revision can change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deck_revision_immutable';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER deck_revision_guard BEFORE UPDATE OR DELETE ON deck_revision
  FOR EACH ROW EXECUTE FUNCTION deck_revision_guard();

-- 2. No row of a revision's list is changed or deleted.
CREATE FUNCTION deck_revision_entry_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'the list of a deck revision never changes'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'deck_revision_immutable';
END
$$;

CREATE TRIGGER deck_revision_entry_guard BEFORE UPDATE OR DELETE ON deck_revision_entry
  FOR EACH ROW EXECUTE FUNCTION deck_revision_entry_guard();

-- 3. No row is added to a revision's list after the fact, and a revision is
--    never written with anything but its whole list. A revision records the
--    hash and the counts of its list, and those cannot change (guard 1). So:
--
--    - Rows given to a revision must leave it holding exactly the list its
--      hash and counts say. Checked when the statement that wrote them ends,
--      once for each revision it touched: a revision's list is written in one
--      statement, and a row slipped into an old revision is refused there.
--    - A revision must hold that list when its transaction commits. Checked
--      once for the revision, deferred, so that the revision is written
--      before its rows. This is what refuses a revision written with no rows,
--      or never given them.
--
--    Each revision is checked once per statement, not once per row, so the
--    cost of saving grows with the size of the list and no faster.
--
--    The checks run as the role that made the change, under its row-level
--    security; a revision that role cannot see is refused, never waved
--    through.
CREATE FUNCTION deck_revision_verify(p_revision_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_hash     text;
  v_main     integer;
  v_side     integer;
  v_now_hash text;
  v_now_main bigint;
  v_now_side bigint;
BEGIN
  SELECT r.content_hash, r.main_count, r.side_count INTO v_hash, v_main, v_side
    FROM public.deck_revision r WHERE r.id = p_revision_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'revision % cannot be checked by the session that changed it', p_revision_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deck_revision_visible';
  END IF;

  SELECT public.deck_revision_hash(p_revision_id),
         coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'main'), 0),
         coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'side'), 0)
    INTO v_now_hash, v_now_main, v_now_side
    FROM public.deck_revision_entry e WHERE e.revision_id = p_revision_id;

  IF v_now_hash <> v_hash OR v_now_main <> v_main OR v_now_side <> v_side THEN
    RAISE EXCEPTION 'revision % does not hold the list it was saved with', p_revision_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'deck_revision_content';
  END IF;
END
$$;

CREATE FUNCTION deck_revision_check() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM public.deck_revision_verify(NEW.id);
  RETURN NULL;
END
$$;

CREATE FUNCTION deck_revision_entry_check() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  FOR v_id IN SELECT DISTINCT n.revision_id FROM new_rows n LOOP
    PERFORM public.deck_revision_verify(v_id);
  END LOOP;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER deck_revision_check
  AFTER INSERT ON deck_revision
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION deck_revision_check();

CREATE TRIGGER deck_revision_entry_check
  AFTER INSERT ON deck_revision_entry
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION deck_revision_entry_check();
