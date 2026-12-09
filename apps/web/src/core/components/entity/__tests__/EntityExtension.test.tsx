// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import React from 'react';
import EntityExtension from '../EntityExtension';

describe('EntityExtension', () => {
  afterEach(() => cleanup());

  it('renders nothing for Order in detail context — status path owns lifecycle chrome', () => {
    // The screen-level EntityExtension mounts as a sibling to the form.
    // It must NOT render the line-items editor there — that responsibility
    // belongs to the form-context mount (see next test).
    const { container } = renderWithQuery(
      <EntityExtension objectKey="Order" context="detail" />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders the OrderLineItemsEditor in form context for Order', () => {
    // The EntityForm mounts EntityExtension inside the form (context="form")
    // and supplies the orderLines state. The Order branch must render the
    // editor from `src/custom/components/entity/EntityExtension/`.
    renderWithQuery(
      <EntityExtension
        objectKey="Order"
        context="form"
        orderLines={[{ key: 'k1', productId: '', qty: 1 }]}
        onOrderLinesChange={() => {}}
      />,
    );
    expect(screen.getByTestId('order-line-items-editor')).toBeTruthy();
  });

  it('renders nothing for unknown objectKey at runtime', () => {
    const { container } = renderWithQuery(
      <EntityExtension objectKey={'Invoice' as 'Order'} />,
    );
    expect(container.firstChild).toBeNull();
  });
});
