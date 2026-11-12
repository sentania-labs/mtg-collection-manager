# Deck fixtures

Deck lists for the deck and revision tests.

| File | What is in it |
|---|---|
| `legacy-deck.txt` | A Legacy deck as a plain list: sixty cards in the main deck, fifteen in the sideboard, under a `Sideboard` heading. Force of Will, Force of Negation, Delver of Secrets, Fire // Ice, Urza's Saga and Null Rod each name a printing; the rest name none |

**This is not a list anyone has played.** The catalog sample
(`../default-cards-sample.jsonl.gz`) holds 27 cards, chosen for the catalog
tests, and a tournament Legacy deck needs cards that are not among them. The
list is built from the sample's cards that are legal in Legacy, four of each,
so that it passes the format's deck rules: every name, set code and collector
number in it is real, and Force of Will is in the sample in all twenty of its
printings, which the tests use for printing choices and printing-only
changes.
