/**
 * Credit that any interface showing catalog data has to carry. Returned by the
 * API with the catalog's status so that no screen has to hard-code it.
 *
 * Scryfall's terms: its name must not be used "in a way that implies Scryfall
 * has endorsed you", and card images are shown whole and unaltered, with
 * artist and copyright as printed. The second notice is the wording Wizards
 * of the Coast's Fan Content Policy asks fan projects to display.
 */
export const ATTRIBUTION = {
  source: 'Scryfall',
  sourceUrl: 'https://scryfall.com',
  notice:
    'Card data, prices and images are provided by Scryfall. Arcana is not affiliated with or endorsed by Scryfall. Prices are an estimate and may be a day or more old.',
  fanContentNotice:
    'Arcana is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.',
} as const;
