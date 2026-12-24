# Walk of the demo

Fictitious data and a browser walk for Sellium and Arconte, used while building `feat/sellium-records`. Not part of the product nor of CI.

1. `rm -rf apps/web/.next` and start the demo on its own ports (needs Docker; do not run `npm ci` in this worktree while it is up):

   ```bash
   STORAGE_S3_PATH_STYLE=true VANTIOS_DEMO_STORAGE=1 VANTIOS_DEMO_API_PORT=4148 VANTIOS_DEMO_WEB_PORT=4100 \
     VANTIOS_DEMO_STUB_PORT=4161 bash scripts/dev/vantios-demo.sh > /tmp/apps-audit-demo.log 2>&1
   ```
2. The scripts expect to live in `/tmp/apps-audit`:

   ```bash
   mkdir -p /tmp/apps-audit/live && cp scripts/dev/demo-walk/* /tmp/apps-audit/ && cd /tmp/apps-audit
   grep -o 'vantios_demo_[0-9_]*' /tmp/apps-audit-demo.log | head -1 > db
   python3 seed3.py      # clients, categories, products, orders
   python3 seed_demo.py  # Arconte documents, one per case; run again to restore them
   python3 people.py    # a person who only dispatches and one who only reads, same password
   python3 dups.py       # a twin client; a repeated SKU and a bad e-mail are refused
   node sellium.cjs && node live.cjs   # Sellium and Arconte walks; screenshots in live/
   ```
   `guide.cjs` the steps of the guide given to the user on clean data, `head.cjs` headers, `pictures.cjs` the pictures of a product, `keys.cjs` shortcuts per system and the cancel question, `sort.cjs` order of lists, `rel.cjs` related lists, `mod.cjs` every window of the applications at three sizes (run `python3 custom.py` first: a custom object with its tab).
3. If the worktree is somewhere else, change the path of playwright in `lib.cjs`.

Login: `admin@bravik.example.test` / `E2e-Seed-Pass-1!`, http://bravik.localhost:4100
