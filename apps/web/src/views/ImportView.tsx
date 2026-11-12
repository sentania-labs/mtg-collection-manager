import React, { useEffect, useRef, useState } from 'react';
import {
  api,
  ApiError,
  type ImportItem,
  type ImportRow,
  type LocationItem,
  type Printing,
} from '../api/client';

const SAMPLE_MANABOX_FILE = `Binder Name,Binder Type,Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Signed,Condition,Language,Proxy,Purchase price currency,Added
Legacy staples,binder,Force of Will,ALL,Alliances,28,normal,uncommon,2,41037,9a879b60-4381-447d-8a5a-8e0b6a1d49ca,67.40,false,false,false,near_mint,en,false,USD,2026-01-04T18:04:11.250Z
Legacy staples,binder,Force of Will,EMA,Eternal Masters,49,normal,mythic,1,41074,ebc01ab4-d89a-4d25-bf54-6aed33772f4b,63.61,false,false,false,good,en,false,USD,2026-01-05T18:04:11.250Z
Legacy staples,binder,Force of Will,2XM,Double Masters,51,foil,mythic,1,41111,dd60b291-0a88-4e8e-bef8-76cdfd6c8183,59.20,false,false,false,near_mint,en,false,USD,2026-01-06T18:04:11.250Z
Legacy staples,binder,Force of Will,DMR,Dominaria Remastered,284,normal,mythic,1,41148,83240eaa-edb4-4bd3-b193-29470cf46828,55.09,false,false,false,light_played,en,false,USD,2026-01-07T18:04:11.250Z
Legacy staples,binder,Force of Negation,MH1,Modern Horizons,52,normal,rare,4,41222,e9be371c-c688-44ad-ab71-bd4c9f242d58,46.34,false,false,false,near_mint,en,false,USD,2026-01-09T18:04:11.250Z
Legacy staples,binder,Force of Vigor,MH1,Modern Horizons,164,foil,rare,2,41296,017c415b-d635-43c6-92b8-8c95d1c4ff8d,6.29,false,false,false,near_mint,en,false,USD,2026-01-11T18:04:11.250Z
Legacy staples,binder,Delver of Secrets // Insectile Aberration,ISD,Innistrad,51,normal,common,4,41370,11bf83bb-c95b-4b4f-9a56-ce7a1816307a,0.28,false,false,false,excellent,en,false,USD,2026-01-13T18:04:11.250Z
Legacy staples,binder,Urza's Saga,MH2,Modern Horizons 2,259,normal,rare,4,41518,c1e0f201-42cb-46a1-901a-65bb4fc18f6c,40.00,false,false,false,near_mint,en,false,USD,2026-01-17T18:04:11.250Z
Legacy staples,binder,Stony Silence,ISD,Innistrad,36,normal,rare,2,41666,f56a5a73-5f10-4f97-989f-7cea0a8d95e3,1.40,false,false,false,near_mint,en,false,USD,2026-01-21T18:04:11.250Z`;

const STATUS_DISPLAY_LABELS: Record<string, string> = {
  new: 'New',
  merge: 'Merge',
  needs_printing: 'Choose printing',
  problem: 'Problem',
  combined: 'Combined',
  unchanged: 'No change',
};

const FINISH_NAMES: Record<string, string> = {
  nonfoil: 'Nonfoil',
  foil: 'Foil',
  etched: 'Etched',
};

const CONDITION_NAMES: Record<string, string> = {
  NM: 'Near mint',
  LP: 'Lightly played',
  MP: 'Moderately played',
  HP: 'Heavily played',
  DMG: 'Damaged',
};

export const ImportView: React.FC = () => {
  // Step: 1 = Paste/upload, 2 = Preview & fix, 3 = Done
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1 Form state
  const [text, setText] = useState('');
  const [format, setFormat] = useState('auto');
  const [filename, setFilename] = useState<string | null>(null);
  const [mode, setMode] = useState<'add' | 'set'>('add');
  const [locationId, setLocationId] = useState<string>('');
  const [locations, setLocations] = useState<LocationItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 2 Preview state
  const [currentImport, setCurrentImport] = useState<ImportItem | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [filter, setFilter] = useState<'all' | 'ready' | 'attention' | 'combined'>('all');
  const [rowPrintings, setRowPrintings] = useState<Record<number, Printing[]>>({});
  const [duplicateWarningDismissed, setDuplicateWarningDismissed] = useState(false);

  // Step 3 Done state
  const [completedImport, setCompletedImport] = useState<ImportItem | null>(null);
  const [skippedRows, setSkippedRows] = useState<ImportRow[]>([]);

  // Earlier imports history
  const [history, setHistory] = useState<ImportItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const firstAttentionRef = useRef<HTMLTableRowElement | null>(null);
  const inFlightPrintingsRef = useRef<Set<number>>(new Set());

  // Load locations and earlier imports
  useEffect(() => {
    api
      .getLocations()
      .then(setLocations)
      .catch(() => {
        setLocations([]);
      });
    loadHistory();
  }, []);

  // Preload printings whenever rows with needs_printing appear
  useEffect(() => {
    if (!currentImport) return;
    for (const r of rows) {
      if (
        r.status === 'needs_printing' &&
        !rowPrintings[r.line] &&
        !inFlightPrintingsRef.current.has(r.line)
      ) {
        inFlightPrintingsRef.current.add(r.line);
        void api
          .getRowPrintings(currentImport.id, r.line)
          .then((prs) => {
            setRowPrintings((prev) => ({ ...prev, [r.line]: prs }));
          })
          .catch(() => {})
          .finally(() => {
            inFlightPrintingsRef.current.delete(r.line);
          });
      }
    }
  }, [currentImport, rows, rowPrintings]);

  const loadHistory = () => {
    setHistoryLoading(true);
    api
      .listImports({ previews: false, limit: 20 })
      .then(setHistory)
      .catch(() => {
        setHistory([]);
      })
      .finally(() => {
        setHistoryLoading(false);
      });
  };

  const loadAllRows = async (id: string): Promise<ImportRow[]> => {
    const all: ImportRow[] = [];
    for (;;) {
      const page = await api.listImportRows(id, { show: 'all', limit: 500, offset: all.length });
      all.push(...page.rows);
      if (!page.hasMore || page.rows.length === 0) return all;
    }
  };

  const refreshPreview = async (id: string) => {
    const [res, allRows] = await Promise.all([api.getImport(id), loadAllRows(id)]);
    setCurrentImport(res.import);
    setRows(allRows);
  };

  // Step 1: File selection
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFilename(file.name);
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result;
      if (typeof content === 'string') {
        setText(content);
      }
    };
    reader.readAsText(file);
  };

  // Step 1: Start Preview
  const handleStartPreview = async () => {
    if (!text.trim()) {
      setError('Please paste a card list or upload a file.');
      return;
    }
    setError(null);
    setBusy(true);

    try {
      const res = await api.previewImport({
        text,
        format: format === 'auto' ? undefined : format,
        filename,
        mode,
        locationId: locationId || null,
      });

      setCurrentImport(res.import);
      setDuplicateWarningDismissed(false);

      // Load preview rows (candidate printings are preloaded by useEffect)
      const allRows = await loadAllRows(res.import.id);
      setRows(allRows);
      setFilter('all');
      setStep(2);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not preview import.');
    } finally {
      setBusy(false);
    }
  };

  // Step 2: Switch mode to 'set' when duplicate warning shown
  const handleSwitchToSetMode = async () => {
    if (!currentImport) return;
    setBusy(true);
    try {
      const res = await api.updateImport(currentImport.id, { mode: 'set' });
      setCurrentImport(res.import);
      setMode('set');
      setRows(await loadAllRows(res.import.id));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not change import mode.');
    } finally {
      setBusy(false);
    }
  };

  // Step 2: Load candidate printings for an attention row
  const handleLoadPrintings = async (line: number) => {
    if (!currentImport || rowPrintings[line] || inFlightPrintingsRef.current.has(line)) return;
    inFlightPrintingsRef.current.add(line);
    try {
      const prs = await api.getRowPrintings(currentImport.id, line);
      setRowPrintings((prev) => ({ ...prev, [line]: prs }));
    } catch {
      // Ignored
    } finally {
      inFlightPrintingsRef.current.delete(line);
    }
  };

  // Step 2: Fix row by selecting printing
  const handlePickPrinting = async (line: number, printingId: string) => {
    if (!currentImport || !printingId) return;
    try {
      const res = await api.fixImportRow(currentImport.id, line, { printingId });
      setCurrentImport(res.import);
      setRows(await loadAllRows(res.import.id));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not assign printing.');
    }
  };

  // Step 2: Fix row by accepting suggestion
  const handleAcceptSuggestion = async (row: ImportRow) => {
    if (!currentImport || !row.suggestion) return;
    const sug = row.suggestion;
    const fixPayload =
      sug.kind === 'card'
        ? { oracleId: sug.oracleId }
        : sug.kind === 'finish'
          ? { finish: sug.finish }
          : sug.kind === 'condition'
            ? { condition: sug.condition }
            : { language: sug.language };

    try {
      const res = await api.fixImportRow(currentImport.id, row.line, fixPayload);
      setCurrentImport(res.import);
      setRows(await loadAllRows(res.import.id));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not apply suggestion.');
    }
  };

  // Step 2: Undo fix on a row
  const handleUndoFix = async (line: number) => {
    if (!currentImport) return;
    try {
      const res = await api.fixImportRow(currentImport.id, line, {
        printingId: null,
        oracleId: null,
        finish: null,
        condition: null,
        language: null,
      });
      setCurrentImport(res.import);
      setRows(await loadAllRows(res.import.id));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not undo fix.');
    }
  };

  // Step 2: Commit import
  const handleCommit = async (confirmDuplicate = false) => {
    if (!currentImport) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.commitImport(currentImport.id, {
        confirmDuplicate: confirmDuplicate || duplicateWarningDismissed,
      });
      setCompletedImport(res.import);
      const skipped = rows.filter((r) => r.status === 'needs_printing' || r.status === 'problem');
      setSkippedRows(skipped);
      setStep(3);
      loadHistory();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'preview_changed') {
        try {
          await refreshPreview(currentImport.id);
        } catch {
          // The message below still tells the user to review the preview again.
        }
      }
      setError(err instanceof Error ? err.message : 'Could not commit import.');
    } finally {
      setBusy(false);
    }
  };

  // Undo import
  const handleUndoImport = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const { import: undone } = await api.undoImport(id);
      loadHistory();
      if (step === 3 && completedImport?.id === id) {
        setCompletedImport((prev) =>
          prev ? { ...prev, status: 'undone', locations: undone.locations } : null,
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not undo import.');
    } finally {
      setBusy(false);
    }
  };

  // Discard preview and back to step 1
  const handleBackToStep1 = async () => {
    inFlightPrintingsRef.current.clear();
    if (currentImport) {
      try {
        await api.discardImport(currentImport.id);
      } catch {
        // Ignored
      }
      setCurrentImport(null);
    }
    setStep(1);
  };

  // Filter rows in step 2
  const filteredRows = rows.filter((r) => {
    if (filter === 'all') return true;
    if (filter === 'ready')
      return (
        (r.status === 'new' || r.status === 'merge' || r.status === 'unchanged') &&
        r.combinedInto === null
      );
    if (filter === 'attention') return r.status === 'needs_printing' || r.status === 'problem';
    return r.combinedInto !== null || r.status === 'combined';
  });

  const summary = currentImport?.summary;
  const needsAttention = summary ? summary.needsPrinting + summary.problem : 0;
  const isDuplicate = !!currentImport?.duplicateOf;

  return (
    <div className="import-view">
      {/* Header */}
      <div className="hd">
        <h1>Import collection</h1>
        <span className="steps">
          <span className={step === 1 ? 'active' : ''}>
            {step === 1 ? <b>1 Paste or upload</b> : '1 Paste or upload'}
          </span>
          {' › '}
          <span className={step === 2 ? 'active' : ''}>
            {step === 2 ? <b>2 Preview and fix</b> : '2 Preview and fix'}
          </span>
          {' › '}
          <span className={step === 3 ? 'active' : ''}>
            {step === 3 ? <b>3 Done</b> : '3 Done'}
          </span>
        </span>
        <span className="r">
          <a href="#/collection">Back to collection</a>
        </span>
      </div>

      {/* Global error note */}
      {error && (
        <div className="note e" role="alert" style={{ margin: '8px 0' }}>
          <b>Error:</b> {error}
        </div>
      )}

      {/* STEP 1: Paste or Upload */}
      {step === 1 && (
        <>
          <div className="tb">
            <label>
              File format{' '}
              <select
                value={format}
                onChange={(e) => {
                  setFormat(e.target.value);
                }}
                aria-label="File format"
              >
                <option value="auto">Detect automatically</option>
                <option value="manabox">ManaBox CSV</option>
                <option value="moxfield">Moxfield CSV</option>
                <option value="text">Plain list (4 Card Name (SET) 123)</option>
              </select>
            </label>

            <label className="btn" style={{ cursor: 'pointer', position: 'relative' }}>
              Choose file
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.txt,text/csv,text/plain"
                onChange={handleFileChange}
                style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }}
              />
            </label>

            <button
              type="button"
              className="btn"
              data-act="im-sample"
              onClick={() => {
                setText(SAMPLE_MANABOX_FILE);
                setFilename('sample-manabox.csv');
                setFormat('manabox');
              }}
            >
              Load sample file (9 lines)
            </button>

            {filename && <span className="mut">{filename}</span>}
          </div>

          <label
            htmlFor="im-text"
            className="mut"
            style={{ display: 'block', margin: '6px 0 2px' }}
          >
            Paste a CSV export or a card list. Nothing changes in your collection until you confirm
            the preview.
          </label>

          <textarea
            id="im-text"
            rows={14}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
            }}
            disabled={busy}
            placeholder={`Name,Set code,Collector number,Foil,Quantity,Condition,Language\nForce of Will,ALL,28,normal,2,near_mint,en\n\nor\n\n4 Brainstorm (MMQ) 61\n2 Force of Will (EMA) 49 *F*`}
          />

          <div className="tb" style={{ paddingTop: 6 }}>
            <span
              role="radiogroup"
              aria-label="If a card is already in your collection"
              className="tb"
              style={{ padding: 0 }}
            >
              <span className="mut">Cards you already own:</span>
              <label>
                <input
                  type="radio"
                  name="im-mode"
                  value="add"
                  checked={mode === 'add'}
                  onChange={() => {
                    setMode('add');
                  }}
                />{' '}
                add the file's quantities
              </label>
              <label>
                <input
                  type="radio"
                  name="im-mode"
                  value="set"
                  checked={mode === 'set'}
                  onChange={() => {
                    setMode('set');
                  }}
                />{' '}
                set quantities to match the file
              </label>
            </span>

            <label>
              Put cards in{' '}
              <select
                value={locationId}
                onChange={(e) => {
                  setLocationId(e.target.value);
                }}
                aria-label="Location for imported cards"
              >
                <option value="">Nowhere in particular</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </label>
            <span className="mut" style={{ fontSize: 12 }}>
              A line whose file names a location (a ManaBox binder) goes there instead.
            </span>

            {!busy && (
              <button
                type="button"
                className="btn pri"
                data-act="im-preview"
                onClick={() => void handleStartPreview()}
              >
                Preview import
              </button>
            )}
          </div>

          {busy && (
            <div className="load" role="status">
              <span className="spin" aria-hidden="true" /> Reading file and preparing preview…
            </div>
          )}

          {/* Earlier Imports History Table */}
          <div style={{ marginTop: 24 }}>
            <h2 style={{ fontSize: 13, borderBottom: '1px solid var(--line)', paddingBottom: 4 }}>
              Earlier imports
            </h2>
            {historyLoading && (
              <div className="load">
                <span className="spin" aria-hidden="true" /> Loading earlier imports…
              </div>
            )}
            {!historyLoading && history.length === 0 && (
              <p className="mut" style={{ margin: '8px 0' }}>
                No earlier imports. Each import you finish is listed here, and the latest one can be
                undone.
              </p>
            )}
            {!historyLoading && history.length > 0 && (
              <table className="t" style={{ marginTop: 8 }}>
                <thead>
                  <tr>
                    <th scope="col">Import</th>
                    <th scope="col">When</th>
                    <th scope="col">File</th>
                    <th scope="col" className="num">
                      Cards
                    </th>
                    <th scope="col">
                      <span className="sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((item, idx) => (
                    <tr key={item.id}>
                      <td>#{item.number ?? item.id.slice(0, 8)}</td>
                      <td>{new Date(item.createdAt).toLocaleDateString()}</td>
                      <td className="mut">{item.filename ?? 'Pasted text'}</td>
                      <td className="num">
                        {item.status === 'undone' ? (
                          <span className="mut">undone</span>
                        ) : (
                          `${item.summary.delta >= 0 ? '+' : ''}${item.summary.delta}`
                        )}
                      </td>
                      <td className="nwd">
                        {item.status !== 'undone' && (
                          <>
                            <a
                              className="lnk"
                              href={`#/collection?import=${item.id}`}
                              aria-label={`View the cards from import #${item.number ?? item.id}`}
                            >
                              View cards
                            </a>
                            {idx === 0 && (
                              <>
                                <span className="hm"> · </span>
                                <button
                                  type="button"
                                  className="lnk"
                                  onClick={() => void handleUndoImport(item.id)}
                                  aria-label={`Undo import #${item.number ?? item.id}`}
                                >
                                  Undo
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {/* STEP 2: Preview and Fix */}
      {step === 2 && currentImport && summary && (
        <>
          {/* Warning on repeat import */}
          {isDuplicate && (
            <div className="note w" role="alert" style={{ margin: '8px 0' }}>
              <div>
                This exact file was already imported as import #{currentImport.duplicateOf?.number}.{' '}
                {mode === 'add'
                  ? 'Adding it again would double those cards.'
                  : 'With “set quantities to match the file” nothing is doubled.'}
              </div>
              {mode === 'add' && (
                <div
                  style={{
                    marginTop: 6,
                    display: 'flex',
                    gap: 12,
                    alignItems: 'center',
                    flexWrap: 'wrap',
                  }}
                >
                  <button
                    type="button"
                    className="lnk"
                    onClick={() => void handleSwitchToSetMode()}
                  >
                    Switch to “set quantities to match the file”
                  </button>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={duplicateWarningDismissed}
                      onChange={(e) => {
                        setDuplicateWarningDismissed(e.target.checked);
                      }}
                    />
                    I understand this file was already imported; add duplicate cards anyway
                  </label>
                </div>
              )}
            </div>
          )}

          {/* Summary status text */}
          <div className="sum" role="status" style={{ margin: '8px 0' }}>
            <b>{summary.lines}</b> lines read ·{' '}
            <span className="ok">
              <b>{summary.new}</b> new
            </span>{' '}
            · <b>{summary.merge}</b> merge with cards you own
            {summary.unchanged > 0 && (
              <>
                {' '}
                · <b>{summary.unchanged}</b> no change
              </>
            )}{' '}
            · <b>{summary.combined}</b> combined ·{' '}
            {needsAttention > 0 ? (
              <span className="warn">
                <b>{needsAttention}</b> need{needsAttention === 1 ? 's' : ''} your attention
              </span>
            ) : (
              <span className="ok">nothing needs attention</span>
            )}{' '}
            · collection {summary.collectionBefore.toLocaleString()} →{' '}
            <b>{summary.collectionAfter.toLocaleString()}</b> cards ({summary.delta >= 0 ? '+' : ''}
            {summary.delta})
          </div>
          {currentImport.locations.toCreate.length > 0 && (
            <div data-testid="im-new-locations" style={{ margin: '4px 0 8px' }}>
              <b>{currentImport.locations.toCreate.length}</b> new location
              {currentImport.locations.toCreate.length === 1 ? '' : 's'} will be created from the
              file: {currentImport.locations.toCreate.join(', ')}
            </div>
          )}

          {/* Filter Chips & Action Controls */}
          <div className="tb">
            <span className="chips" role="group" aria-label="Show lines">
              <button
                type="button"
                className="chip"
                aria-pressed={filter === 'all'}
                onClick={() => {
                  setFilter('all');
                }}
              >
                All {summary.lines}
              </button>
              <button
                type="button"
                className="chip"
                aria-pressed={filter === 'ready'}
                onClick={() => {
                  setFilter('ready');
                }}
              >
                Ready {summary.new + summary.merge + summary.unchanged}
              </button>
              <button
                type="button"
                className="chip"
                aria-pressed={filter === 'attention'}
                onClick={() => {
                  setFilter('attention');
                }}
              >
                Needs attention {needsAttention}
              </button>
              <button
                type="button"
                className="chip"
                aria-pressed={filter === 'combined'}
                onClick={() => {
                  setFilter('combined');
                }}
              >
                Combined {summary.combined}
              </button>
            </span>

            <span className="sp" />

            {!busy && (
              <>
                <button type="button" className="btn" onClick={() => void handleBackToStep1()}>
                  Back
                </button>
                <button
                  type="button"
                  className="btn pri"
                  onClick={() => {
                    const confirmDup = isDuplicate && mode === 'add';
                    if (confirmDup) {
                      setDuplicateWarningDismissed(true);
                    }
                    void handleCommit(confirmDup);
                  }}
                >
                  Import {summary.cardsAdded} cards
                  {needsAttention > 0 ? ` (skip ${needsAttention})` : ''}
                </button>
              </>
            )}
          </div>

          {busy && (
            <div className="load" role="status">
              <span className="spin" aria-hidden="true" /> Importing cards…
            </div>
          )}

          {/* Rows Table */}
          <table className="t imp" style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th scope="col" className="num">
                  Line
                </th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Qty
                </th>
                <th scope="col">Card in file</th>
                <th scope="col">Printing</th>
                <th scope="col" className="hm">
                  Finish
                </th>
                <th scope="col" className="hm">
                  Condition
                </th>
                <th scope="col">Goes to</th>
                <th scope="col">What happens</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="mut">
                    No lines in this group.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const isAttention = row.status === 'needs_printing' || row.status === 'problem';
                  const isFixed = Boolean(
                    row.fix.printingId ||
                    row.fix.oracleId ||
                    row.fix.finish ||
                    row.fix.condition ||
                    row.fix.language,
                  );

                  const printings = rowPrintings[row.line] ?? [];
                  const sugLabel = row.suggestion
                    ? row.suggestion.kind === 'card'
                      ? row.suggestion.name
                      : row.suggestion.kind === 'finish'
                        ? (FINISH_NAMES[row.suggestion.finish] ?? row.suggestion.finish)
                        : row.suggestion.kind === 'condition'
                          ? (CONDITION_NAMES[row.suggestion.condition] ?? row.suggestion.condition)
                          : row.suggestion.language
                    : '';
                  const isCombined = row.combinedInto !== null;

                  return (
                    <tr
                      key={row.line}
                      className={isAttention ? 'att' : ''}
                      ref={
                        isAttention && !firstAttentionRef.current ? firstAttentionRef : undefined
                      }
                    >
                      <td className="num mut">{row.line}</td>
                      <td className={`${isCombined ? 's-dup' : `s-${row.status}`} nw`}>
                        {isCombined
                          ? 'Combined'
                          : (STATUS_DISPLAY_LABELS[row.status] ?? row.status)}
                        {isFixed && !isAttention && (
                          <span className="tag" style={{ marginLeft: 4 }}>
                            fixed
                          </span>
                        )}
                      </td>
                      <td className="num">{row.file.quantity}</td>
                      <td>
                        {row.file.name}
                        {row.card && row.card.name !== row.file.name && (
                          <span className="mut"> → {row.card.name}</span>
                        )}
                        <div className="sm">
                          line {row.line}
                          {row.finish ? ` · ${FINISH_NAMES[row.finish] ?? row.finish}` : ''}
                          {row.condition
                            ? ` · ${CONDITION_NAMES[row.condition] ?? row.condition}`
                            : ''}
                        </div>
                      </td>
                      <td>
                        {row.status === 'needs_printing' ? (
                          <select
                            onFocus={() => void handleLoadPrintings(row.line)}
                            onChange={(e) => void handlePickPrinting(row.line, e.target.value)}
                            value={row.printing?.printingId ?? ''}
                            aria-label={`Choose printing for line ${row.line}, ${row.file.name}`}
                          >
                            <option value="">Choose printing…</option>
                            {printings.map((p) => (
                              <option key={p.printingId} value={p.printingId}>
                                {p.set.name} ({p.set.code}) #{p.collectorNumber}
                              </option>
                            ))}
                          </select>
                        ) : row.printing ? (
                          <span>
                            {row.printing.set.name}{' '}
                            <span className="mut">
                              ({row.printing.set.code}) #{row.printing.collectorNumber}
                            </span>
                          </span>
                        ) : (
                          <span className="mut">
                            {row.file.set} #{row.file.collectorNumber}
                          </span>
                        )}
                      </td>
                      <td className="hm">
                        {row.finish ? (FINISH_NAMES[row.finish] ?? row.finish) : row.file.finish}
                      </td>
                      <td className="hm">
                        {row.condition
                          ? (CONDITION_NAMES[row.condition] ?? row.condition)
                          : row.file.condition}
                      </td>
                      <td className="nw" data-testid="im-goes-to">
                        {row.destination === null ? (
                          <span className="mut">—</span>
                        ) : row.destination.name === null ? (
                          <span className="mut">Nowhere in particular</span>
                        ) : (
                          <>
                            {row.destination.name}
                            {row.destination.willCreate && (
                              <span className="tag" style={{ marginLeft: 4 }}>
                                new location
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td>
                        {isCombined ? (
                          <span className="mut">Counted on line {row.combinedInto}</span>
                        ) : (
                          <>
                            {row.status === 'needs_printing' && (
                              <span className="warn">
                                {row.message ?? 'Card has multiple printings.'} Choose a printing,
                                or this line is skipped.
                              </span>
                            )}
                            {row.status === 'problem' && (
                              <div>
                                <span className="bad">
                                  {row.message ?? 'Cannot import card.'}{' '}
                                  {row.suggestion
                                    ? 'This line is skipped unless you choose:'
                                    : 'This line is skipped.'}
                                </span>
                                {row.suggestion && (
                                  <div style={{ marginTop: 4 }}>
                                    <button
                                      type="button"
                                      className="btn"
                                      onClick={() => void handleAcceptSuggestion(row)}
                                    >
                                      Use {sugLabel}
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                            {row.status === 'new' && (
                              <span className="ok">
                                Adds {row.effectiveQuantity ?? row.quantity ?? 1} new copy
                              </span>
                            )}
                            {row.status === 'merge' && (
                              <span>
                                Merges with owned cards ({row.delta >= 0 ? '+' : ''}
                                {row.delta})
                              </span>
                            )}
                            {row.status === 'unchanged' && (
                              <span className="mut">Already owned in this quantity</span>
                            )}
                            {row.status === 'combined' && (
                              <span className="mut">Counted on line {row.combinedInto}</span>
                            )}
                          </>
                        )}
                        {isFixed && (
                          <button
                            type="button"
                            className="lnk"
                            style={{ marginLeft: 6 }}
                            onClick={() => void handleUndoFix(row.line)}
                          >
                            Undo fix
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>

          {!busy && (
            <div className="tb" style={{ margin: '12px 0 20px' }}>
              <span className="sp" />
              <button type="button" className="btn" onClick={() => void handleBackToStep1()}>
                Back
              </button>
              <button
                type="button"
                className="btn pri"
                onClick={() => {
                  const confirmDup = isDuplicate && mode === 'add';
                  if (confirmDup) {
                    setDuplicateWarningDismissed(true);
                  }
                  void handleCommit(confirmDup);
                }}
              >
                Import {summary.cardsAdded} cards
                {needsAttention > 0 ? ` (skip ${needsAttention})` : ''}
              </button>
            </div>
          )}
        </>
      )}

      {/* STEP 3: Done */}
      {step === 3 && completedImport && (
        <>
          <div className="note" role="status" style={{ margin: '8px 0' }}>
            {completedImport.status === 'undone' ? (
              <>
                <b>Import #{completedImport.number ?? completedImport.id.slice(0, 8)} undone.</b>{' '}
                The {completedImport.summary.cardsAdded} cards added by this import have been
                removed. Your collection is back to{' '}
                {completedImport.summary.collectionBefore.toLocaleString()} cards.
                {completedImport.locations.removed.length > 0 && (
                  <>
                    {' '}
                    Locations removed with it, as nothing was left in them:{' '}
                    {completedImport.locations.removed.join(', ')}.
                  </>
                )}
              </>
            ) : (
              <>
                <b>Import #{completedImport.number ?? completedImport.id.slice(0, 8)} finished.</b>{' '}
                {completedImport.summary.cardsAdded >= 0
                  ? `${completedImport.summary.cardsAdded} cards added`
                  : `${-completedImport.summary.cardsAdded} cards removed`}{' '}
                across {completedImport.summary.printings ?? 0} printings,{' '}
                {skippedRows.length > 0
                  ? `${skippedRows.length} lines skipped`
                  : 'no lines skipped'}
                . Your collection is now {completedImport.summary.collectionAfter.toLocaleString()}{' '}
                cards.
                {completedImport.locations.created.length > 0 && (
                  <>
                    {' '}
                    Locations created from the file:{' '}
                    {completedImport.locations.created.map((l) => l.name).join(', ')}.
                  </>
                )}
              </>
            )}
          </div>

          <div className="tb" style={{ margin: '12px 0' }}>
            {completedImport.status === 'undone' ? (
              <a className="btn pri" href="#/collection">
                View collection
              </a>
            ) : (
              <>
                <a className="btn pri" href={`#/collection?import=${completedImport.id}`}>
                  View imported cards
                </a>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleUndoImport(completedImport.id)}
                >
                  Undo this import
                </button>
              </>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => {
                setStep(1);
                setText('');
                setFilename(null);
                setCurrentImport(null);
                setCompletedImport(null);
                setSkippedRows([]);
              }}
            >
              Import another file
            </button>
          </div>

          {/* Skipped lines table if any */}
          {skippedRows.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <h2 style={{ fontSize: 13, borderBottom: '1px solid var(--line)', paddingBottom: 4 }}>
                Skipped lines
              </h2>
              <table className="t" style={{ marginTop: 6 }}>
                <thead>
                  <tr>
                    <th scope="col" className="num">
                      Line
                    </th>
                    <th scope="col">Card in file</th>
                    <th scope="col">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {skippedRows.map((r) => (
                    <tr key={r.line}>
                      <td className="num mut">{r.line}</td>
                      <td>{r.file.name}</td>
                      <td className="mut">{r.message ?? 'Skipped'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* History */}
          <div style={{ marginTop: 24 }}>
            <h2 style={{ fontSize: 13, borderBottom: '1px solid var(--line)', paddingBottom: 4 }}>
              Earlier imports
            </h2>
            <table className="t" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th scope="col">Import</th>
                  <th scope="col">When</th>
                  <th scope="col">File</th>
                  <th scope="col" className="num">
                    Cards
                  </th>
                  <th scope="col">
                    <span className="sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {history.map((item, idx) => (
                  <tr key={item.id}>
                    <td>#{item.number ?? item.id.slice(0, 8)}</td>
                    <td>{new Date(item.createdAt).toLocaleDateString()}</td>
                    <td className="mut">{item.filename ?? 'Pasted text'}</td>
                    <td className="num">
                      {item.status === 'undone' ? (
                        <span className="mut">undone</span>
                      ) : (
                        `${item.summary.delta >= 0 ? '+' : ''}${item.summary.delta}`
                      )}
                    </td>
                    <td className="nwd">
                      {item.status !== 'undone' && (
                        <>
                          <a
                            className="lnk"
                            href={`#/collection?import=${item.id}`}
                            aria-label={`View the cards from import #${item.number ?? item.id}`}
                          >
                            View cards
                          </a>
                          {idx === 0 && (
                            <>
                              <span className="hm"> · </span>
                              <button
                                type="button"
                                className="lnk"
                                onClick={() => void handleUndoImport(item.id)}
                                aria-label={`Undo import #${item.number ?? item.id}`}
                              >
                                Undo
                              </button>
                            </>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
