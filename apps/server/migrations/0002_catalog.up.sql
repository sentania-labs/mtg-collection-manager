-- Card catalog: sets, Oracle cards, printings, and the record of each sync.
-- See docs/adr/0003-card-catalog.md.
--
-- The catalog is global card data from Scryfall. Nothing an account owns is
-- stored here, and no table here has an owner_id. Account data (inventory,
-- decks) refers to these tables by oracle_id and printing_id and never the
-- other way round.
--
-- The application role only reads the catalog. The card data sync writes it,
-- as the owning role, from the worker process.

-- ---------------------------------------------------------------------------
-- Name search
-- ---------------------------------------------------------------------------
-- pg_trgm indexes substrings of the folded card name, which is what makes
-- "force of w" fast and lets a misspelling still find its card. It is a
-- trusted extension: the owner of the database can install it.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'the pg_trgm extension is not installed and % may not install it', current_user
      USING HINT = 'The role in DATABASE_URL should own the database. Otherwise, as a superuser, run in this database: CREATE EXTENSION pg_trgm;';
END
$$;

-- ---------------------------------------------------------------------------
-- Sets
-- ---------------------------------------------------------------------------
CREATE TABLE card_set (
  set_code    text        PRIMARY KEY,
  name        text        NOT NULL,
  set_type    text        NOT NULL,
  -- The earliest release date among the set's printings.
  released_at date,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Oracle cards: one row per card as the rules know it, whatever it was printed in
-- ---------------------------------------------------------------------------
CREATE TABLE oracle_card (
  oracle_id      uuid             PRIMARY KEY,  -- Scryfall's oracle_id
  name           text             NOT NULL,
  -- The name folded for comparison by foldCardName in @arcana/domain:
  -- lower case, no accents or apostrophes, single spaces.
  name_search    text             NOT NULL,
  type_line      text             NOT NULL,
  mana_cost      text,
  cmc            double precision NOT NULL,
  colors         text[]           NOT NULL,
  color_identity text[]           NOT NULL,
  -- For a card with several faces, the faces' texts joined, so one search covers both.
  oracle_text    text,
  layout         text             NOT NULL,
  -- { "<format>": "legal" | "not_legal" | "restricted" | "banned" }
  legalities     jsonb            NOT NULL,
  -- [{ name, manaCost, typeLine, oracleText, power, toughness, loyalty, defense }]
  faces          jsonb            NOT NULL,
  -- Tokens, emblems and art cards: things that are collected but never go in a deck.
  extra          boolean          GENERATED ALWAYS AS
                   (layout IN ('token', 'double_faced_token', 'emblem', 'art_series')) STORED,
  text_search    tsvector         GENERATED ALWAYS AS
                   (to_tsvector('english', coalesce(oracle_text, ''))) STORED,
  -- Set when a sync finds the card has no printing left upstream. Kept, not
  -- deleted, because account data may still refer to it.
  withdrawn_at   timestamptz,
  updated_at     timestamptz      NOT NULL DEFAULT now()
);

CREATE INDEX oracle_card_name_search_trgm ON oracle_card USING gin (name_search gin_trgm_ops);
CREATE INDEX oracle_card_name_search ON oracle_card (name_search text_pattern_ops);
CREATE INDEX oracle_card_text_search ON oracle_card USING gin (text_search);

-- ---------------------------------------------------------------------------
-- Printings: one row per card as it was printed in one set
-- ---------------------------------------------------------------------------
CREATE TABLE printing (
  printing_id      uuid          PRIMARY KEY,  -- Scryfall's card id
  oracle_id        uuid          NOT NULL REFERENCES oracle_card (oracle_id),
  set_code         text          NOT NULL REFERENCES card_set (set_code),
  -- Text, not a number: "12a", "★107", "A25-23".
  collector_number text          NOT NULL,
  lang             text          NOT NULL,
  released_at      date          NOT NULL,
  rarity           text          NOT NULL,
  finishes         text[]        NOT NULL,
  games            text[]        NOT NULL,
  border           text          NOT NULL,
  frame            text          NOT NULL,
  frame_effects    text[]        NOT NULL,
  promo            boolean       NOT NULL,
  promo_types      text[]        NOT NULL,
  digital          boolean       NOT NULL,
  full_art         boolean       NOT NULL,
  image_status     text          NOT NULL,
  -- One entry per side that has its own picture:
  -- [{ name, artist, images: { small, normal, large } | null }]
  faces            jsonb         NOT NULL,
  -- Scryfall's daily estimate. When it was taken is the bulk_updated_at of the
  -- latest successful catalog_sync, the same for every printing.
  price_usd        numeric(10,2),
  price_usd_foil   numeric(10,2),
  price_usd_etched numeric(10,2),
  -- Set when a sync no longer finds the printing upstream.
  withdrawn_at     timestamptz,
  updated_at       timestamptz   NOT NULL DEFAULT now()
);

CREATE INDEX printing_oracle_id ON printing (oracle_id);
CREATE INDEX printing_set_number ON printing (set_code, collector_number);

-- ---------------------------------------------------------------------------
-- Scryfall migrations: printings merged into another, or deleted, upstream
-- ---------------------------------------------------------------------------
CREATE TABLE printing_migration (
  migration_id    uuid        PRIMARY KEY,  -- Scryfall's migration id
  old_printing_id uuid        NOT NULL,
  -- The printing to use instead, for a merge. Null for a delete.
  new_printing_id uuid,
  strategy        text        NOT NULL,
  performed_at    date        NOT NULL,
  note            text,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  -- When this installation acted on it.
  applied_at      timestamptz,
  CONSTRAINT printing_migration_strategy_check CHECK (strategy IN ('merge', 'delete')),
  CONSTRAINT printing_migration_merge_target CHECK ((strategy = 'merge') = (new_printing_id IS NOT NULL))
);

CREATE INDEX printing_migration_old ON printing_migration (old_printing_id);

GRANT SELECT ON card_set, oracle_card, printing, printing_migration TO arcana_app;

-- ---------------------------------------------------------------------------
-- Sync record: every run of the card data sync, and the request for one
-- ---------------------------------------------------------------------------
-- An administrator asks for a sync by inserting a 'queued' row. The worker
-- picks it up. The worker also opens rows itself for scheduled runs, and for
-- another attempt after a run fails.
CREATE TABLE catalog_sync (
  id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trigger         text        NOT NULL,
  status          text        NOT NULL,
  requested_by    uuid        REFERENCES app_user (id),
  -- Load the bulk file even when it is the one already loaded.
  force           boolean     NOT NULL DEFAULT false,
  bulk_type       text        NOT NULL DEFAULT 'default_cards',
  -- Scryfall's timestamp on the bulk file this run loaded or found unchanged.
  bulk_updated_at timestamptz,
  -- Where the file came from: its download address, or a file name.
  source          text,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  counts          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  error           text,
  CONSTRAINT catalog_sync_trigger_check CHECK (trigger IN ('manual', 'schedule', 'retry', 'cli')),
  CONSTRAINT catalog_sync_status_check
    CHECK (status IN ('queued', 'running', 'succeeded', 'unchanged', 'failed'))
);

-- At most one sync is waiting or running at any time.
CREATE UNIQUE INDEX catalog_sync_one_outstanding ON catalog_sync ((true))
  WHERE status IN ('queued', 'running');

-- Row-level security is enabled but not forced: the worker updates these rows
-- as the owning role. The application role reads them and can only add a
-- request, as an administrator, in its own name.
ALTER TABLE catalog_sync ENABLE ROW LEVEL SECURITY;

CREATE POLICY catalog_sync_select ON catalog_sync FOR SELECT TO arcana_app
  USING (app_session_is_trusted());

CREATE POLICY catalog_sync_insert ON catalog_sync FOR INSERT TO arcana_app
  WITH CHECK (
    (SELECT app_actor_is_admin())
    AND requested_by = app_actor_id()
    AND status = 'queued'
    AND trigger = 'manual'
  );

-- A request says who asks and whether to force a reload, and nothing more.
-- The outcome columns are the worker's to write.
GRANT SELECT ON catalog_sync TO arcana_app;
GRANT INSERT (trigger, status, requested_by, force) ON catalog_sync TO arcana_app;
