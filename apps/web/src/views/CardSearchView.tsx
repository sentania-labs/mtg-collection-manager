import React, { useEffect, useRef, useState } from 'react';
import { api, type CardDetail, type CardSummary, type Printing } from '../api/client';

const FORMAT_LABELS: Record<string, string> = {
  legacy: 'Legacy',
  modern: 'Modern',
  standard: 'Standard',
  commander: 'Commander',
  vintage: 'Vintage',
  pioneer: 'Pioneer',
  pauper: 'Pauper',
};

const FORMAT_DISPLAY_NAMES: Record<string, string> = {
  competitivebrawl: 'Competitive Brawl',
  paupercommander: 'Pauper Commander',
  predh: 'Pre-DH',
  oldschool: 'Old School',
  standardbrawl: 'Standard Brawl',
  tlr: 'Two-Headed Giant / TLR',
};

const formatOptionLabel = (f: string): string => {
  return FORMAT_DISPLAY_NAMES[f] ?? f.charAt(0).toUpperCase() + f.slice(1);
};

const formatLegality = (leg: string): string => {
  switch (leg) {
    case 'legal':
      return 'Legal';
    case 'not_legal':
      return 'Not legal';
    case 'banned':
      return 'Banned';
    case 'restricted':
      return 'Restricted';
    default:
      return leg.replace(/_/g, ' ');
  }
};

export const CardSearchView: React.FC = () => {
  const [query, setQuery] = useState('');
  const [format, setFormat] = useState('');
  const [extras, setExtras] = useState(false);

  const [formats, setFormats] = useState<string[]>([]);
  const [cards, setCards] = useState<CardSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fuzzy, setFuzzy] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  // Expanded cards and their loaded details
  const [expandedOracleId, setExpandedOracleId] = useState<string | null>(null);
  const [expandedDetail, setExpandedDetail] = useState<CardDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Selected printing for preview
  const [previewPrinting, setPreviewPrinting] = useState<Printing | null>(null);
  const [previewCardName, setPreviewCardName] = useState<string>('');

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchGenRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const loadedParamsRef = useRef({ q: '', format: '', extras: false });
  const expandedOracleIdRef = useRef<string | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);

  // Load available formats
  useEffect(() => {
    api
      .getFormats()
      .then((fmts) => {
        setFormats(fmts);
      })
      .catch(() => {
        setFormats([]);
      });
  }, []);

  // Keyboard shortcut '/' to focus search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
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

  // Perform search
  const doSearch = async (
    qVal: string = query,
    fmtVal: string = format,
    extVal: boolean = extras,
  ) => {
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
    }
    const ac = new AbortController();
    searchAbortRef.current = ac;
    const currentGen = ++searchGenRef.current;

    if (loadMoreAbortRef.current) {
      loadMoreAbortRef.current.abort();
      loadMoreAbortRef.current = null;
    }
    setLoadingMore(false);

    // Reset expansion state for new search
    setExpandedOracleId(null);
    setExpandedDetail(null);
    expandedOracleIdRef.current = null;
    if (detailAbortRef.current) {
      detailAbortRef.current.abort();
      detailAbortRef.current = null;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await api.searchCards(
        {
          q: qVal.trim() || undefined,
          format: fmtVal || undefined,
          extras: extVal,
          include: 'printings',
          limit: 20,
        },
        { signal: ac.signal },
      );
      if (searchGenRef.current !== currentGen) {
        return;
      }
      loadedParamsRef.current = { q: qVal, format: fmtVal, extras: extVal };
      setCards(res.cards);
      setFuzzy(res.fuzzy);
      setHasMore(res.hasMore);

      // Auto-preview first card printing if available
      const first = res.cards[0];
      if (first?.printings && first.printings.length > 0) {
        const p = first.printings[0];
        if (p) {
          setPreviewPrinting(p);
          setPreviewCardName(first.name);
        }
      }
    } catch (err: unknown) {
      if (searchGenRef.current !== currentGen) {
        return;
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(err instanceof Error ? err.message : 'Search failed.');
      setCards([]);
    } finally {
      if (searchGenRef.current === currentGen) {
        setLoading(false);
      }
    }
  };

  // Load more cards for pagination
  const loadMore = async () => {
    if (loading || loadingMore || !hasMore) return;
    setLoadingMore(true);
    setError(null);
    const currentGen = searchGenRef.current;
    const ac = new AbortController();
    loadMoreAbortRef.current = ac;
    const loaded = loadedParamsRef.current;
    try {
      const res = await api.searchCards(
        {
          q: loaded.q.trim() || undefined,
          format: loaded.format || undefined,
          extras: loaded.extras,
          include: 'printings',
          limit: 20,
          offset: cards.length,
        },
        { signal: ac.signal },
      );
      if (searchGenRef.current !== currentGen) {
        return;
      }
      setCards((prev) => [...prev, ...res.cards]);
      setHasMore(res.hasMore);
    } catch (err: unknown) {
      if (searchGenRef.current !== currentGen) {
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to load more cards.');
    } finally {
      if (searchGenRef.current === currentGen) {
        setLoadingMore(false);
      }
    }
  };

  // Initial search and debounced typing
  useEffect(() => {
    const t = setTimeout(() => {
      void doSearch(query, format, extras);
    }, 250);
    return () => {
      clearTimeout(t);
    };
  }, [query, format, extras]);

  // Load details when a card is expanded
  const toggleExpand = async (c: CardSummary) => {
    if (expandedOracleIdRef.current === c.oracleId) {
      expandedOracleIdRef.current = null;
      if (detailAbortRef.current) {
        detailAbortRef.current.abort();
        detailAbortRef.current = null;
      }
      setExpandedOracleId(null);
      setExpandedDetail(null);
      return;
    }

    if (detailAbortRef.current) {
      detailAbortRef.current.abort();
    }
    const ac = new AbortController();
    detailAbortRef.current = ac;

    const targetOracleId = c.oracleId;
    expandedOracleIdRef.current = targetOracleId;
    setExpandedOracleId(targetOracleId);
    setExpandedDetail(null);
    setDetailLoading(true);

    try {
      const res = await api.getCard(targetOracleId, { signal: ac.signal });
      if (expandedOracleIdRef.current !== targetOracleId) {
        return;
      }
      setExpandedDetail(res.card);
      if (res.card.printings && res.card.printings.length > 0) {
        const p0 = res.card.printings[0];
        if (p0) {
          setPreviewPrinting(p0);
          setPreviewCardName(res.card.name);
        }
      }
    } catch (err: unknown) {
      if (expandedOracleIdRef.current !== targetOracleId) {
        return;
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setExpandedDetail(null);
    } finally {
      if (expandedOracleIdRef.current === targetOracleId) {
        setDetailLoading(false);
      }
    }
  };

  // Parse mana symbols into badges
  const renderMana = (manaCost: string | null) => {
    if (!manaCost) return null;
    const symbols = manaCost.match(/\{([^}]+)\}/g);
    if (!symbols) return <span>{manaCost}</span>;

    return (
      <span>
        {symbols.map((sym, i) => {
          const val = sym.slice(1, -1);
          const colorClass = ['W', 'U', 'B', 'R', 'G'].includes(val) ? val : '';
          return (
            <span key={i} className={`ms ${colorClass}`}>
              {val}
            </span>
          );
        })}
      </span>
    );
  };

  return (
    <div className="card-search-view">
      <div className="hd">
        <h1>Card Catalog</h1>
        <span className="meta">
          {loading
            ? 'Searching…'
            : `${cards.length}${hasMore ? '+' : ''} card${cards.length === 1 && !hasMore ? '' : 's'} found`}
        </span>
      </div>

      <div className="tb" role="search">
        <input
          ref={searchInputRef}
          type="search"
          placeholder="Search name, type, text…  ( / )"
          aria-label="Search cards"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
          style={{ width: '280px' }}
        />

        <label>
          Format{' '}
          <select
            value={format}
            onChange={(e) => {
              setFormat(e.target.value);
            }}
            aria-label="Filter by format"
          >
            <option value="">All formats</option>
            {formats.map((f) => (
              <option key={f} value={f}>
                {formatOptionLabel(f)}
              </option>
            ))}
          </select>
        </label>

        <label>
          <input
            type="checkbox"
            checked={extras}
            onChange={(e) => {
              setExtras(e.target.checked);
            }}
          />{' '}
          Extras
        </label>

        {(query || format || extras) && (
          <button
            className="lnk"
            onClick={() => {
              setQuery('');
              setFormat('');
              setExtras(false);
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      {fuzzy && cards.length > 0 && (
        <div className="fl on" style={{ marginBottom: 8 }}>
          <span className="sum">No exact matches for “{query}”. Showing closest results:</span>
        </div>
      )}

      {error && (
        <div className="note e" role="alert" style={{ marginBottom: 12 }}>
          <b>The search did not answer.</b> {error}{' '}
          <button
            className="btn"
            onClick={() => {
              void doSearch();
            }}
          >
            Try again
          </button>
        </div>
      )}

      <div className="search-layout">
        <div className="cards-table-container">
          {loading && cards.length === 0 ? (
            <div className="load" role="status">
              <span className="spin" aria-hidden="true" /> Searching cards…
            </div>
          ) : cards.length === 0 ? (
            <div className="empty">
              <b>No cards match your search.</b> Check the spelling; part of a name is enough.
            </div>
          ) : (
            <table className="t">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col" className="hm">
                    Mana
                  </th>
                  <th scope="col">Type</th>
                  <th scope="col" className="num hm">
                    CMC
                  </th>
                  <th scope="col" className="num">
                    Printings
                  </th>
                  <th scope="col" style={{ width: 44 }}>
                    <span className="sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {cards.map((c) => {
                  const isExpanded = expandedOracleId === c.oracleId;
                  const printings = c.printings ?? [];

                  return (
                    <React.Fragment key={c.oracleId}>
                      <tr
                        className={isExpanded ? 'open' : ''}
                        onMouseEnter={() => {
                          const p = printings[0];
                          if (p) {
                            setPreviewPrinting(p);
                            setPreviewCardName(c.name);
                          }
                        }}
                      >
                        <td>
                          <button
                            type="button"
                            className="cn"
                            onClick={() => {
                              void toggleExpand(c);
                            }}
                            aria-expanded={isExpanded}
                            aria-controls={`detail-${c.oracleId}`}
                          >
                            <span className="cnn">{c.name}</span>
                          </button>
                        </td>
                        <td className="hm">{renderMana(c.manaCost)}</td>
                        <td>{c.typeLine}</td>
                        <td className="num hm">{c.cmc}</td>
                        <td className="num">{c.printingCount}</td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            className="btn"
                            style={{ minWidth: 26, padding: '1px 5px' }}
                            aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${c.name} printings`}
                            onClick={() => {
                              void toggleExpand(c);
                            }}
                          >
                            {isExpanded ? '−' : '+'}
                          </button>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="det-row" id={`detail-${c.oracleId}`}>
                          <td colSpan={6}>
                            {detailLoading ? (
                              <div className="load">
                                <span className="spin" aria-hidden="true" /> Loading card details…
                              </div>
                            ) : (
                              <div className="card-detail">
                                <div className="card-meta">
                                  {expandedDetail?.oracleText && (
                                    <div className="card-oracle">{expandedDetail.oracleText}</div>
                                  )}

                                  {expandedDetail?.legalities && (
                                    <div>
                                      <div
                                        className="dim"
                                        style={{ fontSize: 11, fontWeight: 700 }}
                                      >
                                        Legalities
                                      </div>
                                      <div className="legality-grid">
                                        {[
                                          'legacy',
                                          'modern',
                                          'standard',
                                          'commander',
                                          'vintage',
                                          'pioneer',
                                          'pauper',
                                        ].map((fmtKey) => {
                                          const leg =
                                            expandedDetail.legalities[fmtKey] ?? 'not_legal';
                                          return (
                                            <span
                                              key={fmtKey}
                                              className={`tag ${leg === 'legal' ? 'legal' : leg === 'banned' ? 'banned' : leg === 'restricted' ? 'restricted' : ''}`}
                                            >
                                              {FORMAT_LABELS[fmtKey] ?? fmtKey}:{' '}
                                              {formatLegality(leg)}
                                            </span>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  )}

                                  <div style={{ marginTop: 8 }}>
                                    <div
                                      style={{
                                        fontWeight: 700,
                                        fontSize: 12,
                                        marginBottom: 4,
                                      }}
                                    >
                                      Printings (
                                      {expandedDetail?.printings?.length ?? c.printingCount})
                                    </div>
                                    <table className="t">
                                      <thead>
                                        <tr>
                                          <th scope="col">Set</th>
                                          <th scope="col">#</th>
                                          <th scope="col" className="hm">
                                            Rarity
                                          </th>
                                          <th scope="col">Finishes</th>
                                          <th scope="col" className="num">
                                            Price
                                          </th>
                                          <th scope="col" className="hm">
                                            Released
                                          </th>
                                          <th scope="col">Image</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {(expandedDetail?.printings ?? printings).map((p) => (
                                          <tr
                                            key={p.printingId}
                                            onMouseEnter={() => {
                                              setPreviewPrinting(p);
                                              setPreviewCardName(c.name);
                                            }}
                                          >
                                            <td>
                                              <span style={{ fontWeight: 700 }} title={p.set.name}>
                                                {p.set.code.toUpperCase()}
                                              </span>{' '}
                                              <span className="dim hm">{p.set.name}</span>
                                            </td>
                                            <td>#{p.collectorNumber}</td>
                                            <td
                                              className="hm"
                                              style={{ textTransform: 'capitalize' }}
                                            >
                                              {p.rarity}
                                            </td>
                                            <td>{p.finishes.join(', ')}</td>
                                            <td className="num">
                                              {p.prices.usd
                                                ? `$${p.prices.usd}`
                                                : p.prices.usdFoil
                                                  ? `$${p.prices.usdFoil} (foil)`
                                                  : '—'}
                                            </td>
                                            <td className="hm dim">{p.releasedAt}</td>
                                            <td>
                                              <button
                                                type="button"
                                                className="lnk"
                                                onClick={() => {
                                                  setPreviewPrinting(p);
                                                  setPreviewCardName(c.name);
                                                }}
                                              >
                                                View
                                              </button>
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          )}

          {hasMore && !loading && cards.length > 0 && (
            <div style={{ padding: '12px 0', textAlign: 'center' }}>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  void loadMore();
                }}
                disabled={loadingMore}
              >
                {loadingMore ? 'Loading more cards…' : 'Load more cards'}
              </button>
            </div>
          )}
        </div>

        {/* Desktop Sticky Preview Pane */}
        <aside className="preview-pane" aria-label="Card Image Preview">
          {previewPrinting ? (
            <>
              <img
                src={`/api/v1/catalog/printings/${previewPrinting.printingId}/image?size=normal`}
                alt={`${previewCardName} (${previewPrinting.set.code.toUpperCase()} #${previewPrinting.collectorNumber})`}
                loading="lazy"
                onError={(e) => {
                  (e.currentTarget as HTMLElement).style.display = 'none';
                  const next = (e.currentTarget as HTMLElement).nextElementSibling;
                  if (next) (next as HTMLElement).style.display = 'flex';
                }}
              />
              <div className="pimg" style={{ display: 'none' }}>
                {previewCardName}
                <br />
                Image cached locally
              </div>
              <h2>{previewCardName}</h2>
              <div className="sub">
                {previewPrinting.set.name} ({previewPrinting.set.code.toUpperCase()}) #
                {previewPrinting.collectorNumber}
              </div>
            </>
          ) : (
            <div className="pimg">Point at or select a card to preview its picture.</div>
          )}
        </aside>
      </div>
    </div>
  );
};
