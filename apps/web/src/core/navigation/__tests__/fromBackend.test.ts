import { describe, expect, it } from 'vitest';
import type { NavigationDto } from '@vantegrate/api-types';
import { navigationToNavApps, parseNavigationDto } from '@/core/navigation/fromBackend';

const dto: NavigationDto = {
  apps: [
    {
      slug: 'b',
      label: 'B',
      icon: 'chat_bubble',
      sortOrder: 2,
      tabs: [],
    },
    {
      slug: 'a',
      label: 'A',
      sortOrder: 1,
      tabs: [
        {
          slug: 'on',
          label: 'On',
          componentKey: 'OnPage',
          config: {},
          sortOrder: 2,
          defaultOn: true,
        },
        {
          slug: 'clientes',
          label: 'Clientes',
          objectApiName: 'Customer',
          config: {},
          sortOrder: 1,
          defaultOn: false,
        },
      ],
    },
  ],
};

describe('navigationToNavApps', () => {
  it('maps exactly the response, ordered, with defaultOn and object tabs', () => {
    const apps = navigationToNavApps(dto);
    expect(apps.map((a) => a.NAME)).toEqual(['a', 'b']);
    expect(apps[0].ICON).toBeNull();
    expect(apps[1].ICON).toBe('chat_bubble');
    expect(apps[0].tabs.map((t) => [t.SLUG, t.DEFAULT_ON])).toEqual([
      ['clientes', false],
      ['on', true],
    ]);
    expect(apps[0].tabs[0]).toMatchObject({ ID: 'tab-dynamic-Customer', OBJECT_API_NAME: 'Customer' });
    expect(apps[0].tabs[1]).toMatchObject({ ID: 'tab-a-on', COMPONENT_KEY: 'OnPage' });
  });

  it('accepts the wire nulls Rust sends for absent icon/componentKey/objectApiName', () => {
    const wire = JSON.parse(
      '{"apps":[{"slug":"a","label":"A","icon":null,"sortOrder":1,"tabs":[{"slug":"t","label":"T","icon":null,"componentKey":null,"objectApiName":null,"config":{},"sortOrder":1,"defaultOn":true}]}]}',
    );
    const [a] = navigationToNavApps(parseNavigationDto(wire)!);
    expect(a.ICON).toBeNull();
    expect(a.tabs[0]).toMatchObject({ COMPONENT_KEY: '', ID: 'tab-a-t' });
    expect(a.tabs[0].OBJECT_API_NAME).toBeUndefined();
  });

  it('empty response -> empty list', () => {
    expect(navigationToNavApps({ apps: [] })).toEqual([]);
  });
});

describe('parseNavigationDto', () => {
  it('accepts the typeshare shape and rejects anything else', () => {
    expect(parseNavigationDto(dto)).toBe(dto);
    for (const bad of [null, 'x', {}, { apps: 1 }, { apps: [{ slug: 'a' }] }, { apps: [{ slug: 'a', label: 'A', tabs: [1] }] }]) {
      expect(parseNavigationDto(bad)).toBeNull();
    }
  });
});
