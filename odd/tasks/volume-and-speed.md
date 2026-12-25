# Volume and speed: Arconte with thousands of invoices, Setup without its fixed wait
Branch `feat/volume-and-speed` from `main` 73eb7d4a. Nothing is pushed or deployed without the owner's word.

## Specs
- S1 «5.000 facturas deben de ser cargadas correctamente dentro del sistema». Every approved invoice goes in the export: today it stops at 500 (`EXPORT_LIMIT`, `vantegrate-core-store/src/arconte_documents.rs`) while the notice says all. The file, the documents marked exported and the number in the notice are always the same. If a technical top is needed, the person is told before and after, never in silence. VantiOS uses the same export (`export_in_tx`) and must tell the truth too.
- S2 Invoices received more than 365 days ago can be listed and searched: the period offers «Todo». The default period does not change. The list, its counts and its totals agree.
- S3 The panel «Subida de documentos» says the end of every file. Measured: 500 files dropped, all read in 180 s, and 480 stay in «Leyendo con IA…» for ever, because `onDocuments` only sees the page of the list on screen (20 rows). It must work with any filter, sort or page of the list, and without one request per file each time.
- S4 «La parte de la velocidad del "setup"». Setup pages do not wait the fixed 300 ms: `app/(app)/setup/loading.tsx` shows a fallback and React keeps a fallback at least 300 ms. Measured with 60 ms of latency: 350-370 ms per page with it, 107-122 ms without it. On a slow connection the click still shows at once that something is loading (the entry of the menu, not a skeleton of the page).

## Tasks
- [x] T1 (S1, S2) export and period, backend + web. Route: worker.
- [x] T2 (S3) upload panel. Route: worker.
- [x] T3 (S4) Setup navigation. Route: worker.

## Log
- L1 Owner, verbatim: «Los apartados que noto que son más lentos son en la parte del "setup". Cargar cada página siento que le estás costando de más. También quiero saber cómo se cargan los productos. Si tengo, por ejemplo, 500 o 1.000 productos y esto ya está avalado y que va a funcionar […] un cliente que tenga, por ejemplo, 5.000 facturas y estas 5.000 facturas deben de ser cargadas correctamente dentro del sistema.»
- L2 Asked whether to start with the invoices and the speed of Setup, verbatim: «No tengo un Excel con facturas ni nada, por eso justamente necesito que lo probemos. No sé si lo podés crear […] También podés cargar 500 clientes o 500 productos, lo que sea, pero yo necesito probar que esas tablas son capaces de soportar mucho tipo de exportación. Y la parte de la velocidad del "setup", sí me gustaría que las pruebes. Cómo están realizadas. No sé si tienen algún tipo de "lazy".»
- L3 Measured in a production build with 5000 rows of each kind: lists open in 0.13-0.39 s and page 200 in 0.15 s; 500 invoices uploaded at once were all read, and every field stored equals the expected one (the reader was simulated: this proves the pipe, not the model).
- L4 Products, customers and orders have no export at all. Not started: the owner decides.
- L5 T1 21d2f3f7, T2 587ca2d0 and 2e7aa271, T3 2f98deb4 plus the notice for the links of a page. Seen in the browser over a production build: 2.504 approved, 2.504 in the file and in the notice; «Todo» lists 5.008 and finds one of two years ago; 500 files dropped with the list on page 3 end in «500 de 500 listos» at 175 s and the polling stops; Setup 112-133 ms per page (197-333 the first ones, 350-370 before). `arconte_documents_rust` has 600 s of alarm (it used 224). The shard `vantios_b` that had failed with the machine loaded passes whole.
- L6 Known: an export of 100.000 lines takes about 680 MB of the server while it is built. The «Todo» of Estadísticas still means 365 days.
