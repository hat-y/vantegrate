import { describe, expect, it } from 'vitest';
import { SETUP_REGISTRY } from '../registry';
import { sectionLeafItems } from '../types';

describe('Setup registry: Apps y pestañas', () => {
  it('registers the navigation admin item under Administración', () => {
    const section = SETUP_REGISTRY.find((s) => s.ID === 'administracion');
    const item = section && sectionLeafItems(section).find((i) => i.ID === 'navegacion');
    expect(item?.LABEL).toBe('Apps y pestañas');
    expect(item?.BADGE).toBeUndefined();
  });
});
