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
- [ ] T1 (S1, S2, S3, S10) Translator, typed `BackendError`, BFF sanitising, decoders — worker A
- [ ] T2 (S1, S2, S4, S8, S9) Every consumer on the translator; guard test — after T1
- [ ] T3 (S5, S6) Error and not-found screens; failed load is not an empty list — after T1
- [ ] T4 (S7) Backend error details — worker B
- [ ] T5 (S1, S4, S5, S6, S9) Live check breaking the demo at 390 and 1280 px; check.sh; contracts — inline

## Log
- L1 (user, verbatim): "Ahora podes ver las aplicaciones tipo Sellium y Arconte y ver sus coherencias visuales asi como hicimos aca? Acordate siempre tambien mobile y laptop. Por cierto tanto en setup como en estas aplicaciones quiero que no haya texto explicitos o sea tecnicos. En ningun lado, y ya que estamos auditando tambien fijate si los errores de cada accion esta bien agarrado para no exponer absolutamente nada, te parece?"
- L2 (user, verbatim, after the three PR plan): "Arranca"
- L3 Audit evidence: Engram `odd/apps-ui-errors-audit`. Live: raw problem JSON in the console empty pane and Setup > Carpetas; Next's English crash page with the database down; «No tenés permisos» when creating a customer with the database down; «0 conversaciones» next to a load failure.
