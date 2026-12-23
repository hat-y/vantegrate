# Arconte: amounts that add up and documents that can be corrected

Parts 1 and 2 of the plan in `odd/tasks/sellium-arconte-audit.md` (branch `audit/sellium-arconte`), with its mockups in `design/apps-sellium-arconte/`.
Worktree `/private/tmp/vantegrate-arconte-fixes`. P1 on `fix/arconte-amounts` from main; P2 on `fix/arconte-void` on top of it.

## Specs
Part 1 (user approved: «Las notas de crédito restan, se controla el IVA y no se asume pesos si falta la moneda»)
- S1 A document of type `NotaCredito` subtracts in every total: `amountProcessed`, totals by currency, suppliers by amount, and any VantiOS or report aggregate over `total_amount`. Whatever its stored sign, it counts as minus its absolute value. The stored value does not change, nor does the exported file. One shared SQL expression, not one copy per query.
- S2 In the inbox (table and phone cards) the total of a credit note is shown negative: `− $ 50.000,00`.
- S3 New check `VAT` in the backend validation, invoices only, severity ERROR, field `vatAmount`: runs only when the document has a VAT amount, every line has a rate and an amount, and the lines match the net amount. It compares the sum of line amount × rate, by rate, with the VAT read, with the tolerance the totals use. Reproduced today: net 262500, lines 178500 + 84000 at 21 %, VAT 51125 (should be 55125), perceptions 11875, total 325500 reaches «Listo para aprobar».
- S4 The check shows in «Para resolver» with «Ir al campo». One rate: title «El IVA no coincide con el 21 %», detail «El 21 % de $ 262.500,00 es $ 55.125,00 y se leyó $ 51.125,00.» Several rates: «El IVA no coincide con los renglones», with the amount calculated and the amount read. The passed check reads «IVA por alícuota». The hint under the field is not repeated when the check says the same.
- S5 A missing currency is never taken as pesos. In validation it is a missing required datum («Moneda») of an invoice. The review form shows it empty and marks it. Aggregates keep documents without currency apart, never inside ARS, and the screen says «Sin moneda».
- S6 Editing revalidates as today: correcting the VAT or the currency clears the error and allows approval.

Part 2 (user approved: «Los exportados se anulan, los trabados se releen y subir archivos no borra los filtros»)
- S7 An exported document cannot be deleted: DELETE answers 409 with a Spanish message and changes nothing. The other states are deleted as today.
- S8 An exported document can be voided («Anular documento») with a required reason (trimmed, 1 to 500 characters). State `voided` («Anulado») with who, when and reason; final. A voided document is kept and can be opened, does not count in any total, is not exported, edited, reprocessed, approved nor deleted, and does not block another document as a duplicate. The act leaves an audit row.
- S9 Voiding has its own grant, `tool.arconte_void:execute`, in the permission-set editor next to approve and export. The migration gives it to the sets that hold `arconte_documents:delete` today, so nobody loses the ability to retire a wrong invoice; new tenants get it by the same rule.
- S10 The review screen of an exported document has no «Eliminar» nor «Releer»; «Anular documento» asks in a `Modal` with description: «Queda guardado, pero deja de sumar en los totales.» and «En tu sistema contable tenés que anularlo aparte.» A voided one shows who, when and why. The inbox filter shows «Anulado».
- S11 A document in `processing` past the server's limit (`STUCK_PROCESSING_MINUTES`) says «La lectura no terminó» and offers «Releer», in the inbox row and in the review screen. The limit comes from the server, not from a copy in the web.
- S12 The inbox and the review screen stop polling when the only documents in `processing` are stuck.
- S13 Uploading keeps the search, filters, order and page of the inbox.
- S14 «Releer» is enabled only in the states the server accepts.

## Tasks
- [x] T1 (S1-S6) Amounts, backend and web. Risk: item 3 (shared validation and aggregates). Route: worker. Commit: 88d86343, 372ba9c5
- [x] T2 (S7-S10) Void instead of delete, migration `0087_arconte_void.sql` (0083-0086 are taken by unmerged branches). Risk: items 1, 2. Route: worker. Commit: d68036ee, 9face774
- [x] T3 (S11-S14) Stuck readings, polling, filters. Route: same worker. Commit: the same two (the files are shared)
- [x] T4 Independent verification of T1-T3, full contract suite, demo for the user.

## Log
- L1 (user, verbatim) «Dale», to «¿Arranco con las partes 1 y 2 de Arconte? Las haría en una rama nueva desde `main`, con sus pruebas, y te las muestro funcionando antes de publicar nada.»
- L2 Nothing is pushed or merged without the user's explicit word. RDD is off: independent verifier instead of native review.
- L3 T1 checks: fmt, clippy, unit, vantios_b, vantios_c, typecheck, lint and web suite exit 0; core and vantios_a exit 0 before the last fixes; records and chat are left for T4. Parent review added: lines of a credit note subtract in the analysis by item (a discount line of an invoice keeps its sign), the reading prompt no longer suggests ARS but «$» alone in an Argentine document is still ARS, and the chat card shows a credit note negative. The new assertion by item was not seen failing on its own. Documents approved before this keep their state: validation runs on reading and on editing.
- L4 T2-T3: voiding also re-checks the documents flagged as its duplicates, so the right invoice is not left blocked. Parent review added: a stuck document can be deleted from its screen, as the server accepts, and the upload notice no longer promises a place in a filtered table. Before merging: compare migration numbers with main (0087) and add `tool.arconte_void` to the full list of the system administrator of `feat/frontend-practices` (its 0084). `email_imap_rust` failed once and passed on the next run: cause unknown.
- L5 Independent verification: S3 failed (a non-taxed amount switched the VAT check off) plus seven smaller findings; all fixed with tests and closed in a second pass, which found one more (the «Principal» card of a visual report), fixed too; its RED was not observed (run in the wrong shard). Known and not fixed: a reading that ends while another copy is being voided can stay flagged as duplicate until edited; the text of the checks writes «$» for any currency (as before).
- L6 Contract suite on the final code: core, records, vantios_a, vantios_b, vantios_c exit 0. chat failed once in `webhook::a_body_over_the_limit_is_413` (connection reset while the client was still writing; neither the test nor its code changed here) and was run again.
- L7 Demo on :4100 walked in a browser: wrong VAT blocks and its correction allows approval; exported has no «Eliminar»; voiding frees its replacement; 0 list requests in 13 s with a stuck reading. The walk found two cut texts in the inbox and a useless «Guardar cambios» in a voided document, fixed. Final web suite 3963 passed. Not published: waiting for the user.
