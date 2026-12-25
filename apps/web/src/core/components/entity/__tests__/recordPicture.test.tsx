// @vitest-environment jsdom
// sellium-records S24: a larger icon in the header, and the main picture whole in its place.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import RecordIcon from '../RecordIcon';
import Picture from '@/core/modules/pictures/components/Picture';

afterEach(cleanup);

describe('the header of a record', () => {
  it('draws its icon at 48 px, 40 on the phone', () => {
    render(<RecordIcon name="product" />);
    const classes = screen.getByTestId('record-icon').getAttribute('class')?.split(' ');
    expect(classes).toEqual(expect.arrayContaining(['size-10', 'sm:size-12']));
  });

  it('never crops a picture', () => {
    render(<Picture id="f1" alt="Foto" side={56} className="size-14" />);
    const classes = screen.getByRole('img', { name: 'Foto' }).getAttribute('class')?.split(' ');
    expect(classes).toContain('object-contain');
    expect(classes).not.toContain('object-cover');
  });
});
