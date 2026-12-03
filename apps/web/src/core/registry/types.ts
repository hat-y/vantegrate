import React from 'react';

// Registered page components accept arbitrary props from their registered
// page shape (params, searchParams, runtime context). Callers go through
// `getRegisteredComponent` which casts back to `React.ComponentType<Record<string, unknown>>`.
export type ComponentRegistry = Record<
  string,
  React.ComponentType<Record<string, unknown>>
>;
