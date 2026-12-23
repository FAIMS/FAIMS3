# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.12.1] - 2026-12-23

### Changes

- fix: wait for private CouchDB DNS before deploying backend services ([#2564](https://github.com/FAIMS/FAIMS3/pull/2564))

## [1.12.0] - 2026-12-22

### Changes

- chore: make spatial stack opt-in via --spatial flag in dev.sh ([#2559](https://github.com/FAIMS/FAIMS3/pull/2559))
- feat: add TakeBearing compass field ([#2558](https://github.com/FAIMS/FAIMS3/pull/2558))
- feat: drop down suggestion for fixed vocabularies ([#2557](https://github.com/FAIMS/FAIMS3/pull/2557))
- fix: moves designer draft storage from localStorage into idb due to size limits ([#2556](https://github.com/FAIMS/FAIMS3/pull/2556))
- fix: zod validation fails on AVPs where data is missing. Map field stores undefined, stripped by pouch db causing no-save ([#2555](https://github.com/FAIMS/FAIMS3/pull/2555))
- chore/update to vite 8.4.1 ([#2553](https://github.com/FAIMS/FAIMS3/pull/2553))
- perf(test): optimize unit test execution across workspace packages (~8x CI speedup) ([#2552](https://github.com/FAIMS/FAIMS3/pull/2552))
- feat: explicit branding labels, server identity/JWT issuer split, and directory DB removal ([#2551](https://github.com/FAIMS/FAIMS3/pull/2551))
- Feature/2534 expression blank values ([#2550](https://github.com/FAIMS/FAIMS3/pull/2550))
- feat: improved native build security configurations ([#2546](https://github.com/FAIMS/FAIMS3/pull/2546))
- build(deps): bump moment from 2.29.4 to 2.31.0 ([#2544](https://github.com/FAIMS/FAIMS3/pull/2544))
- fix/gps-accuracy-circle-rendering ([#2543](https://github.com/FAIMS/FAIMS3/pull/2543))
- Feat/native compass integration ([#2542](https://github.com/FAIMS/FAIMS3/pull/2542))
- build(deps): bump multer from 2.4.0 to 2.5.0 ([#2541](https://github.com/FAIMS/FAIMS3/pull/2541))
- build(deps): bump nodemailer from 10.0.9 to 10.1.4 ([#2539](https://github.com/FAIMS/FAIMS3/pull/2539))
- build(deps): bump dompurify from 3.4.16 to 3.5.0 ([#2538](https://github.com/FAIMS/FAIMS3/pull/2538))
- build(deps): bump react-router from 6.30.4 to 7.18.5 ([#2537](https://github.com/FAIMS/FAIMS3/pull/2537))
- feat: define the derived-field pass order once and add no-form field writes (#2506) ([#2535](https://github.com/FAIMS/FAIMS3/pull/2535))
- build(deps): bump addressable from 2.9.1 to 2.10.0 in /app/android ([#2533](https://github.com/FAIMS/FAIMS3/pull/2533))
- Fix/map-fullscreen-scroll-lock ([#2531](https://github.com/FAIMS/FAIMS3/pull/2531))
- AWS CDK: route backend CouchDB traffic inside the VPC instead of via the public ALB ([#2529](https://github.com/FAIMS/FAIMS3/pull/2529))
- fix: isolate autoincrement edit-form tests so they are not order-dependent ([#2528](https://github.com/FAIMS/FAIMS3/pull/2528))
- feat: compute computed field values on read (#2432) ([#2523](https://github.com/FAIMS/FAIMS3/pull/2523))
- Startup migration: fingerprinted lock, notebook UI-schema marker, and versioned design/security docs ([#2522](https://github.com/FAIMS/FAIMS3/pull/2522))
- CDK: make conductor autoScaling.desiredCapacity optional and omit desiredCount when unset ([#2520](https://github.com/FAIMS/FAIMS3/pull/2520))
- Release v1.11.0 ([#2519](https://github.com/FAIMS/FAIMS3/pull/2519))
- Fix/remove hard coded 'survey' in code and tests ([#2446](https://github.com/FAIMS/FAIMS3/pull/2446))
- build(deps): bump handlebars from 4.7.9 to 4.7.10 ([#2419](https://github.com/FAIMS/FAIMS3/pull/2419))
- feat(major): new authentication layer between couch DB and app ([#2211](https://github.com/FAIMS/FAIMS3/pull/2211))
- Pull request #2506 (title unavailable — fetch manually)
- Pull request #2432 (title unavailable — fetch manually)
- Pull request #19 (title unavailable — fetch manually)
- Pull request #15 (title unavailable — fetch manually)

## [1.11.0] - 2026-11-18

### Changes

- fix: move new config variable location ([#2502](https://github.com/FAIMS/FAIMS3/pull/2502))
- build(deps): bump addressable from 2.9.0 to 2.9.1 in /app/android ([#2501](https://github.com/FAIMS/FAIMS3/pull/2501))
- fix: consistent icon positioning ([#2495](https://github.com/FAIMS/FAIMS3/pull/2495))
- fix: nightly android build failures ([#2494](https://github.com/FAIMS/FAIMS3/pull/2494))
- feat: designer state and saving ([#2493](https://github.com/FAIMS/FAIMS3/pull/2493))
- fix: photo flicker during transition between snapshot states ([#2492](https://github.com/FAIMS/FAIMS3/pull/2492))
- feat: explicitly select no team in create survey/template workflows ([#2491](https://github.com/FAIMS/FAIMS3/pull/2491))
- feat: consistent layout of action tabs and ordered by importance ([#2490](https://github.com/FAIMS/FAIMS3/pull/2490))
- feat: in app feedback button ([#2489](https://github.com/FAIMS/FAIMS3/pull/2489))
- feat: enable visibility conditions in the designer for RichText fields ([#2488](https://github.com/FAIMS/FAIMS3/pull/2488))
- feat: explicit per-survey refresh button ([#2487](https://github.com/FAIMS/FAIMS3/pull/2487))
- feat: improving status display for surveys in control centre ([#2486](https://github.com/FAIMS/FAIMS3/pull/2486))
- fix: updating some designer defaults ([#2485](https://github.com/FAIMS/FAIMS3/pull/2485))
- feat: remove default numbering in designer for select fields ([#2484](https://github.com/FAIMS/FAIMS3/pull/2484))
- fix: insufficient account lockout mechanisms (security) ([#2483](https://github.com/FAIMS/FAIMS3/pull/2483))
- feat: server-side pagination and search for all list endpoints, and faster startup database initialisation ([#2482](https://github.com/FAIMS/FAIMS3/pull/2482))
- feat: team archive lifecycle ([#2481](https://github.com/FAIMS/FAIMS3/pull/2481))
- feat: admin stats for photos, number of surveys, map storage, number of records etc. overall, per team, per person ([#2480](https://github.com/FAIMS/FAIMS3/pull/2480))
- feat: conditional options ([#2479](https://github.com/FAIMS/FAIMS3/pull/2479))
- fix: prevent SVG injection attacks with improved attachment checks ([#2473](https://github.com/FAIMS/FAIMS3/pull/2473))
- # fix: let a single-link related field relink once its target is deleted (#2365) ([#2470](https://github.com/FAIMS/FAIMS3/pull/2470))
- feat: select-option-id-label ([#2451](https://github.com/FAIMS/FAIMS3/pull/2451))
- Pull request #2365 (title unavailable — fetch manually)

## [1.10.0] - 2026-11-04

### Changes

- fix: git ignore token ([#2466](https://github.com/FAIMS/FAIMS3/pull/2466))
- fix: missing dep ([#2465](https://github.com/FAIMS/FAIMS3/pull/2465))
- fix: if expression with secret ([#2464](https://github.com/FAIMS/FAIMS3/pull/2464))
- fix: bss-docs-logo ([#2459](https://github.com/FAIMS/FAIMS3/pull/2459))
- fix: survey-table-right-side-unclickable ([#2458](https://github.com/FAIMS/FAIMS3/pull/2458))
- fix: rename Procfile to Procfile.dev ([#2456](https://github.com/FAIMS/FAIMS3/pull/2456))
- fix: drop localdev's anonymous node_modules volumes ([#2441](https://github.com/FAIMS/FAIMS3/pull/2441))
- feat: contextual data layers ([#2431](https://github.com/FAIMS/FAIMS3/pull/2431))
- feat: photo-attachment-count-validation ([#2428](https://github.com/FAIMS/FAIMS3/pull/2428))
- feat: stable designer IDs ([#2413](https://github.com/FAIMS/FAIMS3/pull/2413))
- feat: email suggestion when the app redirects from expired refresh in app/web ([#2404](https://github.com/FAIMS/FAIMS3/pull/2404))
- feat: template setup forms for notebook creation (#2216) ([#2377](https://github.com/FAIMS/FAIMS3/pull/2377))
- feat: use json config in app workflows ([#2260](https://github.com/FAIMS/FAIMS3/pull/2260))

## [1.9.2] - 2026-10-21

### Changes

- docs: correct and update the user-roles pages ([#2442](https://github.com/FAIMS/FAIMS3/pull/2442))
- docs: expand macros in image alt text ([#2439](https://github.com/FAIMS/FAIMS3/pull/2439))
- docs: tutorial screenshot folder and in-page link labels ([#2438](https://github.com/FAIMS/FAIMS3/pull/2438))
- Fix/update minSdkVersion ([#2437](https://github.com/FAIMS/FAIMS3/pull/2437))
- fix/remove unrecognised property in CardHeader ([#2436](https://github.com/FAIMS/FAIMS3/pull/2436))
- Fix/use notebookName in designer ([#2435](https://github.com/FAIMS/FAIMS3/pull/2435))
- Feat/fix radiogroup select divergence ([#2429](https://github.com/FAIMS/FAIMS3/pull/2429))
- fix: accept decimal minimum and maximum on a float number field ([#2427](https://github.com/FAIMS/FAIMS3/pull/2427))
- refactor: share three duplicated helpers in forms and data-model ([#2422](https://github.com/FAIMS/FAIMS3/pull/2422))
- docs: name the platform FAIMS3 in the citation title ([#2420](https://github.com/FAIMS/FAIMS3/pull/2420))
- fix: don't allow creating related records while photos or attachments are saving ([#2415](https://github.com/FAIMS/FAIMS3/pull/2415))
- feat: visual redesign of history timeline ([#2414](https://github.com/FAIMS/FAIMS3/pull/2414))
- fix: run library watch scripts under one supervisor ([#2410](https://github.com/FAIMS/FAIMS3/pull/2410))
- fix: serve built artefacts in the E2E stack instead of dev servers ([#2409](https://github.com/FAIMS/FAIMS3/pull/2409))
- docs: require a build before starting the Procfile stack ([#2408](https://github.com/FAIMS/FAIMS3/pull/2408))
- chore: document the tsbuildinfo reset, add a forms clean script ([#2407](https://github.com/FAIMS/FAIMS3/pull/2407))
- feat: activation loading indicator ([#2405](https://github.com/FAIMS/FAIMS3/pull/2405))
- docs: add a first-notebook tutorial for new users ([#2403](https://github.com/FAIMS/FAIMS3/pull/2403))
- feat: add-conditional-chip ([#2399](https://github.com/FAIMS/FAIMS3/pull/2399))
- feat: named constants in computed expressions (#2397) ([#2398](https://github.com/FAIMS/FAIMS3/pull/2398))
- Release v1.9.1 ([#2394](https://github.com/FAIMS/FAIMS3/pull/2394))
- chore(deps): bump dompurify from 3.4.13 to 3.4.16 ([#2391](https://github.com/FAIMS/FAIMS3/pull/2391))
- docs: name significant contributors ([#2381](https://github.com/FAIMS/FAIMS3/pull/2381))
- fix: keep dev task ordering by dropping turbo --parallel ([#2380](https://github.com/FAIMS/FAIMS3/pull/2380))
- chore(deps): bump morgan from 1.11.0 to 1.12.1 ([#2369](https://github.com/FAIMS/FAIMS3/pull/2369))
- chore(deps): bump multer from 2.3.0 to 2.4.0 ([#2368](https://github.com/FAIMS/FAIMS3/pull/2368))
- chore(deps): bump nodemailer from 9.1.1 to 10.0.9 ([#2367](https://github.com/FAIMS/FAIMS3/pull/2367))
- Add named constants for computed expressions (\_CONSTANT.PI etc.) ([#2397](https://github.com/FAIMS/FAIMS3/issues/2397))

## [1.9.1] - 2026-10-01

### Changes

- feat: migrate databases on startup while being tolerant of cluster race conditions and health checks ([#2393](https://github.com/FAIMS/FAIMS3/pull/2393))
- fix: adding 'blob:' to CSP policy in app ([#2392](https://github.com/FAIMS/FAIMS3/pull/2392))
- Release v1.9.0 ([#2390](https://github.com/FAIMS/FAIMS3/pull/2390))

## [1.9.0] - 2026-10-01

### Changes

- feat: stop serialising the generated qr code ([#2389](https://github.com/FAIMS/FAIMS3/pull/2389))
- feat: significant optimisation to how spec payloads are pulled during app initialisation and refresh ([#2388](https://github.com/FAIMS/FAIMS3/pull/2388))
- fix: new data DBs are not marked as up to date, causing unnecessary migrations to occur ([#2386](https://github.com/FAIMS/FAIMS3/pull/2386))
- fix: added some debug apk wiring and fixed quick share bug ([#2378](https://github.com/FAIMS/FAIMS3/pull/2378))

## [1.8.1] - 2026-09-29

### Changes

- fix: revert 443 inbound connectivity issue ([#2375](https://github.com/FAIMS/FAIMS3/pull/2375))

## [1.8.0] - 2026-09-29

### Changes

- feat: disable-editor-while-saving ([#2373](https://github.com/FAIMS/FAIMS3/pull/2373))
- feat: quick share ([#2372](https://github.com/FAIMS/FAIMS3/pull/2372))
- chore: licenses ([#2370](https://github.com/FAIMS/FAIMS3/pull/2370))
- fix: app-splash-logo ([#2364](https://github.com/FAIMS/FAIMS3/pull/2364))
- fix: keep bearing updated with map rotation view ([#2363](https://github.com/FAIMS/FAIMS3/pull/2363))
- feat: improved about build info display ([#2362](https://github.com/FAIMS/FAIMS3/pull/2362))
- fix: photo-buttons-spacing ([#2361](https://github.com/FAIMS/FAIMS3/pull/2361))
- refactor: derive related-record link writes in the data model ([#2358](https://github.com/FAIMS/FAIMS3/pull/2358))
- fix: survey list mobile swipe scroll capture ([#2354](https://github.com/FAIMS/FAIMS3/pull/2354))
- feat: redeem invites in the app when already signed in ([#2353](https://github.com/FAIMS/FAIMS3/pull/2353))
- fix: stack the map compass above the other controls ([#2352](https://github.com/FAIMS/FAIMS3/pull/2352))
- fix: field error audit ([#2349](https://github.com/FAIMS/FAIMS3/pull/2349))
- Close unused inbound 443 on the CouchDB instance ([#2348](https://github.com/FAIMS/FAIMS3/pull/2348))
- chore: prevent 401 and normal tombstone reaching bugsnag ([#2347](https://github.com/FAIMS/FAIMS3/pull/2347))
- fix: improved take photo field ([#2346](https://github.com/FAIMS/FAIMS3/pull/2346))
- fix: auth\_\* overlapping env variable causes loss of auth configuration ([#2345](https://github.com/FAIMS/FAIMS3/pull/2345))
- fix/force refresh auth token before notebook refresh ([#2337](https://github.com/FAIMS/FAIMS3/pull/2337))
- chore: share one runtime stage across the dev api, app and web images ([#2329](https://github.com/FAIMS/FAIMS3/pull/2329))
- docs: replace per-file copyright headers with an SPDX identifier ([#2328](https://github.com/FAIMS/FAIMS3/pull/2328))
- docs: add AUTHORS and drop per-file copyright headers ([#2327](https://github.com/FAIMS/FAIMS3/pull/2327))
- docs: add a root LICENSE and correct the manifest ([#2322](https://github.com/FAIMS/FAIMS3/pull/2322))
- docs: add CITATION.cff ([#2321](https://github.com/FAIMS/FAIMS3/pull/2321))
- feat: notebook sem versioning ([#2317](https://github.com/FAIMS/FAIMS3/pull/2317))
- Bump vitest from 4.1.8 to 4.1.11 ([#2307](https://github.com/FAIMS/FAIMS3/pull/2307))
- Bump nodemailer from 9.0.1 to 9.1.1 ([#2306](https://github.com/FAIMS/FAIMS3/pull/2306))
- build(deps): bump multer from 2.2.0 to 2.3.0 ([#2300](https://github.com/FAIMS/FAIMS3/pull/2300))

## [1.7.2] - 2026-09-22

### Changes

- allow for undefined state.value in call to createRelatedRecord ([#2338](https://github.com/FAIMS/FAIMS3/pull/2338))

## [1.7.1] - 2026-09-22

### Changes

- Fix/creating related records nuked existing ([#2335](https://github.com/FAIMS/FAIMS3/pull/2335))
- Fix/record search fails with related record values ([#2333](https://github.com/FAIMS/FAIMS3/pull/2333))
- fix: mobile app API CORS hotfix ([#2332](https://github.com/FAIMS/FAIMS3/pull/2332))
- feat: add exponentiation operator ^ to computed expressions (#2323) ([#2326](https://github.com/FAIMS/FAIMS3/pull/2326))
- fix: declare zod as peer of @hookform/resolvers so web builds ([#2325](https://github.com/FAIMS/FAIMS3/pull/2325))
- v4 is still pointing to old packages, point it to right packages to i… ([#2324](https://github.com/FAIMS/FAIMS3/pull/2324))

[1.6.3] - 2026-09-03

### Changes

- feat: any of or none of selectors for single select ([#2287](https://github.com/FAIMS/FAIMS3/pull/2287))
- Build/update android build ([#2286](https://github.com/FAIMS/FAIMS3/pull/2286))
- feat: Reference parent and related record values in field and section conditions ([#2279](https://github.com/FAIMS/FAIMS3/pull/2279))
- feat: adding updated timestamp to records, and managing rev/avp timestamps better ([#2276](https://github.com/FAIMS/FAIMS3/pull/2276))
- fix: keep the record list's identity stable across renders ([#2273](https://github.com/FAIMS/FAIMS3/pull/2273))
- feat: put the notebook tab in the route ([#2272](https://github.com/FAIMS/FAIMS3/pull/2272))
- Bring NotebookView and the plan view registry into FAIMS3 ([#2271](https://github.com/FAIMS/FAIMS3/pull/2271))
- fix: security - prevent header injection from form name ([#2264](https://github.com/FAIMS/FAIMS3/pull/2264))
- feat: read a record's field values from the data engine ([#2263](https://github.com/FAIMS/FAIMS3/pull/2263))
- feat: Reference related record values in templated and computed fields (#2256) ([#2261](https://github.com/FAIMS/FAIMS3/pull/2261))
- fix: double wrap of CDK exit code condition ([#2254](https://github.com/FAIMS/FAIMS3/pull/2254))
- refactor: move derived-value evaluation into data-model and modularise it (#2245) ([#2252](https://github.com/FAIMS/FAIMS3/pull/2252))
- feat: strengthening invite code generation ([#2251](https://github.com/FAIMS/FAIMS3/pull/2251))
- build: addressing minor ECS CDK warnings ([#2249](https://github.com/FAIMS/FAIMS3/pull/2249))
- feat: ttl cleanup script for expiring DB records + CDK wiring ([#2248](https://github.com/FAIMS/FAIMS3/pull/2248))
- feat: improved survey cleanup safety with tombstone DB ([#2247](https://github.com/FAIMS/FAIMS3/pull/2247))
- feat: Reference parent record values in templated and computed fields ([#2246](https://github.com/FAIMS/FAIMS3/pull/2246))
- chore: reverting to cap json config with prebuild scripting ([#2243](https://github.com/FAIMS/FAIMS3/pull/2243))
- build: adds new EBS recovery documentation and improves docs ([#2240](https://github.com/FAIMS/FAIMS3/pull/2240))
- build: individual iOS deploy lanes ([#2239](https://github.com/FAIMS/FAIMS3/pull/2239))
- Recursive record status report ([#2238](https://github.com/FAIMS/FAIMS3/pull/2238))
- Feature/2232 parent field display ([#2233](https://github.com/FAIMS/FAIMS3/pull/2233))
- Fix/Update asset generation script ([#2228](https://github.com/FAIMS/FAIMS3/pull/2228))
- fix: scope --clear-db volume pruning to this compose project ([#2225](https://github.com/FAIMS/FAIMS3/pull/2225))
- build: ts7 upgrade ([#2219](https://github.com/FAIMS/FAIMS3/pull/2219))
- Add dco.yml and allow remediation commits ([#2218](https://github.com/FAIMS/FAIMS3/pull/2218))
- Use repository name for the api docker image name ([#2217](https://github.com/FAIMS/FAIMS3/pull/2217))
- fix: distinguish an unloaded or incomplete record list from an empty one ([#2215](https://github.com/FAIMS/FAIMS3/pull/2215))
- refactor: extract record GIS feature hydration into a shared useRecordFeatures module ([#2212](https://github.com/FAIMS/FAIMS3/pull/2212))
- build(deps): bump json from 2.10.2 to 2.19.9 in /app/android ([#2209](https://github.com/FAIMS/FAIMS3/pull/2209))
- build(deps): bump aws-cdk-lib from 2.258.0 to 2.260.0 ([#2208](https://github.com/FAIMS/FAIMS3/pull/2208))
- build(deps-dev): bump @vitest/browser from 4.1.8 to 4.1.10 ([#2207](https://github.com/FAIMS/FAIMS3/pull/2207))
- build(deps): bump body-parser from 1.20.3 to 1.20.6 ([#2206](https://github.com/FAIMS/FAIMS3/pull/2206))
- build(deps): bump dompurify from 3.4.11 to 3.4.12 ([#2205](https://github.com/FAIMS/FAIMS3/pull/2205))
- chore: couch db version upgrade guide and instrumentation ([#2204](https://github.com/FAIMS/FAIMS3/pull/2204))
- feat: designer - add warning in designer if field ID is updated and show records count ([#2203](https://github.com/FAIMS/FAIMS3/pull/2203))
- fix: enforcing char limit on survey name. ([#2202](https://github.com/FAIMS/FAIMS3/pull/2202))
- add navigatgion in desktop too - bottom navigation ([#2200](https://github.com/FAIMS/FAIMS3/pull/2200))
- feat: typed computed fields - ComputedNumber and ComputedText (#2197) ([#2199](https://github.com/FAIMS/FAIMS3/pull/2199))
- Add TEMPLATE_MANAGER role and give it to TEAM_MANAGER ([#2198](https://github.com/FAIMS/FAIMS3/pull/2198))
- refactor: replace axios with native fetch in api (#2050) ([#2195](https://github.com/FAIMS/FAIMS3/pull/2195))
- fix: number field range defaults to blank instead of 0 to 100 (#2149) ([#2193](https://github.com/FAIMS/FAIMS3/pull/2193))
- fix: intermittent api unit test failure ([#2192](https://github.com/FAIMS/FAIMS3/pull/2192))
- build: improved e2e tests for web, app and API ([#2191](https://github.com/FAIMS/FAIMS3/pull/2191))
- Fix overflowing text in survey ([#2190](https://github.com/FAIMS/FAIMS3/pull/2190))
- feat: rule of hooks ([#2187](https://github.com/FAIMS/FAIMS3/pull/2187))
- fix(app): sort workspace survey list newest-first ([#2185](https://github.com/FAIMS/FAIMS3/pull/2185))
- Chore/tweak capacitor build and add Procfile ([#2184](https://github.com/FAIMS/FAIMS3/pull/2184))
- build(deps): bump excon from 0.112.0 to 1.5.0 in /app/android ([#2183](https://github.com/FAIMS/FAIMS3/pull/2183))
- Remove unnecessary Android permission claims ([#2182](https://github.com/FAIMS/FAIMS3/pull/2182))
- feat: global audit of input lengths across all interfaces ([#2181](https://github.com/FAIMS/FAIMS3/pull/2181))
- fix: csp issue in web ([#2180](https://github.com/FAIMS/FAIMS3/pull/2180))
- Release v1.6.2 ([#2179](https://github.com/FAIMS/FAIMS3/pull/2179))
- Feat: createRecord allows for initial data ([#2178](https://github.com/FAIMS/FAIMS3/pull/2178))
- chore: build config refactor to typed config singleton with shared Zod helpers ([#2175](https://github.com/FAIMS/FAIMS3/pull/2175))
- chore(deps): bump faraday from 1.10.5 to 1.10.6 in /app/android ([#2164](https://github.com/FAIMS/FAIMS3/pull/2164))
- A component to show record history (audit trail) ([#2151](https://github.com/FAIMS/FAIMS3/pull/2151))
- chore(deps): bump nodemailer from 8.0.10 to 9.0.1 ([#2144](https://github.com/FAIMS/FAIMS3/pull/2144))
- chore(deps): bump multer from 2.1.1 to 2.2.0 ([#2143](https://github.com/FAIMS/FAIMS3/pull/2143))
- chore(deps): bump dompurify from 3.4.8 to 3.4.11 ([#2142](https://github.com/FAIMS/FAIMS3/pull/2142))
- build(deps): bump esbuild from 0.25.12 to 0.28.1 ([#2120](https://github.com/FAIMS/FAIMS3/pull/2120))

## [1.6.2] - 2026-07-08

### Changes

- chore: query invalidations in web ([#2176](https://github.com/FAIMS/FAIMS3/pull/2176))
- feat: scroll new field name input into view on creation ([#2174](https://github.com/FAIMS/FAIMS3/pull/2174))
- feat: select recommended offline map region for survey with app prompts to download during activation ([#2173](https://github.com/FAIMS/FAIMS3/pull/2173))
- chore: map control refactor ([#2171](https://github.com/FAIMS/FAIMS3/pull/2171))
- feat: removing redundant status display and improving team element of template form + permissions fix ([#2170](https://github.com/FAIMS/FAIMS3/pull/2170))
- build: pre-commit hooks with Husky ([#2169](https://github.com/FAIMS/FAIMS3/pull/2169))
- fix: notebook crashes if loading route when de-activated, or after removal ([#2168](https://github.com/FAIMS/FAIMS3/pull/2168))
- chore: formatting, CI, linting, type checks ([#2167](https://github.com/FAIMS/FAIMS3/pull/2167))
- feat: styling improvements ([#2166](https://github.com/FAIMS/FAIMS3/pull/2166))
- feat: add admin user impersonation in API, web, and app ([#2165](https://github.com/FAIMS/FAIMS3/pull/2165))
- docs: add Computed Value field user documentation ([#2163](https://github.com/FAIMS/FAIMS3/pull/2163))
- fix: attachments stuck on saving... and navigation no longer locked ([#2162](https://github.com/FAIMS/FAIMS3/pull/2162))
- feat: adds search to designer and improved field selection ([#2161](https://github.com/FAIMS/FAIMS3/pull/2161))
- fix: persist and enable editing of field labels for templated string … ([#2160](https://github.com/FAIMS/FAIMS3/pull/2160))
- fix: restoring map layout after MUI v9 ([#2159](https://github.com/FAIMS/FAIMS3/pull/2159))
- chore: missing wiring for CDK for excluded team role ([#2158](https://github.com/FAIMS/FAIMS3/pull/2158))
- Release v1.6.1 ([#2157](https://github.com/FAIMS/FAIMS3/pull/2157))
- feat: geopackage export and improved random record generation pipeline ([#2156](https://github.com/FAIMS/FAIMS3/pull/2156))
- feat: filter forms which are visible in the overview map ([#2154](https://github.com/FAIMS/FAIMS3/pull/2154))
- Chore: update PR template - add testing checklist item ([#2152](https://github.com/FAIMS/FAIMS3/pull/2152))
- Fix: duplicate dialog not showing when field is collapsed ([#2150](https://github.com/FAIMS/FAIMS3/pull/2150))
- chore: add watch option for libs and use it in localdev.sh ([#2147](https://github.com/FAIMS/FAIMS3/pull/2147))
- Feat: enable notebook and team storage stats ([#2146](https://github.com/FAIMS/FAIMS3/pull/2146))
- feat: add ComputedField field type ([#2141](https://github.com/FAIMS/FAIMS3/pull/2141))
- fix(designer): scope condition field picker to current form ([#2140](https://github.com/FAIMS/FAIMS3/pull/2140))
- fix(forms): make location edit icon smaller ([#2139](https://github.com/FAIMS/FAIMS3/pull/2139))
- fix: install @faims3/forms deps in Docker build so localdev.sh --all works ([#2138](https://github.com/FAIMS/FAIMS3/pull/2138))
- feat(web): sort surveys & templates lists by created date ([#2137](https://github.com/FAIMS/FAIMS3/pull/2137))
- Chore/update node and pnpm ([#2132](https://github.com/FAIMS/FAIMS3/pull/2132))
- feat: add duplicate condition option in conditional editor ([#2128](https://github.com/FAIMS/FAIMS3/pull/2128))
- feat(designer): allow collapse fields to be duplicated too ([#2127](https://github.com/FAIMS/FAIMS3/pull/2127))
- fix: placement of info tooltip icon in app next to heading ([#2126](https://github.com/FAIMS/FAIMS3/pull/2126))
- fix: improve field error styling and remove redundant boxes ([#2125](https://github.com/FAIMS/FAIMS3/pull/2125))
- fix: make advanced-helper popup responsive and fix close icon placement ([#2124](https://github.com/FAIMS/FAIMS3/pull/2124))
- fix: use normal font for child-record HRIDs instead of monospace ([#2123](https://github.com/FAIMS/FAIMS3/pull/2123))
- fix(forms): improve address autosuggest dropdown rendering and label ([#2122](https://github.com/FAIMS/FAIMS3/pull/2122))
- fixes clear seelction and related updates in same space ([#2121](https://github.com/FAIMS/FAIMS3/pull/2121))
- fix: undo functionality in helper and advancedhelper text fields ([#2119](https://github.com/FAIMS/FAIMS3/pull/2119))
- restore DASS logo to what it was before ([#2117](https://github.com/FAIMS/FAIMS3/pull/2117))
- feat: update teams user roles and survey roles information ([#2115](https://github.com/FAIMS/FAIMS3/pull/2115))
- Fix/add user docs for audio recording ([#2105](https://github.com/FAIMS/FAIMS3/pull/2105))
- improvements in sign up and registration screens ([#2103](https://github.com/FAIMS/FAIMS3/pull/2103))

## [1.6.1] - 2026-06-26

### Changes

- feat: geopackage export and improved random record generation pipeline ([#2156](https://github.com/FAIMS/FAIMS3/pull/2156))
- feat: filter forms which are visible in the overview map ([#2154](https://github.com/FAIMS/FAIMS3/pull/2154))
- Chore: update PR template - add testing checklist item ([#2152](https://github.com/FAIMS/FAIMS3/pull/2152))
- chore: add watch option for libs and use it in localdev.sh ([#2147](https://github.com/FAIMS/FAIMS3/pull/2147))
- fix(designer): scope condition field picker to current form ([#2140](https://github.com/FAIMS/FAIMS3/pull/2140))
- fix(forms): make location edit icon smaller ([#2139](https://github.com/FAIMS/FAIMS3/pull/2139))
- fix: install @faims3/forms deps in Docker build so localdev.sh --all works ([#2138](https://github.com/FAIMS/FAIMS3/pull/2138))
- feat(web): sort surveys & templates lists by created date ([#2137](https://github.com/FAIMS/FAIMS3/pull/2137))
- feat: add duplicate condition option in conditional editor ([#2128](https://github.com/FAIMS/FAIMS3/pull/2128))
- feat(designer): allow collapse fields to be duplicated too ([#2127](https://github.com/FAIMS/FAIMS3/pull/2127))
- fix: placement of info tooltip icon in app next to heading ([#2126](https://github.com/FAIMS/FAIMS3/pull/2126))
- fix: improve field error styling and remove redundant boxes ([#2125](https://github.com/FAIMS/FAIMS3/pull/2125))
- fix: make advanced-helper popup responsive and fix close icon placement ([#2124](https://github.com/FAIMS/FAIMS3/pull/2124))
- fix: use normal font for child-record HRIDs instead of monospace ([#2123](https://github.com/FAIMS/FAIMS3/pull/2123))
- fix(forms): improve address autosuggest dropdown rendering and label ([#2122](https://github.com/FAIMS/FAIMS3/pull/2122))
- fixes clear selection and related updates in same space ([#2121](https://github.com/FAIMS/FAIMS3/pull/2121))
- fix: undo functionality in helper and advancedhelper text fields ([#2119](https://github.com/FAIMS/FAIMS3/pull/2119))
- feat: update teams user roles and survey roles information ([#2115](https://github.com/FAIMS/FAIMS3/pull/2115))
- Fix/add user docs for audio recording ([#2105](https://github.com/FAIMS/FAIMS3/pull/2105))
- improvements in sign up and registration screens ([#2103](https://github.com/FAIMS/FAIMS3/pull/2103))

## [1.6.0] - 2026-06-10

### Changes

- feat: add directional record sync modes with large-notebook defaults and settings UX ([#2113](https://github.com/FAIMS/FAIMS3/pull/2113))
- replaced orange flame to notebook so build pipeline can generate the consistent logos ([#2111](https://github.com/FAIMS/FAIMS3/pull/2111))
- update designer dialog for fixing progress upon navigation ([#2108](https://github.com/FAIMS/FAIMS3/pull/2108))
- Fix/corrections after mui v9 update ([#2106](https://github.com/FAIMS/FAIMS3/pull/2106))
- feat: improved knip setup ([#2104](https://github.com/FAIMS/FAIMS3/pull/2104))
- refactor: unify UiSpec field/component-parameter types under a Zod source of truth in @faims3/data-model ([#2102](https://github.com/FAIMS/FAIMS3/pull/2102))
- fix: web forms should match optional description ([#2101](https://github.com/FAIMS/FAIMS3/pull/2101))
- feat: Improved Button Text ([#2099](https://github.com/FAIMS/FAIMS3/pull/2099))
- add fix to allow clear while drawing line ([#2097](https://github.com/FAIMS/FAIMS3/pull/2097))
- improve child record display and make font consistent ([#2096](https://github.com/FAIMS/FAIMS3/pull/2096))
- enhancements for location map buttons ([#2095](https://github.com/FAIMS/FAIMS3/pull/2095))
- Feat/add warning dialog on finish record ([#2094](https://github.com/FAIMS/FAIMS3/pull/2094))
- feat(forms): zoom images in advanced helper popup ([#2093](https://github.com/FAIMS/FAIMS3/pull/2093))
- fix overlay issue in android side nav ([#2091](https://github.com/FAIMS/FAIMS3/pull/2091))
- feat: make record list search case insensitive (#2011) ([#2090](https://github.com/FAIMS/FAIMS3/pull/2090))
- chore(deps): bump uuid from 9.0.0 to 14.0.0 in /app ([#2088](https://github.com/FAIMS/FAIMS3/pull/2088))
- feat: remove metadataDB and significant refinement to notebook shape, typing and migrations ([#2086](https://github.com/FAIMS/FAIMS3/pull/2086))
- chore(deps-dev): bump turbo from 2.5.8 to 2.9.14 ([#2085](https://github.com/FAIMS/FAIMS3/pull/2085))
- Fix docker build of api ([#2083](https://github.com/FAIMS/FAIMS3/pull/2083))
- fix: wire migrateNotebooksOnStartup to API env ([#2082](https://github.com/FAIMS/FAIMS3/pull/2082))
- Chore/migrate to mui v9 ([#2081](https://github.com/FAIMS/FAIMS3/pull/2081))
- Fix vite dependency issue in web development server ([#2080](https://github.com/FAIMS/FAIMS3/pull/2080))
- feat: add PercentageSlider field for forms and designer ([#2078](https://github.com/FAIMS/FAIMS3/pull/2078))
- feat(web): highlight public templates and filter by public/private ([#2077](https://github.com/FAIMS/FAIMS3/pull/2077))
- New/origin/feat/designer restructure and improvements ([#2074](https://github.com/FAIMS/FAIMS3/pull/2074))
- fix: avoid errant stdout reaching changelog in release script ([#2073](https://github.com/FAIMS/FAIMS3/pull/2073))
- chore(deps): bump axios from 1.12.2 to 1.15.2 ([#2068](https://github.com/FAIMS/FAIMS3/pull/2068))
- feat: add AudioRecorder field type (#2004) ([#2059](https://github.com/FAIMS/FAIMS3/pull/2059))
- chore(deps-dev): bump postcss from 8.5.6 to 8.5.10 ([#2056](https://github.com/FAIMS/FAIMS3/pull/2056))
- Bump dompurify from 3.2.7 to 3.4.0 ([#2051](https://github.com/FAIMS/FAIMS3/pull/2051))
- Bump addressable from 2.8.7 to 2.9.0 in /app/android ([#2048](https://github.com/FAIMS/FAIMS3/pull/2048))
- chore(deps): bump multer from 2.0.2 to 2.1.1 ([#1965](https://github.com/FAIMS/FAIMS3/pull/1965))
- New E2E testing setup to generate screenshots ([#1596](https://github.com/FAIMS/FAIMS3/pull/1596))
- Deal with loading states for teams ([#1571](https://github.com/FAIMS/FAIMS3/pull/1571))
- Make records search case insensitive in the record list ([#2011](https://github.com/FAIMS/FAIMS3/issues/2011))
- Add an Audio field for sound recording ([#2004](https://github.com/FAIMS/FAIMS3/issues/2004))

## [1.5.2] - 2026-05-07

### Changes

- feat: improved handling of digest algorithms ([#2071](https://github.com/FAIMS/FAIMS3/pull/2071))
- feat: public templates and visibility controls ([#2070](https://github.com/FAIMS/FAIMS3/pull/2070))
- fix: offset version mismatch banner warning to safe area ([#2069](https://github.com/FAIMS/FAIMS3/pull/2069))
- fix: missing build vars ([#2067](https://github.com/FAIMS/FAIMS3/pull/2067))
- feat: add deflation option to SAML ([#2065](https://github.com/FAIMS/FAIMS3/pull/2065))
- feat: avoid sending full template payload in list endpoints ([#2064](https://github.com/FAIMS/FAIMS3/pull/2064))
- fix: incorrect test default ([#2063](https://github.com/FAIMS/FAIMS3/pull/2063))
- feat: configurable AuthnRequest binding ([#2062](https://github.com/FAIMS/FAIMS3/pull/2062))
- Release v1.5.1 ([#2061](https://github.com/FAIMS/FAIMS3/pull/2061))
- chore: wire FORCE_REMOTE_DELETION and DELETE_ON_DEACTIVATION in app builds ([#2060](https://github.com/FAIMS/FAIMS3/pull/2060))

## [1.5.1] - 2026-05-05

### Changes

- chore: wire FORCE_REMOTE_DELETION and DELETE_ON_DEACTIVATION in app builds ([#2060](https://github.com/FAIMS/FAIMS3/pull/2060))

## [1.5.0] - 2026-05-01

### Changes

- feat: add role descriptions to role selector dropdowns (#2012) ([#2046](https://github.com/FAIMS/FAIMS3/pull/2046))
- Bump nodemailer from 8.0.4 to 8.0.5 ([#2045](https://github.com/FAIMS/FAIMS3/pull/2045))
- feat: overhaul of resource deletion and archiving lifecycle including projects, records, templates and users ([#2044](https://github.com/FAIMS/FAIMS3/pull/2044))
- Fix: don't offer the contains conditions for string values ([#2042](https://github.com/FAIMS/FAIMS3/pull/2042))
- feat: optional templateFunction on field registry for templating ([#2041](https://github.com/FAIMS/FAIMS3/pull/2041))
- Bump vite from 5.4.21 to 7.3.2 ([#2040](https://github.com/FAIMS/FAIMS3/pull/2040))
- Fix: configuration for 'web' title in AWS deployment ([#2039](https://github.com/FAIMS/FAIMS3/pull/2039))
- Bump vite from 7.1.12 to 7.3.2 ([#2038](https://github.com/FAIMS/FAIMS3/pull/2038))
- Fix: Add fieldmark theme option to aws-cdk ([#2035](https://github.com/FAIMS/FAIMS3/pull/2035))
- Bump lodash from 4.17.23 to 4.18.1 ([#2032](https://github.com/FAIMS/FAIMS3/pull/2032))
- Fix: remove publishButtonBehaviour setting ([#2030](https://github.com/FAIMS/FAIMS3/pull/2030))
- Feat: allow Operations Admin to change own team role ([#2029](https://github.com/FAIMS/FAIMS3/pull/2029))
- Fix warnings in web build ([#2025](https://github.com/FAIMS/FAIMS3/pull/2025))
- Bump handlebars from 4.7.7 to 4.7.9 ([#2022](https://github.com/FAIMS/FAIMS3/pull/2022))
- Bump nodemailer from 7.0.11 to 8.0.4 ([#2021](https://github.com/FAIMS/FAIMS3/pull/2021))
- Pull request #2012 (title unavailable — fetch manually)

## [1.4.4] - 2026-04-05

### Changes

- Chore: automate release script ([#2028](https://github.com/FAIMS/FAIMS3/pull/2028))
- Chore: format ([#2026](https://github.com/FAIMS/FAIMS3/pull/2026))
- Chore: migrate lint and format tooling to oxc ([#2008](https://github.com/FAIMS/FAIMS3/pull/2008))
- Feat: data access APIs ([#1999](https://github.com/FAIMS/FAIMS3/pull/1999))
- Feat: multi select improvements ([#2007](https://github.com/FAIMS/FAIMS3/pull/2007))
- Feat: truncate long descriptions in survey and template list tables (… ([#2005](https://github.com/FAIMS/FAIMS3/pull/2005))
- Feat: use pluralize library for proper noun pluralisation (#1870) ([#2001](https://github.com/FAIMS/FAIMS3/pull/2001))
- Fix: ai-lead designer code quality refactor ([#2006](https://github.com/FAIMS/FAIMS3/pull/2006))
- Fix: embed X509 KeyInfo in signed SP metadata for VANguard ([#2031](https://github.com/FAIMS/FAIMS3/pull/2031))
- Fix: stale invites interfere with SSO login ([#2024](https://github.com/FAIMS/FAIMS3/pull/2024))

## [1.4.3] - 2026-3-20

- added zoom to photos in read only view to be tested well in phone ([#1985](https://github.com/FAIMS/FAIMS3/pull/1985))
- build: website static build for docs ([#1971](https://github.com/FAIMS/FAIMS3/pull/1971))
- Default location in maps improvements ([#1980](https://github.com/FAIMS/FAIMS3/pull/1980))
- docs: correct role display names to match UI ([#1969](https://github.com/FAIMS/FAIMS3/pull/1969))
- Don't throw errors when tokens expire ([#1998](https://github.com/FAIMS/FAIMS3/pull/1998))
- feat: adds an additional button click step for email verification ([#1975](https://github.com/FAIMS/FAIMS3/pull/1975))
- feat: adds grace period for login banner ([#1978](https://github.com/FAIMS/FAIMS3/pull/1978))
- feat: auto suggest address search ([#1979](https://github.com/FAIMS/FAIMS3/pull/1979))
- feat: data access APIs ([#1999](https://github.com/FAIMS/FAIMS3/pull/1999))
- feat: easier addition of notebooks from home page ([#1986](https://github.com/FAIMS/FAIMS3/pull/1986))
- feat: improved section validation triggering ([#1977](https://github.com/FAIMS/FAIMS3/pull/1977))
- feat: map overview improvements ([#1989](https://github.com/FAIMS/FAIMS3/pull/1989))
- feat: replace default theme with FAIMS branding and rename old defaul… ([#1963](https://github.com/FAIMS/FAIMS3/pull/1963))
- feat: take photo navigation, race conditions, reliability improvements ([#1976](https://github.com/FAIMS/FAIMS3/pull/1976))
- feat: use pluralize library for proper noun pluralisation (#1870) ([#2001](https://github.com/FAIMS/FAIMS3/pull/2001))
- fix: errant false string output ([#1973](https://github.com/FAIMS/FAIMS3/pull/1973))
- fix: invalidate projects cache when creating survey from template ([#1972](https://github.com/FAIMS/FAIMS3/pull/1972))
- Fix: make sure provisioning config is passed throut in cdk ([#1966](https://github.com/FAIMS/FAIMS3/pull/1966))
- Photos, bulleted list, formatting fixes in richtext editor ([#1990](https://github.com/FAIMS/FAIMS3/pull/1990))
- Provision users on first SSO login ([#1964](https://github.com/FAIMS/FAIMS3/pull/1964))

## [1.4.2] - 2026-3-3

- Add fill option to export docs in swagger ([#1959](https://github.com/FAIMS/FAIMS3/pull/1959))
- Don't check invites on login success ([#1951](https://github.com/FAIMS/FAIMS3/pull/1951))
- Ensure getSelectedServer returns one if configured ([#1958](https://github.com/FAIMS/FAIMS3/pull/1958))
- export MIGRATE_OLD_DATABASES setting in workflows ([#1952](https://github.com/FAIMS/FAIMS3/pull/1952))

## [1.4.1] - 2026-0-0

- Add OPERATIONS_ADMIN global role ([#1894](https://github.com/FAIMS/FAIMS3/pull/1894))
- Allow disabling of local login, no password reset for SSO users ([#1927](https://github.com/FAIMS/FAIMS3/pull/1927))
- bug: convertDataForOutput running excessively - geojson export performance ([#1924](https://github.com/FAIMS/FAIMS3/pull/1924))
- Bump ajv from 8.17.1 to 8.18.0 ([#1941](https://github.com/FAIMS/FAIMS3/pull/1941))
- Bump faraday from 1.10.4 to 1.10.5 in /app/android ([#1932](https://github.com/FAIMS/FAIMS3/pull/1932))
- Bump markdown-it from 14.1.0 to 14.1.1 ([#1934](https://github.com/FAIMS/FAIMS3/pull/1934))
- Bump version to 1.4.1 ([#1950](https://github.com/FAIMS/FAIMS3/pull/1950))
- chore: bump minor release 1.4.0 ([#1921](https://github.com/FAIMS/FAIMS3/pull/1921))
- feat: adds zxcvbn password complexity check ([#1928](https://github.com/FAIMS/FAIMS3/pull/1928))
- feat: all in one exports ([#1917](https://github.com/FAIMS/FAIMS3/pull/1917))
- feat: bugsnag API integration ([#1905](https://github.com/FAIMS/FAIMS3/pull/1905))
- feat: integration for bugsnag into /web ([#1912](https://github.com/FAIMS/FAIMS3/pull/1912))
- feat: logging solution for forms ([#1913](https://github.com/FAIMS/FAIMS3/pull/1913))
- feat: makes hydration caching less aggressive for visible page ([#1895](https://github.com/FAIMS/FAIMS3/pull/1895))
- feat: server version mismatch alerts ([#1920](https://github.com/FAIMS/FAIMS3/pull/1920))
- feat: speech to text fields ([#1893](https://github.com/FAIMS/FAIMS3/pull/1893))
- feat: xml SAML metadata signing ([#1911](https://github.com/FAIMS/FAIMS3/pull/1911))
- Fix bad dev server in web ([#1914](https://github.com/FAIMS/FAIMS3/pull/1914))
- Fix reset-password page ([#1949](https://github.com/FAIMS/FAIMS3/pull/1949))
- Fix some warnings about DOM nesting in dashboard ([#1900](https://github.com/FAIMS/FAIMS3/pull/1900))
- fix: full footer missing variable replacements ([#1896](https://github.com/FAIMS/FAIMS3/pull/1896))
- fix: missing idpPublicKey env variable ([#1906](https://github.com/FAIMS/FAIMS3/pull/1906))
- infra: adds enhanced observability for ECS containers, and allows configuring desired capacity ([#1922](https://github.com/FAIMS/FAIMS3/pull/1922))
- Invites for Global Roles ([#1907](https://github.com/FAIMS/FAIMS3/pull/1907))
- Notebook migrations on API startup ([#1946](https://github.com/FAIMS/FAIMS3/pull/1946))
- UI for selecting a server in a multi-server configuration ([#1943](https://github.com/FAIMS/FAIMS3/pull/1943))
- Update XCode version in IOS workflows ([#1916](https://github.com/FAIMS/FAIMS3/pull/1916))
