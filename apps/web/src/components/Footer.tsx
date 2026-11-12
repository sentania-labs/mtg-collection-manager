import React from 'react';
import type { CatalogStatus } from '../api/client';

interface FooterProps {
  catalogStatus?: CatalogStatus | null;
}

export const Footer: React.FC<FooterProps> = ({ catalogStatus }) => {
  return (
    <footer>
      {catalogStatus && (
        <p className="dim">
          Catalog: {catalogStatus.cards.toLocaleString()} Oracle cards,{' '}
          {catalogStatus.printings.toLocaleString()} printings across{' '}
          {catalogStatus.sets.toLocaleString()} sets
          {catalogStatus.dataAsOf
            ? ` (data as of ${new Date(catalogStatus.dataAsOf).toLocaleDateString()})`
            : ''}
          .
        </p>
      )}
      <p>
        Keys: <kbd>/</kbd> search cards, <kbd>Esc</kbd> clear or close dialog.
      </p>
      <p>
        {catalogStatus
          ? catalogStatus.attribution.notice
          : 'Card data, prices and images are provided by Scryfall. Arcana is not affiliated with or endorsed by Scryfall. Prices are an estimate and may be a day or more old.'}
      </p>
      <p>
        {catalogStatus
          ? catalogStatus.attribution.fanContentNotice
          : 'Arcana is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. © Wizards of the Coast LLC.'}
      </p>
    </footer>
  );
};
