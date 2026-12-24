'use server';

import { backServerFetch } from '@/core/lib/backServerFetch';
import { rethrowNavigation } from '@/core/components/entity/actionErrors';
import type { CustomerTwinDto, CustomerTwinsDto } from '@vantegrate/api-types';

export type CustomerTwinsResult = { kind: 'ok'; items: CustomerTwinDto[] } | { kind: 'error' };

/** The other customers with this one's e-mail, phone or identification. */
export async function customerTwinsAction(recordId: string): Promise<CustomerTwinsResult> {
  try {
    const found = await backServerFetch<CustomerTwinsDto>(
      `/sellium/customers/${encodeURIComponent(recordId)}/twins`,
    );
    return { kind: 'ok', items: found.items };
  } catch (err) {
    rethrowNavigation(err);
    return { kind: 'error' };
  }
}
