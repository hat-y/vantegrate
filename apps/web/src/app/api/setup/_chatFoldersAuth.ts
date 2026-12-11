/**
 * Auth for chat folder admin BFF routes (S23: admin by permission).
 *
 * Rust gates the folder admin routes behind the `sellium-chat` or `arconte` licence and
 * then `setup:manage`. The Rust JWT carries no role claim, so this is the
 * same fail-closed `/me` gate as the other Setup routes (401 no/rejected
 * session, 503 `/me` unavailable, 403 without `setup:manage`), all before
 * any upstream call. The licence check stays with Rust (its 403 is relayed).
 */

import { authorizeSetupAdmin } from '@/app/api/setup/_shared';

export const requireManageFolders = authorizeSetupAdmin;
