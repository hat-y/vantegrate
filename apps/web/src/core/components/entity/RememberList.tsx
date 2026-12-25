'use client';

import { useEffect } from 'react';
import { rememberList } from './listReturn';

/** Keeps the address of the list on screen. */
export default function RememberList() {
  // No dependencies on purpose: a new page of the same list renders again with another address.
  useEffect(() => rememberList(window.location.pathname, window.location.search));
  return null;
}
