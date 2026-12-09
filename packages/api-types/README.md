# @vantegrate/api-types

`src/index.ts` is **generated** by [typeshare](https://github.com/1Password/typeshare) from the
`#[typeshare]` types in `backend/crates/vantegrate-core-types`. Never edit it by hand and never
hand-write DTOs in the frontend (AGENTS.md rule 3).

Regenerate after changing a core-types struct (typeshare-cli is pinned in `/mise.toml`):

```bash
MISE_AUTO_INSTALL=0 mise install cargo:typeshare-cli   # once
scripts/typeshare/generate.sh            # write src/index.ts
scripts/typeshare/generate.sh --check    # exit 1 on drift (CI runs this)
```

Consumers import types only: `import type { NavigationDto } from '@vantegrate/api-types'`
(`apps/web` resolves it through a tsconfig/vitest path alias, no pnpm workspace needed).
