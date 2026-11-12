import React, { useEffect, useRef, useState } from 'react';
import {
  api,
  type CollectionCard,
  type CollectionLot,
  type CollectionResponse,
  type CollectionSet,
  type LocationItem,
} from '../api/client';

const FINISH_LABELS: Record<string, string> = {
  nonfoil: 'Nonfoil',
  foil: 'Foil',
  etched: 'Etched',
};

const CONDITION_LABELS: Record<string, string> = {
  NM: 'Near mint',
  LP: 'Lightly played',
  MP: 'Moderately played',
  HP: 'Heavily played',
  DMG: 'Damaged',
};

const COLOR_NAMES: Record<string, string> = {
  W: 'White',
  U: 'Blue',
  B: 'Black',
  R: 'Red',
  G: 'Green',
  C: 'Colorless',
};

const formatCurrency = (val: string | number | null | undefined): string => {
  const num = typeof val === 'number' ? val : Number(val ?? 0);
  if (Number.isNaN(num)) return '$0.00';
  return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export const CollectionView: React.FC = () => {
  // Query parameters state
  const [query, setQuery] = useState('');
  const [setFilter, setSetFilter] = useState('');
  const [colors, setColors] = useState<string[]>([]);
  const [finishFilter, setFinishFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [importFilter, setImportFilter] = useState<string | null>(null);
  const [group, setGroup] = useState<'card' | 'printing'>('card');
  const [sort, setSort] = useState<string>('name');
  const [dir, setDir] = useState<'asc' | 'desc'>('asc');

  // Server data
  const [data, setData] = useState<CollectionResponse | null>(null);
  const [sets, setSets] = useState<CollectionSet[]>([]);
  const [locations, setLocations] = useState<LocationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Expanded cards when grouped by card
  const [openCards, setOpenCards] = useState<Record<string, boolean>>({});

  // Adding cards bar
  const [addingOpen, setAddingOpen] = useState(false);
  const [addCardQuery, setAddCardQuery] = useState('');
  const [addCardResults, setAddCardResults] = useState<Array<{ oracleId: string; name: string }>>(
    [],
  );
  const [selectedAddCard, setSelectedAddCard] = useState<{
    oracleId: string;
    name: string;
  } | null>(null);
  const [addPrintings, setAddPrintings] = useState<
    Array<{
      printingId: string;
      set: { code: string; name: string };
      collectorNumber: string;
      finishes: string[];
    }>
  >([]);
  const [addPrintingId, setAddPrintingId] = useState('');
  const [addFinish, setAddFinish] = useState<'nonfoil' | 'foil' | 'etched'>('nonfoil');
  const [addCondition, setAddCondition] = useState<'NM' | 'LP' | 'MP' | 'HP' | 'DMG'>('NM');
  const [addQuantity, setAddQuantity] = useState(1);
  const [addLocationId, setAddLocationId] = useState<string>('');
  const [addError, setAddError] = useState<string | null>(null);
  const [addSuccess, setAddSuccess] = useState<string | null>(null);

  // New location modal/inline state
  const [newLocationName, setNewLocationName] = useState('');
  const [showAddLocation, setShowAddLocation] = useState(false);

  // Lot removal confirmation and undo state
  const [confirmDeleteLotId, setConfirmDeleteLotId] = useState<string | null>(null);
  const [undoRemovedLot, setUndoRemovedLot] = useState<{
    id: string;
    cardName: string;
    previousQty: number;
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const queryGenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;
  const pendingQuantitiesRef = useRef<Map<string, number>>(new Map());
  const lotQueuesRef = useRef<Map<string, Promise<void>>>(new Map());

  // Check URL hash for import filter on mount: e.g. #/collection?import=...
  useEffect(() => {
    const raw = window.location.hash.split('?')[1];
    if (raw) {
      const sp = new URLSearchParams(raw);
      const imp = sp.get('import');
      if (imp) {
        setImportFilter(imp);
      }
    }
  }, []);

  // Keyboard shortcut '/' to focus search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Load sets and locations
  useEffect(() => {
    api
      .getCollectionSets()
      .then(setSets)
      .catch(() => {
        setSets([]);
      });
    api
      .getLocations()
      .then(setLocations)
      .catch(() => {
        setLocations([]);
      });
  }, []);

  // Locally update a lot in state immediately (optimistic UI)
  const updateLotLocally = (lotId: string, updates: Partial<CollectionLot>) => {
    setData((prev) => {
      if (!prev) return prev;
      if (prev.group === 'card') {
        const nextCards = prev.cards
          .map((c) => {
            const hasLot = c.lots.some((l) => l.id === lotId);
            if (!hasLot) return c;
            const nextLots = c.lots
              .map((l) => (l.id === lotId ? { ...l, ...updates } : l))
              .filter((l) => l.quantity > 0);
            if (nextLots.length === 0) return null;
            const ownedTotal = nextLots.reduce((sum, l) => sum + l.quantity, 0);
            return { ...c, lots: nextLots, ownedTotal };
          })
          .filter((c): c is CollectionCard => c !== null);
        return { ...prev, cards: nextCards };
      } else {
        const nextLots = prev.lots
          .map((l) => (l.id === lotId ? { ...l, ...updates } : l))
          .filter((l) => l.quantity > 0);
        return { ...prev, lots: nextLots };
      }
    });
  };

  // Fetch collection data when filters change
  const fetchCollection = async (isLoadMore = false, silent = false, overrideLimit?: number) => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const ac = new AbortController();
    abortRef.current = ac;
    const currentGen = ++queryGenRef.current;

    if (isLoadMore) {
      setLoadingMore(true);
    } else if (!silent) {
      setLoading(true);
    }
    setError(null);

    const currentOffset =
      isLoadMore && dataRef.current
        ? group === 'card'
          ? dataRef.current.cards.length
          : dataRef.current.lots.length
        : 0;
    const currentCount = dataRef.current
      ? group === 'card'
        ? dataRef.current.cards.length
        : dataRef.current.lots.length
      : 0;
    const fetchLimit = isLoadMore
      ? 50
      : (overrideLimit ?? (silent ? Math.min(200, Math.max(50, currentCount)) : 50));

    try {
      const res = await api.getCollection(
        {
          q: query.trim() || undefined,
          set: setFilter || undefined,
          colors: colors.length > 0 ? colors.join(',') : undefined,
          finish: finishFilter || undefined,
          location: locationFilter || undefined,
          import: importFilter || undefined,
          group,
          sort,
          dir,
          limit: fetchLimit,
          offset: currentOffset,
        },
        { signal: ac.signal },
      );

      if (queryGenRef.current !== currentGen) return;

      if (isLoadMore && dataRef.current) {
        setData({
          ...res,
          cards: group === 'card' ? [...dataRef.current.cards, ...res.cards] : [],
          lots: group === 'printing' ? [...dataRef.current.lots, ...res.lots] : [],
        });
      } else {
        if (silent && currentCount > 200 && dataRef.current) {
          // If we had more than 200 items loaded (beyond backend limit of 200),
          // preserve rows beyond what was refetched so the list does not collapse.
          if (group === 'card') {
            const extra = dataRef.current.cards.slice(res.cards.length);
            setData({ ...res, cards: [...res.cards, ...extra] });
          } else {
            const extra = dataRef.current.lots.slice(res.lots.length);
            setData({ ...res, lots: [...res.lots, ...extra] });
          }
        } else {
          setData(res);
        }
        // If exactly 1 card matched, automatically expand it per spec/mockup
        if (res.group === 'card' && res.cards.length === 1 && res.cards[0]) {
          setOpenCards({ [res.cards[0].oracleId]: true });
        }
      }
    } catch (err: unknown) {
      if (queryGenRef.current !== currentGen) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Could not load collection.');
    } finally {
      if (queryGenRef.current === currentGen) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    void fetchCollection(false);
  }, [query, setFilter, colors, finishFilter, locationFilter, importFilter, group, sort, dir]);

  // Handle color toggle
  const toggleColor = (c: string) => {
    setColors((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));
  };

  // Handle sort header click
  const handleSort = (columnKey: string) => {
    if (sort === columnKey) {
      setDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSort(columnKey);
      setDir(columnKey === 'quantity' || columnKey === 'value' ? 'desc' : 'asc');
    }
  };

  // Lot quantity adjustment with serialization and optimistic updates
  const handleLotQuantityDelta = (lot: CollectionLot, delta: number) => {
    const currentQty = pendingQuantitiesRef.current.get(lot.id) ?? lot.quantity;
    const newQty = currentQty + delta;
    if (newQty < 1) {
      setConfirmDeleteLotId(lot.id);
      return;
    }

    pendingQuantitiesRef.current.set(lot.id, newQty);
    updateLotLocally(lot.id, { quantity: newQty });

    const currentPromise = lotQueuesRef.current.get(lot.id) ?? Promise.resolve();
    const nextPromise = currentPromise
      .then(async () => {
        const targetQty = pendingQuantitiesRef.current.get(lot.id) ?? newQty;
        await api.updateCollectionLot(lot.id, { quantity: targetQty });
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Could not change quantity.');
      })
      .finally(async () => {
        if (lotQueuesRef.current.get(lot.id) === nextPromise) {
          lotQueuesRef.current.delete(lot.id);
          pendingQuantitiesRef.current.delete(lot.id);
          const current = dataRef.current;
          const count = current
            ? current.group === 'card'
              ? current.cards.length
              : current.lots.length
            : 0;
          await fetchCollection(false, true, Math.min(200, Math.max(50, count)));
        }
      });

    lotQueuesRef.current.set(lot.id, nextPromise);
  };

  const handleExecuteDelete = async (lot: CollectionLot) => {
    setConfirmDeleteLotId(null);
    setUndoRemovedLot({
      id: lot.id,
      cardName: lot.printing.name,
      previousQty: lot.quantity,
    });
    try {
      await api.updateCollectionLot(lot.id, { quantity: 0 });
      const current = dataRef.current;
      const count = current
        ? current.group === 'card'
          ? current.cards.length
          : current.lots.length
        : 0;
      await fetchCollection(false, true, Math.min(200, Math.max(50, count)));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not remove card.');
    }
  };

  const handleUndoRemoveLot = async () => {
    if (!undoRemovedLot) return;
    const toRestore = undoRemovedLot;
    setUndoRemovedLot(null);
    try {
      await api.updateCollectionLot(toRestore.id, { quantity: toRestore.previousQty });
      const current = dataRef.current;
      const count = current
        ? current.group === 'card'
          ? current.cards.length
          : current.lots.length
        : 0;
      await fetchCollection(false, true, Math.min(200, Math.max(50, count)));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not restore card.');
    }
  };

  // Lot location change
  const handleLotLocationChange = async (lot: CollectionLot, locId: string) => {
    try {
      const loc = locations.find((l) => l.id === locId) ?? null;
      updateLotLocally(lot.id, {
        location: loc ? { id: loc.id, name: loc.name } : null,
      });
      await api.updateCollectionLot(lot.id, {
        locationId: locId ? locId : null,
      });
      const current = dataRef.current;
      const count = current
        ? current.group === 'card'
          ? current.cards.length
          : current.lots.length
        : 0;
      await fetchCollection(false, true, Math.min(200, Math.max(50, count)));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not move lot.');
    }
  };

  // Toggle card row expansion
  const toggleCardOpen = (oracleId: string) => {
    setOpenCards((prev) => ({ ...prev, [oracleId]: !prev[oracleId] }));
  };

  // Clear all filters
  const clearFilters = () => {
    setQuery('');
    setSetFilter('');
    setColors([]);
    setFinishFilter('');
    setLocationFilter('');
    setImportFilter(null);
  };

  // Add card search
  const handleAddSearch = async (val: string) => {
    setAddCardQuery(val);
    if (!val.trim()) {
      setAddCardResults([]);
      return;
    }
    try {
      const res = await api.searchCards({ q: val.trim(), limit: 5 });
      setAddCardResults(res.cards.map((c) => ({ oracleId: c.oracleId, name: c.name })));
    } catch {
      setAddCardResults([]);
    }
  };

  // Select card to add
  const handlePickCardToAdd = async (card: { oracleId: string; name: string }) => {
    setSelectedAddCard(card);
    setAddCardResults([]);
    setAddPrintingId('');
    setAddPrintings([]);
    setAddError(null);
    try {
      const res = await api.getPrintings(card.oracleId);
      const prs = res.printings.map((p) => ({
        printingId: p.printingId,
        set: p.set,
        collectorNumber: p.collectorNumber,
        finishes: p.finishes,
      }));
      setAddPrintings(prs);
      const first = prs[0];
      if (first) {
        setAddPrintingId(first.printingId);
        const fin = first.finishes.includes('nonfoil')
          ? 'nonfoil'
          : (first.finishes[0] as 'nonfoil' | 'foil' | 'etched' | undefined);
        setAddFinish(fin ?? 'nonfoil');
      }
    } catch (err: unknown) {
      setAddPrintings([]);
      setAddPrintingId('');
      setAddError(err instanceof Error ? err.message : 'Could not load printings for this card.');
    }
  };

  // Execute add card
  const handleDoAdd = async () => {
    if (!addPrintingId) return;
    setAddError(null);
    setAddSuccess(null);
    try {
      await api.addCollectionLot({
        printingId: addPrintingId,
        finish: addFinish,
        condition: addCondition,
        quantity: addQuantity,
        locationId: addLocationId ? addLocationId : null,
      });
      setAddSuccess(
        `Added ${addQuantity} copy of ${selectedAddCard ? selectedAddCard.name : 'card'}.`,
      );
      setSelectedAddCard(null);
      setAddPrintingId('');
      setAddPrintings([]);
      setAddCardQuery('');
      void fetchCollection(false);
    } catch (err: unknown) {
      setAddError(err instanceof Error ? err.message : 'Could not add cards.');
    }
  };

  // Create new location
  const handleCreateLocation = async () => {
    if (!newLocationName.trim()) return;
    try {
      const res = await api.createLocation({ name: newLocationName.trim() });
      setLocations((prev) => [...prev, res.location]);
      setAddLocationId(res.location.id);
      setNewLocationName('');
      setShowAddLocation(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not create location.');
    }
  };

  // Active filter items for chips
  const activeFilters: Array<{ key: string; label: string; clear: () => void }> = [];
  if (importFilter) {
    activeFilters.push({
      key: 'import',
      label: `Only import #${importFilter.slice(0, 8)}`,
      clear: () => {
        setImportFilter(null);
      },
    });
  }
  if (query.trim()) {
    activeFilters.push({
      key: 'q',
      label: `“${query.trim()}”`,
      clear: () => {
        setQuery('');
      },
    });
  }
  if (setFilter) {
    activeFilters.push({
      key: 'set',
      label: `Set ${setFilter}`,
      clear: () => {
        setSetFilter('');
      },
    });
  }
  if (colors.length > 0) {
    activeFilters.push({
      key: 'col',
      label: colors.map((c) => COLOR_NAMES[c] ?? c).join(' or '),
      clear: () => {
        setColors([]);
      },
    });
  }
  if (finishFilter) {
    activeFilters.push({
      key: 'fin',
      label: FINISH_LABELS[finishFilter] ?? finishFilter,
      clear: () => {
        setFinishFilter('');
      },
    });
  }
  if (locationFilter) {
    const locName = locations.find((l) => l.id === locationFilter)?.name ?? locationFilter;
    activeFilters.push({
      key: 'loc',
      label: `In ${locName}`,
      clear: () => {
        setLocationFilter('');
      },
    });
  }

  const totals = data?.collection;
  const matched = data?.matched;
  const hasActiveFilters = activeFilters.length > 0;
  const isCollectionEmpty = totals ? totals.cards === 0 : false;
  const noMatches = matched ? matched.cards === 0 && matched.lots === 0 : false;

  const totalOwnedFormatted = totals
    ? `${totals.cards.toLocaleString()} cards · ${totals.distinctCards} different cards · ${totals.printings} printings · ${formatCurrency(totals.value)}`
    : '';

  return (
    <div className="collection-view">
      {/* Header */}
      <div className="hd">
        <h1>Collection</h1>
        <span className="meta" id="c-tot">
          {totalOwnedFormatted}
        </span>
        <span className="r">
          <button
            className="btn"
            data-act="c-add"
            aria-expanded={addingOpen}
            onClick={() => {
              setAddingOpen((prev) => !prev);
            }}
          >
            {addingOpen ? 'Close add' : 'Add cards'}
          </button>
          <a className="btn" href="#/import">
            Import
          </a>
        </span>
      </div>

      {/* Toolbar */}
      <div className="tb" role="search">
        <input
          type="search"
          id="c-q"
          ref={searchInputRef}
          className="wide"
          size={34}
          placeholder="Search name, type, set, location…  ( / )"
          aria-label="Search collection"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
        />

        <label className="hm">
          Set{' '}
          <select
            value={setFilter}
            onChange={(e) => {
              setSetFilter(e.target.value);
            }}
            aria-label="Filter by set"
          >
            <option value="">Any</option>
            {sets.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} — {s.name} ({s.cards})
              </option>
            ))}
          </select>
        </label>

        <span className="hm" role="group" aria-label="Filter by color">
          {(['W', 'U', 'B', 'R', 'G', 'C'] as const).map((col) => (
            <button
              key={col}
              type="button"
              className={`pip c${col}`}
              aria-pressed={colors.includes(col)}
              aria-label={COLOR_NAMES[col]}
              title={COLOR_NAMES[col]}
              onClick={() => {
                toggleColor(col);
              }}
            >
              {col}
            </button>
          ))}
        </span>

        <label className="hm">
          Finish{' '}
          <select
            value={finishFilter}
            onChange={(e) => {
              setFinishFilter(e.target.value);
            }}
            aria-label="Filter by finish"
          >
            <option value="">Any</option>
            <option value="nonfoil">Nonfoil</option>
            <option value="foil">Foil</option>
            <option value="etched">Etched</option>
          </select>
        </label>

        <label>
          Location{' '}
          <select
            value={locationFilter}
            onChange={(e) => {
              setLocationFilter(e.target.value);
            }}
            aria-label="Filter by location"
          >
            <option value="">Any</option>
            {locations.map((loc) => (
              <option key={loc.id} value={loc.id}>
                {loc.name}
              </option>
            ))}
          </select>
        </label>

        <span className="seg" role="group" aria-label="Rows show">
          <button
            type="button"
            aria-pressed={group === 'card'}
            onClick={() => {
              setGroup('card');
              setSort('name');
            }}
          >
            By card
          </button>
          <button
            type="button"
            aria-pressed={group === 'printing'}
            onClick={() => {
              setGroup('printing');
              setSort('name');
            }}
          >
            By printing
          </button>
        </span>
      </div>

      {/* Inline Add Cards bar */}
      {addingOpen && (
        <div className="note tb" style={{ margin: '8px 0' }}>
          <b>Add to collection</b>{' '}
          {!selectedAddCard ? (
            <span style={{ position: 'relative', display: 'inline-block' }}>
              <input
                type="text"
                placeholder="Card name…"
                aria-label="Card name to add"
                value={addCardQuery}
                onChange={(e) => void handleAddSearch(e.target.value)}
                size={28}
              />
              {addCardResults.length > 0 && (
                <ul
                  style={{
                    position: 'absolute',
                    top: '100%',
                    left: 0,
                    background: '#1a181e',
                    border: '1px solid #666',
                    listStyle: 'none',
                    margin: 0,
                    padding: 0,
                    zIndex: 20,
                    minWidth: '100%',
                  }}
                >
                  {addCardResults.map((r) => (
                    <li
                      key={r.oracleId}
                      style={{ padding: '4px 8px', cursor: 'pointer' }}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        void handlePickCardToAdd(r);
                      }}
                    >
                      {r.name}
                    </li>
                  ))}
                </ul>
              )}
            </span>
          ) : (
            <>
              <b>{selectedAddCard.name}</b>{' '}
              <button
                type="button"
                className="lnk"
                onClick={() => {
                  setSelectedAddCard(null);
                  setAddPrintings([]);
                  setAddPrintingId('');
                }}
              >
                Change card
              </button>
              <label>
                Printing{' '}
                <select
                  value={addPrintingId}
                  disabled={addPrintings.length === 0}
                  onChange={(e) => {
                    setAddPrintingId(e.target.value);
                    const pr = addPrintings.find((p) => p.printingId === e.target.value);
                    if (pr && !pr.finishes.includes(addFinish)) {
                      const fallback = pr.finishes[0] as 'nonfoil' | 'foil' | 'etched' | undefined;
                      setAddFinish(fallback ?? 'nonfoil');
                    }
                  }}
                  aria-label="Printing to add"
                >
                  {addPrintings.length === 0 ? (
                    <option value="">Loading printings…</option>
                  ) : (
                    addPrintings.map((p) => (
                      <option key={p.printingId} value={p.printingId}>
                        {p.set.name} ({p.set.code}) #{p.collectorNumber}
                      </option>
                    ))
                  )}
                </select>
              </label>
              <label>
                Finish{' '}
                <select
                  value={addFinish}
                  onChange={(e) => {
                    setAddFinish(e.target.value as 'nonfoil' | 'foil' | 'etched');
                  }}
                  aria-label="Finish to add"
                >
                  <option value="nonfoil">Nonfoil</option>
                  <option value="foil">Foil</option>
                  <option value="etched">Etched</option>
                </select>
              </label>
              <label>
                Condition{' '}
                <select
                  value={addCondition}
                  onChange={(e) => {
                    setAddCondition(e.target.value as 'NM' | 'LP' | 'MP' | 'HP' | 'DMG');
                  }}
                  aria-label="Condition to add"
                >
                  <option value="NM">Near mint</option>
                  <option value="LP">Lightly played</option>
                  <option value="MP">Moderately played</option>
                  <option value="HP">Heavily played</option>
                  <option value="DMG">Damaged</option>
                </select>
              </label>
              <label>
                Qty{' '}
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={addQuantity}
                  onChange={(e) => {
                    setAddQuantity(Math.max(1, Number(e.target.value)));
                  }}
                  style={{ width: 54 }}
                  aria-label="Quantity to add"
                />
              </label>
              <label>
                Location{' '}
                <select
                  value={addLocationId}
                  onChange={(e) => {
                    setAddLocationId(e.target.value);
                  }}
                  aria-label="Location to add"
                >
                  <option value="">Nowhere in particular</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="lnk"
                onClick={() => {
                  setShowAddLocation((prev) => !prev);
                }}
              >
                + New location
              </button>
              {showAddLocation && (
                <span style={{ display: 'inline-flex', gap: 4 }}>
                  <input
                    type="text"
                    size={16}
                    placeholder="New location name"
                    value={newLocationName}
                    onChange={(e) => {
                      setNewLocationName(e.target.value);
                    }}
                  />
                  <button type="button" className="btn" onClick={() => void handleCreateLocation()}>
                    Save
                  </button>
                </span>
              )}
              <button
                type="button"
                className="btn pri"
                disabled={!addPrintingId}
                onClick={() => void handleDoAdd()}
              >
                Add
              </button>
            </>
          )}
          <button
            type="button"
            className="lnk"
            style={{ marginLeft: 8 }}
            onClick={() => {
              setAddingOpen(false);
            }}
          >
            Close
          </button>
          {addError && (
            <span className="bad" style={{ marginLeft: 8 }}>
              {addError}
            </span>
          )}
          {addSuccess && (
            <span className="ok" style={{ marginLeft: 8 }}>
              {addSuccess}
            </span>
          )}
        </div>
      )}

      {/* Filter Chips & Summary */}
      <div className={`fl ${hasActiveFilters ? 'on' : ''}`} id="c-fl">
        {hasActiveFilters && (
          <span className="chips">
            <b>Filtered:</b>{' '}
            {activeFilters.map((f) => (
              <button
                key={f.key}
                type="button"
                className="fchip"
                onClick={f.clear}
                aria-label={`Remove filter: ${f.label}`}
                title="Remove this filter"
              >
                {f.label} <span aria-hidden="true">✕</span>
              </button>
            ))}
          </span>
        )}

        <span className="sum" id="c-sum" role="status">
          {matched ? (
            hasActiveFilters ? (
              <>
                <b>{matched.cards}</b> card{matched.cards === 1 ? '' : 's'} ·{' '}
                <b>{matched.copies}</b> cop{matched.copies === 1 ? 'y' : 'ies'} matching your search
                {matched.ownedInAll !== matched.copies && (
                  <>
                    {' '}
                    · <b>{matched.ownedInAll}</b> copies of these cards owned in all
                  </>
                )}
              </>
            ) : isCollectionEmpty ? (
              ''
            ) : (
              'All cards · select a card to see its printings and where they are'
            )
          ) : (
            ''
          )}
        </span>

        {hasActiveFilters && (
          <button type="button" className="btn" onClick={clearFilters}>
            Show whole collection
          </button>
        )}
      </div>

      {/* Undo Lot Removal Banner */}
      {undoRemovedLot && (
        <div
          className="note"
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            margin: '8px 0',
          }}
        >
          <span>
            Removed <b>{undoRemovedLot.cardName}</b> from your collection.
          </span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void handleUndoRemoveLot();
            }}
          >
            Undo
          </button>
        </div>
      )}

      {/* Error Note */}
      {error && (
        <div className="note e" role="alert">
          <b>Could not load collection:</b> {error}
        </div>
      )}

      {/* Loading state */}
      {loading && !data && (
        <div className="load" role="status">
          <span className="spin" aria-hidden="true" /> Updating collection…
        </div>
      )}

      {/* Empty States */}
      {!loading && isCollectionEmpty && (
        <div className="empty">
          <b>Your collection is empty.</b> Start by importing an export file from another collection
          tool, or add cards one at a time.{' '}
          <span className="acts">
            <a className="btn pri" href="#/import">
              Import a file
            </a>{' '}
            <button
              type="button"
              className="btn"
              onClick={() => {
                setAddingOpen(true);
                searchInputRef.current?.focus();
              }}
            >
              Add cards
            </button>
          </span>
        </div>
      )}

      {!loading && !isCollectionEmpty && noMatches && (
        <div className="empty">
          <b>No cards match these filters.</b> Nothing was removed; the filters hide every card.{' '}
          <span className="acts">
            <button type="button" className="btn" onClick={clearFilters}>
              Show whole collection
            </button>
          </span>
        </div>
      )}

      {/* Data Table */}
      {!loading && data && !noMatches && (
        <div id="c-body">
          {group === 'card' ? (
            <table className="t">
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="num"
                    aria-sort={
                      sort === 'quantity' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleSort('quantity');
                      }}
                    >
                      Qty{sort === 'quantity' ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                  <th
                    scope="col"
                    aria-sort={
                      sort === 'name' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleSort('name');
                      }}
                    >
                      Card{sort === 'name' ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                  <th scope="col" className="hm">
                    Cost
                  </th>
                  <th
                    scope="col"
                    className="hm"
                    aria-sort={
                      sort === 'type' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleSort('type');
                      }}
                    >
                      Type{sort === 'type' ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                  <th scope="col" className="hm">
                    Printings
                  </th>
                  <th scope="col" className="hm">
                    Location
                  </th>
                  <th
                    scope="col"
                    className="num"
                    aria-sort={
                      sort === 'value' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleSort('value');
                      }}
                    >
                      Value{sort === 'value' ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.cards.map((card) => {
                  const isOpen = !!openCards[card.oracleId];
                  const hasPartial = card.quantity !== card.ownedTotal;
                  const setsOwned = [
                    ...new Set(
                      card.lots.map(
                        (l) =>
                          l.printing.set.code +
                          (l.finish !== 'nonfoil' ? ` ${FINISH_LABELS[l.finish] ?? l.finish}` : ''),
                      ),
                    ),
                  ];
                  const locsOwned = [
                    ...new Set(card.lots.map((l) => l.location?.name ?? 'Nowhere in particular')),
                  ];

                  return (
                    <React.Fragment key={card.oracleId}>
                      <tr className={isOpen ? 'open' : ''}>
                        <td className="num">
                          <b>{card.quantity}</b>
                          {hasPartial && <span className="mut"> of {card.ownedTotal}</span>}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="cn"
                            aria-expanded={isOpen}
                            onClick={() => {
                              toggleCardOpen(card.oracleId);
                            }}
                          >
                            <span>
                              <span className="car" aria-hidden="true">
                                {isOpen ? '▾' : '▸'}
                              </span>
                              <span className="cnn">{card.name}</span>
                            </span>
                            <span className="sm">
                              {setsOwned.join(' · ')} — {locsOwned.join(', ')}
                            </span>
                          </button>
                        </td>
                        <td className="hm nw">
                          {card.manaCost && (
                            <span>
                              {card.manaCost
                                .replace(/[{}]/g, ' ')
                                .trim()
                                .split(/\s+/)
                                .map((sym, idx) => (
                                  <span key={idx} className={`ms ${sym}`}>
                                    {sym}
                                  </span>
                                ))}
                            </span>
                          )}
                        </td>
                        <td className="hm mut">{card.typeLine}</td>
                        <td className="hm">
                          {card.lots.length > 1 ? (
                            <>
                              <b>{setsOwned.length}</b>{' '}
                              <span className="mut">{setsOwned.join(' · ')}</span>
                            </>
                          ) : (
                            <span className="mut">
                              {card.lots[0]?.printing.set.code} #
                              {card.lots[0]?.printing.collectorNumber}
                            </span>
                          )}
                        </td>
                        <td className="hm mut">{locsOwned.join(', ')}</td>
                        <td className="num">{formatCurrency(card.value)}</td>
                      </tr>

                      {/* Expanded Lots */}
                      {isOpen &&
                        card.lots.map((lot) => {
                          const printingDesc = `${lot.printing.set.name} (${lot.printing.set.code}) #${lot.printing.collectorNumber}`;
                          const what = `${card.name}, ${printingDesc}`;
                          const finishText = FINISH_LABELS[lot.finish] ?? lot.finish;
                          const condText = CONDITION_LABELS[lot.condition] ?? lot.condition;

                          return (
                            <tr key={lot.id} className="lot">
                              <td className="num">
                                {confirmDeleteLotId === lot.id ? (
                                  <span
                                    style={{
                                      display: 'inline-flex',
                                      gap: 4,
                                      alignItems: 'center',
                                    }}
                                  >
                                    <button
                                      type="button"
                                      className="btn dng"
                                      onClick={() => {
                                        void handleExecuteDelete(lot);
                                      }}
                                      aria-label={`Confirm removing ${what}`}
                                    >
                                      Remove
                                    </button>
                                    <button
                                      type="button"
                                      className="btn"
                                      onClick={() => {
                                        setConfirmDeleteLotId(null);
                                      }}
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <span className="st">
                                    <button
                                      type="button"
                                      aria-label={`Remove one copy: ${what}`}
                                      title={
                                        lot.quantity === 1
                                          ? 'Remove from collection'
                                          : 'Remove one copy'
                                      }
                                      onClick={() => {
                                        handleLotQuantityDelta(lot, -1);
                                      }}
                                    >
                                      −
                                    </button>
                                    <b>{lot.quantity}</b>
                                    <button
                                      type="button"
                                      aria-label={`Add one copy: ${what}`}
                                      title="Add one copy"
                                      onClick={() => {
                                        handleLotQuantityDelta(lot, 1);
                                      }}
                                    >
                                      +
                                    </button>
                                  </span>
                                )}
                              </td>
                              <td>
                                {confirmDeleteLotId === lot.id && (
                                  <div className="bad" style={{ marginBottom: 4 }}>
                                    Remove {card.name} from your collection?
                                  </div>
                                )}
                                <span>{printingDesc}</span>
                                {lot.importedQuantity !== null &&
                                  lot.importedQuantity !== lot.quantity && (
                                    <span className="mut">
                                      {' '}
                                      · import #{lot.lastImport?.number} added{' '}
                                      {lot.importedQuantity} of these {lot.quantity}
                                    </span>
                                  )}
                                <div className="sm">
                                  {lot.finish !== 'nonfoil' ? `${finishText} · ` : ''}
                                  {condText} · {lot.language.toUpperCase()}
                                  <br />
                                  <select
                                    className="flat"
                                    value={lot.location?.id ?? ''}
                                    onChange={(e) =>
                                      void handleLotLocationChange(lot, e.target.value)
                                    }
                                    aria-label={`Location of these copies: ${what}`}
                                  >
                                    <option value="">Nowhere in particular</option>
                                    {locations.map((loc) => (
                                      <option key={loc.id} value={loc.id}>
                                        {loc.name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </td>
                              <td className="hm">{finishText}</td>
                              <td className="hm">
                                {condText} · {lot.language.toUpperCase()}
                              </td>
                              <td className="hm num">{formatCurrency(lot.unitPrice)} each</td>
                              <td className="hm">
                                <select
                                  className="flat"
                                  value={lot.location?.id ?? ''}
                                  onChange={(e) =>
                                    void handleLotLocationChange(lot, e.target.value)
                                  }
                                  aria-label={`Location of these copies: ${what}`}
                                >
                                  <option value="">Nowhere in particular</option>
                                  {locations.map((loc) => (
                                    <option key={loc.id} value={loc.id}>
                                      {loc.name}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td className="num">
                                {formatCurrency(lot.value)}
                                <div className="sm">{formatCurrency(lot.unitPrice)} each</div>
                              </td>
                            </tr>
                          );
                        })}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          ) : (
            /* By printing */
            <table className="t">
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="num"
                    aria-sort={
                      sort === 'quantity' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleSort('quantity');
                      }}
                    >
                      Qty{sort === 'quantity' ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                  <th
                    scope="col"
                    aria-sort={
                      sort === 'name' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleSort('name');
                      }}
                    >
                      Card{sort === 'name' ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                  <th
                    scope="col"
                    aria-sort={
                      sort === 'set' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleSort('set');
                      }}
                    >
                      Printing{sort === 'set' ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                  <th scope="col" className="hm">
                    Finish
                  </th>
                  <th scope="col" className="hm">
                    Condition
                  </th>
                  <th scope="col" className="hm">
                    Language
                  </th>
                  <th
                    scope="col"
                    className="hm"
                    aria-sort={
                      sort === 'location' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleSort('location');
                      }}
                    >
                      Location{sort === 'location' ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                  <th scope="col" className="hm num">
                    Each
                  </th>
                  <th
                    scope="col"
                    className="num"
                    aria-sort={
                      sort === 'value' ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleSort('value');
                      }}
                    >
                      Value{sort === 'value' ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.lots.map((lot) => {
                  const printingDesc = `${lot.printing.set.name} (${lot.printing.set.code}) #${lot.printing.collectorNumber}`;
                  const what = `${lot.printing.name}, ${printingDesc}`;
                  const finishText = FINISH_LABELS[lot.finish] ?? lot.finish;
                  const condText = CONDITION_LABELS[lot.condition] ?? lot.condition;

                  return (
                    <tr key={lot.id}>
                      <td className="num">
                        {confirmDeleteLotId === lot.id ? (
                          <span
                            style={{
                              display: 'inline-flex',
                              gap: 4,
                              alignItems: 'center',
                            }}
                          >
                            <button
                              type="button"
                              className="btn dng"
                              onClick={() => {
                                void handleExecuteDelete(lot);
                              }}
                              aria-label={`Confirm removing ${what}`}
                            >
                              Remove
                            </button>
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                setConfirmDeleteLotId(null);
                              }}
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <span className="st">
                            <button
                              type="button"
                              aria-label={`Remove one copy: ${what}`}
                              title={
                                lot.quantity === 1 ? 'Remove from collection' : 'Remove one copy'
                              }
                              onClick={() => {
                                handleLotQuantityDelta(lot, -1);
                              }}
                            >
                              −
                            </button>
                            <b>{lot.quantity}</b>
                            <button
                              type="button"
                              aria-label={`Add one copy: ${what}`}
                              title="Add one copy"
                              onClick={() => {
                                handleLotQuantityDelta(lot, 1);
                              }}
                            >
                              +
                            </button>
                          </span>
                        )}
                      </td>
                      <td>
                        {confirmDeleteLotId === lot.id && (
                          <div className="bad" style={{ marginBottom: 4 }}>
                            Remove {lot.printing.name} from your collection?
                          </div>
                        )}
                        <span>{lot.printing.name}</span>
                        <div className="sm">
                          {finishText} · {condText} ·{' '}
                          {lot.location?.name ?? 'Nowhere in particular'}
                        </div>
                      </td>
                      <td>
                        {lot.printing.set.name}{' '}
                        <span className="mut">
                          ({lot.printing.set.code}) #{lot.printing.collectorNumber}
                        </span>
                      </td>
                      <td className="hm">{finishText}</td>
                      <td className="hm">{condText}</td>
                      <td className="hm">{lot.language.toUpperCase()}</td>
                      <td className="hm">
                        <select
                          className="flat"
                          value={lot.location?.id ?? ''}
                          onChange={(e) => void handleLotLocationChange(lot, e.target.value)}
                          aria-label={`Location of these copies: ${what}`}
                        >
                          <option value="">Nowhere in particular</option>
                          {locations.map((loc) => (
                            <option key={loc.id} value={loc.id}>
                              {loc.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="hm num">{formatCurrency(lot.unitPrice)}</td>
                      <td className="num">{formatCurrency(lot.value)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {/* Load More Pagination */}
          {data.hasMore && (
            <div style={{ textAlign: 'center', padding: '16px 0' }}>
              <button
                type="button"
                className="btn"
                disabled={loadingMore}
                onClick={() => void fetchCollection(true)}
              >
                {loadingMore ? 'Loading…' : group === 'card' ? 'Load more cards' : 'Load more lots'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
