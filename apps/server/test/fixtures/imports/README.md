# Import fixtures

Collection exports for the import tests. **None of these is a file a person
exported from their own collection.** They were written to the formats as
real exports published by the tools' users show them (see ADR 0004), using
the cards in `../default-cards-sample.jsonl.gz`: every name, set, collector
number, rarity and Scryfall id in them is real.

| File | Format | What is in it |
|---|---|---|
| `manabox-collection.csv` | ManaBox CSV, the fullest header seen (20 columns, with binders) | 40 lines over three binders. Force of Will in five printings, one of them Japanese. A line that repeats an earlier one from another binder (the same card in two binders, so two lots). Three lines that cannot be imported: a foil of a card never printed in foil, a card marked as a proxy, and a card the sample catalog does not have |
| `moxfield-collection.csv` | Moxfield collection CSV, every field quoted, CRLF line ends | 15 lines. Moxfield's own words for condition and language. A repeated line, a proxy, and an etched card never printed etched |
| `card-list.txt` | Plain card list, as Moxfield writes it | 14 card lines and a `SIDEBOARD:` heading. Foil and etched marks, tags, a single-slash two-faced name, a line with no printing, a misspelt name, and a line that is not a card line |
