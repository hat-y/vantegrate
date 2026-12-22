# Safe error messages

Every failed action says what happened in plain Spanish and never shows anything internal. First of three PRs from the Sellium/Arconte audit (errors, then phone and visuals, then technical wording).
Branch `fix/safe-error-messages`. No migrations, no grant changes, no change to status codes or `code` values.

## Specs
- S1: "fijate si los errores de cada accion esta bien agarrado para no exponer absolutamente nada". No screen or BFF response shows a problem JSON, `backend returned N`, `HTTP N`, a code, a trace id, a host or port, a provider name, an internal field name or a stack.
- S2: One translator. `core/lib/errors/` owns status + code + detail -> Spanish copy; the seven local helpers use it. Useful Spanish details written for people (e.g. «El contacto está bloqueado.») keep showing; English or technical details are replaced by the copy of the code, or by the caller's fallback.
- S3: `backServerFetch` throws a typed error (status, code, problem body for decoders) whose `message` is already safe. Nobody parses `backend returned N: …` any more. The technical cause goes to the server log only.
- S4: A server or network failure never says «No tenés permisos». Only 403 does.
- S5: A failed load never looks like an empty list or a zero counter: chat console, Mesa de entrada and the assistant page show the failure and «Reintentar».
- S6: Own Spanish screens, with voseo, for a crash of any page (including the root layout and login) and for a page that does not exist. Never Next's English screens.
- S7: Backend answers do not name providers or serializers («n8n returned HTTP 500», «record serialization failed: …», «internal error»): Spanish detail, same status and code, cause logged.
- S8: A guard test fails when a component renders a raw `error.message` or a BFF route returns `err.message`.
- S9: Uploads, exports and closing a conversation answer a failure with a visible Spanish message and leave the action available again.
- S10: Existing behaviour stays: 401 refresh, 412 view conflicts, 409 view limit, field level validation, permission gates.

## Tasks
- [x] T1 (S1, S2, S3, S10) Translator, typed `BackendError`, BFF sanitising, decoders — worker A
- [x] T2 (S1, S2, S4, S8, S9) Every consumer on the translator; guard test — after T1
- [x] T3 (S5, S6) Error and not-found screens; failed load is not an empty list — after T1
- [x] T4 (S7) Backend error details — worker B
- [x] T5 (S1, S4, S5, S6, S9) Live check breaking the demo at 390 and 1280 px; check.sh; contracts — inline

## Log
- L1 (user, verbatim): "Ahora podes ver las aplicaciones tipo Sellium y Arconte y ver sus coherencias visuales asi como hicimos aca? Acordate siempre tambien mobile y laptop. Por cierto tanto en setup como en estas aplicaciones quiero que no haya texto explicitos o sea tecnicos. En ningun lado, y ya que estamos auditando tambien fijate si los errores de cada accion esta bien agarrado para no exponer absolutamente nada, te parece?"
- L2 (user, verbatim, after the three PR plan): "Arranca"
- L3 Audit evidence: Engram `odd/apps-ui-errors-audit`. Live: raw problem JSON in the console empty pane and Setup > Carpetas; Next's English crash page with the database down; «No tenés permisos» when creating a customer with the database down; «0 conversaciones» next to a load failure.
- L4 Commits: T4 0969df67; T1 6613302c; T3 f8c72675; T2 dd3c316c (Sellium, Arconte), bd0615ff (Setup, VantiOS), 1ea4c9ba (guard, opened files), 3f0a06b4 (missing record).
- L5 Live evidence (demo, single tables renamed and then the whole database closed, 1280 and 390 px): no raw text on any screen or BFF body; create customer says «No se pudieron cargar tus permisos»; console and Mesa show «—» and «Reintentar»; status change, order confirm, approve, export, close chat, reply and new folder show a Spanish failure; opened file and unknown page or record answer in Spanish; no sideways scroll.
- L6 Decision: access stays denied when permissions cannot be read; only the wording changed. `setup/layout.tsx` still redirects to `/inicio`, which then shows the error screen.
- L7 Independent verification (gentle-ai-verify): no path allows more than before. Findings fixed in the closing commit: model catalogue, mailbox host and "model cannot read images" messages were being replaced by a generic one; the guard missed `(err as Error).message`, `String(err)` and destructuring; `JSON` / `Content-Type` texts passed the gate. Kept on purpose: «OpenRouter» on the screen where its key is entered.
- L8 `scripts/check.sh` exit 0 before those fixes; contract suites up to arconte_rust green, one stale English assertion updated (17ded8d0).
- L9 Checks: web suite 3851 passed; `check.sh` exit 0; contracts: all suites before the stale assertion in the full run, then shards vantios_b, vantios_a and records complete, exit 0.
- L10 Native review, on the same final code split by area: backend, translator + BFF, and guards approved and acknowledged; screens not due (medium, under budget). Advisories applied: stock quantities, 403 on the grants read, navigation cause logged, test of the assistant flow message.
- L11 `check.sh` showed a race: the Arconte viewer said «Sin acceso al archivo original» while the permissions were still loading (older than this branch). It now says «Cargando el archivo original…»; a test holds `/me` open to pin it.
