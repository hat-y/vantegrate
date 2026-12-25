// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// OrderItemCreateButton.test.tsx — unit tests for the "Agregar producto" modal
// in the Pedido → Productos related list (REQ-ORDER-130).
//
// Covers:
//   - stock validation: disables submit when qty > available stock
//   - success toast: fires on successful POST
//   - error toast: fires on failed POST
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import React from 'react';

// Mock next/navigation (useRouter for router.refresh after success).
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

// Mock useToast so we can spy on calls without rendering a real ToastProvider.
const toastSpy = vi.fn();
vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast: toastSpy }),
}));

import OrderItemCreateButton from '../OrderItemCreateButton';
import { withPermissions } from './permissionTestUtils';

const ORDER_ID = 'order-1';
const PRODUCT_A = 'product-a';
const PRODUCT_B = 'product-b';

const lookupOptions = [
  { value: PRODUCT_A, label: 'Taladro A', stock: 5 },
  { value: PRODUCT_B, label: 'Taladro B', stock: 0 },
];

function renderButton() {
  return renderWithQuery(
    withPermissions(
      <OrderItemCreateButton
        orderId={ORDER_ID}
        lookupOptions={lookupOptions}
      />,
      { grants: ['orders:edit'] },
    ),
  );
}

function openModal() {
  fireEvent.click(screen.getByTestId('related-list-create'));
}

function getSubmitButton(): HTMLButtonElement {
  // Use the explicit data-testid so the helper still finds the button
  // even when the label changes between "Agregar" and the disabled-state
  // copy "Cantidad supera el stock disponible".
  return screen.getByTestId(
    'order-item-create-submit',
  ) as HTMLButtonElement;
}

function getQtyInput(): HTMLInputElement {
  return screen.getByTestId(
    'quantity-input-order-item-create-qty',
  ) as HTMLInputElement;
}

/**
 * Pick a product via the LookupField's ModelCombobox:
 *   1. focus the combobox input (opens the dropdown portal)
 *   2. mouseDown the matching option (commits the label → id mapping)
 */
function pickProduct(productId: string, label: string): void {
  const input = screen.getByRole('combobox');
  fireEvent.focus(input);
  const option = screen.getByRole('option', { name: new RegExp(label) });
  fireEvent.mouseDown(option);
}

beforeEach(() => {
  cleanup();
  toastSpy.mockReset();
  vi.restoreAllMocks();
});

describe('OrderItemCreateButton — stock validation', () => {
  it('disables the submit button when qty exceeds the selected product stock', async () => {
    renderButton();
    openModal();

    // Pick PRODUCT_A (stock=5) and set qty to 10 via the QuantityInput's
    // commit path (commit happens on blur).
    pickProduct(PRODUCT_A, 'Taladro A');

    const qtyInput = getQtyInput();
    fireEvent.change(qtyInput, { target: { value: '10' } });
    fireEvent.blur(qtyInput);

    await waitFor(() => {
      expect(getSubmitButton().disabled).toBe(true);
    });
    // Warning block is visible to the user (not just an alert).
    expect(
      screen.getByText(/stock insuficiente/i),
    ).toBeTruthy();
  });

  it('keeps the submit button enabled when qty is within stock', async () => {
    renderButton();
    openModal();

    pickProduct(PRODUCT_A, 'Taladro A');

    // Default qty is 1; stock is 5; no need to change qty.
    await waitFor(() => {
      expect(getSubmitButton().disabled).toBe(false);
    });
    expect(screen.queryByText(/stock insuficiente/i)).toBeNull();
  });

  it('shows a warning when a zero-stock product is selected and disables submit', async () => {
    renderButton();
    openModal();

    pickProduct(PRODUCT_B, 'Taladro B');

    // Default qty=1; product B has stock=0, so the warning should appear.
    await waitFor(() => {
      expect(
        screen.getByText(/stock insuficiente/i),
      ).toBeTruthy();
      expect(getSubmitButton().disabled).toBe(true);
    });
  });

  it('changes the submit button label to "Cantidad supera el stock disponible" when qty exceeds stock', async () => {
    renderButton();
    openModal();

    pickProduct(PRODUCT_A, 'Taladro A');

    const qtyInput = getQtyInput();
    fireEvent.change(qtyInput, { target: { value: '10' } });
    fireEvent.blur(qtyInput);

    await waitFor(() => {
      expect(getSubmitButton().disabled).toBe(true);
    });
    expect(getSubmitButton().textContent).toMatch(
      /cantidad supera el stock/i,
    );
  });

  it('keeps the submit button label as "Agregar" when qty is within stock', async () => {
    renderButton();
    openModal();

    pickProduct(PRODUCT_A, 'Taladro A');

    await waitFor(() => {
      expect(getSubmitButton().disabled).toBe(false);
    });
    expect(getSubmitButton().textContent).toMatch(/agregar/i);
    expect(getSubmitButton().textContent).not.toMatch(
      /cantidad supera el stock/i,
    );
  });

  it('allows submission when qty exactly equals stock (boundary)', async () => {
    // Triangulation: the qty > stock comparison is strict, not >=. Picking
    // a product with stock=5 and entering qty=5 must remain valid.
    renderButton();
    openModal();

    pickProduct(PRODUCT_A, 'Taladro A');

    const qtyInput = getQtyInput();
    fireEvent.change(qtyInput, { target: { value: '5' } });
    fireEvent.blur(qtyInput);

    await waitFor(() => {
      expect(getSubmitButton().disabled).toBe(false);
    });
    expect(getSubmitButton().textContent).toMatch(/agregar/i);
    expect(screen.queryByText(/stock insuficiente/i)).toBeNull();
  });

  it('switches the label back to "Agregar" when the user lowers qty below stock', async () => {
    // Triangulation: the disabled-state label must react to qty changes
    // (not just to product selection).
    renderButton();
    openModal();

    pickProduct(PRODUCT_A, 'Taladro A');

    const qtyInput = getQtyInput();
    // First, exceed the stock.
    fireEvent.change(qtyInput, { target: { value: '10' } });
    fireEvent.blur(qtyInput);
    await waitFor(() => {
      expect(getSubmitButton().disabled).toBe(true);
    });
    expect(getSubmitButton().textContent).toMatch(/cantidad supera el stock/i);

    // Now lower qty to 2 (within stock=5).
    fireEvent.change(qtyInput, { target: { value: '2' } });
    fireEvent.blur(qtyInput);
    await waitFor(() => {
      expect(getSubmitButton().disabled).toBe(false);
    });
    expect(getSubmitButton().textContent).toMatch(/agregar/i);
    expect(screen.queryByText(/stock insuficiente/i)).toBeNull();
  });
});

describe('OrderItemCreateButton — toast notifications', () => {
  it('fires a success toast when the POST resolves with 201', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ id: ORDER_ID }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderButton();
    openModal();

    pickProduct(PRODUCT_A, 'Taladro A');
    fireEvent.click(getSubmitButton());

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Producto agregado',
          type: 'success',
        }),
      );
    });

    vi.unstubAllGlobals();
  });

  it('fires an error toast when the POST resolves with a non-2xx response', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({
        code: 'STOCK_INSUFFICIENT',
        message: 'Stock insuficiente: disponible 0, pedido 5.',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderButton();
    openModal();

    pickProduct(PRODUCT_A, 'Taladro A');
    fireEvent.click(getSubmitButton());

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'No se pudo agregar',
          description: 'No hay stock suficiente para confirmar el pedido.',
          type: 'error',
        }),
      );
    });

    vi.unstubAllGlobals();
  });

  it.each([
    ['the fetch itself rejects', vi.fn().mockRejectedValue(new Error('Network down'))],
    ['the server fails', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })],
  ])('says it is not known whether the line was added when %s', async (_, fetchMock) => {
    vi.stubGlobal('fetch', fetchMock);

    renderButton();
    openModal();

    pickProduct(PRODUCT_A, 'Taladro A');
    fireEvent.click(getSubmitButton());

    await waitFor(() => expect(getSubmitButton().textContent).toBe('Agregar de todos modos'));
    expect(screen.getByRole('alert').textContent).toContain('No se sabe si se agregó');
    expect(toastSpy).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it('does NOT render the inline <p role="alert"> error block in the modal body', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({
        code: 'STOCK_INSUFFICIENT',
        message: 'Stock insuficiente.',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderButton();
    openModal();

    pickProduct(PRODUCT_A, 'Taladro A');
    fireEvent.click(getSubmitButton());

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalled();
    });

    // No <p role="alert"> inside the modal body anymore.
    expect(document.querySelector('p[role="alert"]')).toBeNull();

    vi.unstubAllGlobals();
  });
});

describe('OrderItemCreateButton — Rust action wiring', () => {
  it('POSTs {productId, qty} to /api/orders/:id/actions/add-item', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    renderButton();
    openModal();
    pickProduct(PRODUCT_A, 'Taladro A');
    fireEvent.click(getSubmitButton());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`/api/orders/${ORDER_ID}/actions/add-item`);
    expect(JSON.parse(init.body)).toEqual({ productId: PRODUCT_A, qty: 1 });
    vi.unstubAllGlobals();
  });

  it('renders nothing without orders:edit (create alone is not enough), or without grants', () => {
    const { container, unmount } = renderWithQuery(
      withPermissions(<OrderItemCreateButton orderId={ORDER_ID} lookupOptions={lookupOptions} />, {
        grants: ['orders:read', 'orders:create'],
        canCreate: true,
      }),
    );
    expect(container.querySelector('[data-testid="related-list-create"]')).toBeNull();
    unmount();
    const second = renderWithQuery(
      withPermissions(<OrderItemCreateButton orderId={ORDER_ID} lookupOptions={lookupOptions} />, {
        canCreate: true,
      }),
    );
    expect(second.container.querySelector('[data-testid="related-list-create"]')).toBeNull();
  });
});
