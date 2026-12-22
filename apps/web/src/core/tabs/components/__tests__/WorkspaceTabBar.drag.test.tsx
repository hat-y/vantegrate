// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ children, href, onClick, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    React.createElement(
      'a',
      {
        href,
        onClick: (e: React.MouseEvent<HTMLAnchorElement>) => {
          onClick?.(e);
          e.preventDefault();
        },
        ...props,
      },
      children,
    ),
}));

import { WorkspaceTabBar, type WorkspaceTabItem } from '../WorkspaceTabBar';

function expectOnce(fn: ReturnType<typeof vi.fn>, ...args: unknown[]) {
  expect(fn.mock.calls).toEqual([args]);
}

// Each pill is 140 px wide with a 12 px gap: pill i spans [i*152, i*152+140].
const center = (i: number) => i * 152 + 70;

beforeAll(() => {
  class FakePointerEvent extends MouseEvent {
    pointerType: string;
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? 'mouse';
      this.pointerId = init.pointerId ?? 1;
    }
  }
  vi.stubGlobal('PointerEvent', FakePointerEvent);
  window.PointerEvent = FakePointerEvent as unknown as typeof PointerEvent;
});

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const slot = this.hasAttribute('data-tab-slot') ? this : null;
    const i = slot ? Array.from(slot.parentElement!.querySelectorAll(':scope > [data-tab-slot]')).indexOf(slot) : -1;
    const left = i < 0 ? 0 : i * 152;
    const width = i < 0 ? 2000 : 140;
    return { left, right: left + width, width, top: 0, bottom: 44, height: 44, x: left, y: 0, toJSON: () => ({}) };
  });
});

afterEach(async () => {
  // The click swallowed after a drag is released on the next task.
  await new Promise((r) => setTimeout(r, 0));
  cleanup();
  vi.restoreAllMocks();
});

const make = (n: number, pinned = 0): WorkspaceTabItem[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `t${i}`,
    label: `Tab ${i}`,
    href: `/x/${i}`,
    active: i === 0,
    pinned: i < pinned,
    closeable: i >= pinned,
    openedAt: i + 1,
  }));

function setup(tabs: WorkspaceTabItem[]) {
  const onMove = vi.fn();
  const onActivate = vi.fn();
  const view = render(
    <WorkspaceTabBar tabs={tabs} onMove={onMove} onActivate={onActivate} onClose={() => {}} onPin={() => {}} onUnpin={() => {}} />,
  );
  return { onMove, onActivate, ...view };
}

const tabEl = (i: number) => screen.getByRole('tab', { name: `Tab ${i}` });
const at = (x: number, extra: PointerEventInit = {}) => ({ clientX: x, clientY: 20, button: 0, pointerId: 1, pointerType: 'mouse', ...extra });

function drag(i: number, toX: number, extra: PointerEventInit = {}) {
  const el = tabEl(i);
  fireEvent.pointerDown(el, at(center(i), extra));
  for (let step = 1; step <= 5; step++) {
    fireEvent.pointerMove(window, at(center(i) + ((toX - center(i)) * step) / 5, extra));
  }
  fireEvent.pointerUp(window, at(toX, extra));
  fireEvent.click(el);
}

describe('WorkspaceTabBar pointer drag', () => {
  it.each([
    ['2 tabs, first to second', 2, 0, center(1) + 5, 1],
    ['first to last', 4, 0, center(3) + 5, 3],
    ['last to first', 4, 3, center(0) - 5, 0],
    ['middle one step left', 4, 2, center(1) - 5, 1],
    ['middle one step right', 4, 1, center(2) + 5, 2],
    ['into the gap before the next pill centre', 4, 0, 146, 0],
    ['past the gap, over the second centre', 4, 0, center(1) + 5, 1],
    ['past the end', 3, 0, 1500, 2],
    ['before the start', 3, 2, -400, 0],
    ['9 tabs, first to last', 9, 0, 1900, 8],
  ])('%s', (_name, n, from, toX, to) => {
    const { onMove, onActivate } = setup(make(n));
    drag(from, toX);
    if (to === from) expect(onMove).not.toHaveBeenCalled();
    else expectOnce(onMove, `t${from}`, to);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it('dropping on itself moves nothing and does not activate', () => {
    const { onMove, onActivate } = setup(make(3));
    drag(1, center(1) + 30);
    expect(onMove).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });

  it('a press without movement still activates', () => {
    const { onMove, onActivate } = setup(make(3));
    drag(1, center(1) + 3);
    expectOnce(onActivate, 't1');
    expect(onMove).not.toHaveBeenCalled();
  });

  it('pen drags; touch and secondary button do not', () => {
    const { onMove } = setup(make(3));
    drag(0, center(2) + 5, { pointerType: 'touch' });
    drag(0, center(2) + 5, { button: 2 });
    expect(onMove).not.toHaveBeenCalled();
    drag(0, center(2) + 5, { pointerType: 'pen' });
    expectOnce(onMove, 't0', 2);
  });

  it.each([
    ['normal over pinned stays first of its group', 4, 2, 3, -100, 0],
    ['pinned over normal stays last of its group', 4, 2, 0, 1500, 1],
  ])('%s', (_name, n, pinned, from, toX, to) => {
    const { onMove } = setup(make(n, pinned));
    drag(from, toX);
    expectOnce(onMove, `t${from}`, to);
  });

  it('Escape cancels: nothing moves and the release does not activate', () => {
    const { onMove, onActivate } = setup(make(4));
    fireEvent.pointerDown(tabEl(0), at(center(0)));
    fireEvent.pointerMove(window, at(center(2)));
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerMove(window, at(center(3)));
    fireEvent.pointerUp(window, at(center(3)));
    fireEvent.click(tabEl(0));
    expect(onMove).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
    expect(tabEl(0).closest<HTMLElement>('[data-tab-slot]')!.style.transform).toBe('');
  });

  it('the next click works after a drag', async () => {
    const { onActivate } = setup(make(3));
    drag(0, center(2) + 5);
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.click(tabEl(1));
    expectOnce(onActivate, 't1');
  });

  it('pin and close buttons never start a drag', () => {
    const { onMove } = setup(make(3, 1));
    for (const name of ['Cerrar Tab 1', 'Fijar Tab 1', 'Desfijar Tab 0']) {
      fireEvent.pointerDown(screen.getByRole('button', { name }), at(center(1)));
      fireEvent.pointerMove(window, at(center(2) + 5));
      fireEvent.pointerUp(window, at(center(2) + 5));
    }
    expect(onMove).not.toHaveBeenCalled();
  });

  it('slides the others aside while dragging and clears every style on release', () => {
    setup(make(3));
    const slot = (i: number) => tabEl(i).closest<HTMLElement>('[data-tab-slot]')!;
    fireEvent.pointerDown(tabEl(0), at(center(0)));
    fireEvent.pointerMove(window, at(center(1) + 5));
    expect(slot(0).style.transform).toBe('translateX(157px)');
    expect(slot(0).hasAttribute('data-dragging')).toBe(true);
    expect(slot(1).style.transform).toBe('translateX(-152px)');
    expect(slot(2).style.transform).toBe('');
    fireEvent.pointerUp(window, at(center(1) + 5));
    expect(slot(1).style.transform).toBe('');
  });

  it('does not let the browser drag the link', () => {
    setup(make(2));
    expect(fireEvent.dragStart(tabEl(0))).toBe(false);
  });

  it('announces a keyboard reorder', () => {
    const { onMove } = setup(make(3));
    fireEvent.keyDown(tabEl(0), { key: 'ArrowRight', ctrlKey: true, shiftKey: true });
    expectOnce(onMove, 't0', 1);
    expect(screen.getByRole('status').textContent).toBe('Tab 0, posición 2 de 3');
  });
});
