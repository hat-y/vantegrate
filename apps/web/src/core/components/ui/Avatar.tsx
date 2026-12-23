'use client';

import React, { useState, useSyncExternalStore } from 'react';

/** The first letters of the first two words of the name; of the email when there is no name. */
export function initialsOf(name: string, email?: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const source = words.length > 0 ? words.slice(0, 2) : [email?.trim() || '?'];
  return source.map((word) => word.charAt(0).toUpperCase()).join('');
}

const API_PHOTO = '/api/v1/users/';
const HERE = 'http://here.invalid';

/**
 * Where the browser gets a `photoUrl` of the API: the route of the web that carries the session.
 * An address of another site is never loaded.
 */
export function photoSrc(photoUrl: string | null | undefined): string | undefined {
  // Resolved the way the browser does: backslashes and tabs can turn a path into another site.
  if (!photoUrl?.startsWith('/') || new URL(photoUrl, HERE).origin !== HERE) return undefined;
  return photoUrl.startsWith(API_PHOTO) ? `/api/users/${photoUrl.slice(API_PHOTO.length)}` : photoUrl;
}

/** Fixed boxes: nothing moves when the photo arrives or fails. */
const SIZES = {
  xs: 'size-6 text-xs',
  sm: 'size-7 text-xs',
  md: 'size-8 text-xs',
  lg: 'size-9 text-sm',
  xl: 'size-16 text-2xl sm:size-20',
} as const;

const never = () => () => undefined;

export interface AvatarProps {
  name: string;
  email?: string;
  photoUrl?: string | null;
  size?: keyof typeof SIZES;
  className?: string;
  /** Only when no name is beside it; without it the avatar is decorative. */
  label?: string;
  'data-testid'?: string;
}

/** A person: their photo, or their initials without one or when it cannot be loaded. */
export function Avatar({ name, email, photoUrl, size = 'md', className = '', label, ...rest }: AvatarProps) {
  const src = photoSrc(photoUrl);
  const [failed, setFailed] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  // Not rendered on the server: an image that failed before the page woke up would stay broken.
  const onClient = useSyncExternalStore(never, () => true, () => false);
  const shown = onClient && src && failed !== src ? src : null;
  return (
    <span
      {...rest}
      {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}
      className={`relative inline-grid shrink-0 place-items-center overflow-hidden rounded-full bg-primary-soft font-semibold text-primary ${SIZES[size]} ${className}`.trim()}
    >
      <span className={shown && loaded === shown ? 'invisible' : undefined}>{initialsOf(name, email)}</span>
      {shown ? (
        // eslint-disable-next-line @next/next/no-img-element -- served by the BFF, already sized
        <img
          src={shown}
          alt=""
          className="absolute inset-0 size-full object-cover"
          onLoad={() => setLoaded(shown)}
          onError={() => setFailed(shown)}
        />
      ) : null}
    </span>
  );
}
