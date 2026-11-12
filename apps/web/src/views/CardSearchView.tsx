import React, { useEffect, useRef, useState } from 'react';
import { api, type CardDetail, type CardSummary, type Printing } from '../api/client';

export const CardSearchView: React.FC = () => {
  const [query, setQuery] = useState('');
  const [format, setFormat] = useState('');
  const [extras, setExtras] = useState(false);

  const [formats, setFormats] = useState<string[]>([]);
  const [cards, setCards] = useState<CardSummary[]>([]);
  const [loading, setLoading] = useState(false);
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
    setLoading(true);
    setError(null);
    try {
      const res = await api.searchCards({
        q: qVal.trim() || undefined,
        format: fmtVal || undefined,
        extras: extVal,
        include: 'printings',
        limit: 20,
      });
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
      setError(err instanceof Error ? err.message : 'Search failed.');
      setCards([]);
    } finally {
      setLoading(false);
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
    if (expandedOracleId === c.oracleId) {
      setExpandedOracleId(null);
      setExpandedDetail(null);
      return;
    }

    setExpandedOracleId(c.oracleId);
    setDetailLoading(true);
    try {
      const res = await api.getCard(c.oracleId);
      setExpandedDetail(res.card);
      if (res.card.printings && res.card.printings.length > 0) {
        const p0 = res.card.printings[0];
        if (p0) {
          setPreviewPrinting(p0);
          setPreviewCardName(res.card.name);
        }
      }
    } catch {
      setExpandedDetail(null);
    } finally {
      setDetailLoading(false);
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
            : `${cards.length} card${cards.length === 1 ? '' : 's'}${hasMore ? '+' : ''} found`}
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
                {f.charAt(0).toUpperCase() + f.slice(1)}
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
                                              {fmtKey}: {leg}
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
