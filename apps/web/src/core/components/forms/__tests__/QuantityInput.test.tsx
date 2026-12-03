// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { render, screen, fireEvent } from '@testing-library/react';
import { QuantityInput } from '../QuantityInput';

describe('QuantityInput', () => {
  afterEach(() => cleanup());

  it('renders the parent value on mount', () => {
    render(<QuantityInput id="qty" value={3} onCommit={() => {}} />);
    const input = screen.getByTestId('quantity-input-qty') as HTMLInputElement;
    expect(input.value).toBe('3');
  });

  it('lets the user erase the value without snapping back to a sentinel', () => {
    const onCommit = vi.fn();
    render(<QuantityInput id="qty" value={1} onCommit={onCommit} />);
    const input = screen.getByTestId('quantity-input-qty') as HTMLInputElement;

    // User deletes the digit. The local draft should become empty,
    // but the parent should NOT be touched yet.
    fireEvent.change(input, { target: { value: '' } });
    expect(input.value).toBe('');
    expect(onCommit).not.toHaveBeenCalled();

    // On blur, commit empty -> 0 to the parent.
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith(0);
  });

  it('commits the parsed integer on blur', () => {
    const onCommit = vi.fn();
    render(<QuantityInput id="qty" value={1} onCommit={onCommit} />);
    const input = screen.getByTestId('quantity-input-qty') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '7' } });
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith(7);
    expect(input.value).toBe('7');
  });

  it('commits on Enter (preventDefault + commit)', () => {
    const onCommit = vi.fn();
    render(<QuantityInput id="qty" value={1} onCommit={onCommit} />);
    const input = screen.getByTestId('quantity-input-qty') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '4' } });
    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    const preventDefaultSpy = vi.spyOn(enterEvent, 'preventDefault');
    input.dispatchEvent(enterEvent);

    expect(preventDefaultSpy).toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledWith(4);
  });

  it('coerces negatives and NaN to 0 on commit', () => {
    const onCommit = vi.fn();
    const { rerender } = render(<QuantityInput id="qty" value={1} onCommit={onCommit} />);
    const input = screen.getByTestId('quantity-input-qty') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '-5' } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenLastCalledWith(0);

    onCommit.mockClear();
    rerender(<QuantityInput id="qty" value={0} onCommit={onCommit} />);
    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenLastCalledWith(0);
  });

  it('mirrors external value changes when the parent diverges (reset, validation)', () => {
    const onCommit = vi.fn();
    const { rerender } = render(<QuantityInput id="qty" value={3} onCommit={onCommit} />);
    const input = screen.getByTestId('quantity-input-qty') as HTMLInputElement;
    expect(input.value).toBe('3');

    // Parent resets to 0 (e.g. after submit). The input should mirror.
    rerender(<QuantityInput id="qty" value={0} onCommit={onCommit} />);
    expect(input.value).toBe('0');
  });

  it('does not stomp on the user edit when parent re-renders during edit', () => {
    const onCommit = vi.fn();
    const { rerender } = render(<QuantityInput id="qty" value={5} onCommit={onCommit} />);
    const input = screen.getByTestId('quantity-input-qty') as HTMLInputElement;

    // Simulate the real user flow: focus first, then type.
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '7' } });
    // Parent rerenders with the OLD value (e.g. unrelated re-render).
    rerender(<QuantityInput id="qty" value={5} onCommit={onCommit} />);
    // The user's edit (7) is preserved because isEditingRef is true.
    expect(input.value).toBe('7');
  });

  it('respects disabled', () => {
    render(<QuantityInput id="qty" value={3} disabled onCommit={() => {}} />);
    const input = screen.getByTestId('quantity-input-qty') as HTMLInputElement;
    expect(input.disabled).toBe(true);
  });
});
