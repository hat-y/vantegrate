// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react';
import React from 'react';
import SearchInput from '../SearchInput';
import CustomSearchInput from '@/core/components/ui/SearchInput';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('SearchInput', () => {
  it('custom SearchInput is the core component', () => {
    expect(CustomSearchInput).toBe(SearchInput);
  });

  it('does not echo the initial value on mount', () => {
    const onDebounced = vi.fn();
    render(<SearchInput value="abc" onChange={() => {}} onDebouncedChange={onDebounced} />);
    act(() => void vi.advanceTimersByTime(1000));
    expect(onDebounced).not.toHaveBeenCalled();
  });

  it('shows what is typed even if the parent ignores onChange, and debounces', () => {
    const onChange = vi.fn();
    const onDebounced = vi.fn();
    render(
      <SearchInput
        value=""
        onChange={onChange}
        onDebouncedChange={onDebounced}
        ariaLabel="Buscar"
        debounceMs={250}
      />,
    );
    const input = screen.getByLabelText('Buscar') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'a' } });
    fireEvent.change(input, { target: { value: 'ab' } });
    expect(input.value).toBe('ab');
    expect(onChange).toHaveBeenLastCalledWith('ab');
    act(() => void vi.advanceTimersByTime(249));
    expect(onDebounced).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onDebounced).toHaveBeenCalledTimes(1);
    expect(onDebounced).toHaveBeenCalledWith('ab');
  });

  it('shows the new controlled value when the parent changes it', () => {
    const { rerender } = render(<SearchInput value="one" onChange={() => {}} ariaLabel="Buscar" />);
    const input = screen.getByLabelText('Buscar') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'typed' } });
    expect(input.value).toBe('typed');
    rerender(<SearchInput value="two" onChange={() => {}} ariaLabel="Buscar" />);
    expect(input.value).toBe('two');
  });

  it('clear fires onChange and onDebouncedChange immediately and cancels the pending timer', () => {
    const onChange = vi.fn();
    const onDebounced = vi.fn();
    render(
      <SearchInput value="" onChange={onChange} onDebouncedChange={onDebounced} ariaLabel="Buscar" />,
    );
    const input = screen.getByLabelText('Buscar') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'xyz' } });
    fireEvent.click(screen.getByLabelText('Limpiar búsqueda'));
    expect(input.value).toBe('');
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(onDebounced).toHaveBeenCalledTimes(1);
    expect(onDebounced).toHaveBeenCalledWith('');
    act(() => void vi.advanceTimersByTime(1000));
    expect(onDebounced).toHaveBeenCalledTimes(1);
  });

  it('does not fire a pending debounce after unmount', () => {
    const onDebounced = vi.fn();
    const { unmount } = render(
      <SearchInput value="" onChange={() => {}} onDebouncedChange={onDebounced} ariaLabel="Buscar" />,
    );
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'q' } });
    unmount();
    act(() => void vi.advanceTimersByTime(1000));
    expect(onDebounced).not.toHaveBeenCalled();
  });
});
