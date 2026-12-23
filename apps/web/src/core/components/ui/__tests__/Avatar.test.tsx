// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Avatar, initialsOf, photoSrc } from '../Avatar';

afterEach(cleanup);

const URL1 = '/api/v1/users/u1/photo?v=abc';
const box = () => screen.getByTestId('a');

describe('initialsOf', () => {
  it.each([
    ['Marcela Ibáñez', undefined, 'MI'],
    ['  ana   maría  gómez ', undefined, 'AM'],
    ['Tomás', undefined, 'T'],
    ['  ', 'lucia@bravik.example', 'L'],
    ['', undefined, '?'],
  ])('%j -> %s', (name, email, out) => {
    expect(initialsOf(name, email)).toBe(out);
  });
});

describe('photoSrc', () => {
  it('serves the photo of the API through the web, never another site', () => {
    expect(photoSrc(URL1)).toBe('/api/users/u1/photo?v=abc');
    expect(photoSrc(undefined)).toBeUndefined();
    expect(photoSrc('/\\otro.example/foto')).toBeUndefined();
    expect(photoSrc('/\t/otro.example/foto')).toBeUndefined();
    expect(photoSrc('https://evil.example/x.png')).toBeUndefined();
    expect(photoSrc('//evil.example/x.png')).toBeUndefined();
  });
});

describe('Avatar', () => {
  it('shows the initials without a photo, decorative by default', () => {
    render(<Avatar data-testid="a" name="Ana Pérez" />);
    expect(box().textContent).toBe('AP');
    expect(box().querySelector('img')).toBeNull();
    expect(box().getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the photo in a box of the same size, and the initials again if it fails', () => {
    render(<Avatar data-testid="a" name="Ana Pérez" photoUrl={URL1} />);
    const sizes = box().className;
    const img = box().querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/api/users/u1/photo?v=abc');
    expect(img.getAttribute('alt')).toBe('');
    fireEvent.error(img);
    expect(box().querySelector('img')).toBeNull();
    expect(box().textContent).toBe('AP');
    expect(box().className).toBe(sizes);
  });

  it('tries again when the photo changes after a failure', () => {
    const view = render(<Avatar data-testid="a" name="Ana" photoUrl={URL1} />);
    fireEvent.error(box().querySelector('img')!);
    view.rerender(<Avatar data-testid="a" name="Ana" photoUrl="/api/v1/users/u1/photo?v=def" />);
    expect(box().querySelector('img')?.getAttribute('src')).toBe('/api/users/u1/photo?v=def');
  });

  it('has a name of its own when it stands alone', () => {
    render(<Avatar name="Ana Pérez" label="Asignada a Ana Pérez" />);
    expect(screen.getByRole('img', { name: 'Asignada a Ana Pérez' }).getAttribute('title')).toBe('Asignada a Ana Pérez');
  });
});
