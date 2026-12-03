# Changelog

## [2.1.0](https://github.com/andletenkov/decisium/compare/v2.0.0...v2.1.0) (2026-12-03)


### Features

* a passed scenario updates its recordings; --approve writes repairs ([#183](https://github.com/andletenkov/decisium/issues/183)) ([2789ff1](https://github.com/andletenkov/decisium/commit/2789ff18a5e6adbfc1daa855ff7d2587561aab85))


### Bug Fixes

* a Step ends on the action Jev said was its last ([#185](https://github.com/andletenkov/decisium/issues/185)) ([135a455](https://github.com/andletenkov/decisium/commit/135a4552efca7591a676ae53646f4b08c2d4a5b6))
* content and its holder are one pointer target ([#182](https://github.com/andletenkov/decisium/issues/182)) ([fbc4c7b](https://github.com/andletenkov/decisium/commit/fbc4c7b6699d507b75d49cf843db907261ef2845))
* **deps:** require playwright &gt;=1.65 for named AI-snapshot controls ([#177](https://github.com/andletenkov/decisium/issues/177)) ([21c9c50](https://github.com/andletenkov/decisium/commit/21c9c50597af7d8b298406bae021cee4b9241af4))
* re-rendered fields, stale check recordings, element-kind presence ([#175](https://github.com/andletenkov/decisium/issues/175)) ([a0a8789](https://github.com/andletenkov/decisium/commit/a0a8789d45be5ded379bc5c4c5d39bbc644436a7))
* replay bench pairs each replay with a script run in the same round ([#186](https://github.com/andletenkov/decisium/issues/186)) ([15d0e49](https://github.com/andletenkov/decisium/commit/15d0e492eb1da3d6fb267681c7731273b62570ae))
* retry a forced click interrupted before dispatch ([#189](https://github.com/andletenkov/decisium/issues/189)) ([276c277](https://github.com/andletenkov/decisium/commit/276c277e99224713f102f610d7d1ee8ba90b14b4))
* run ID of digits survives an app's lowercasing and slugs ([#181](https://github.com/andletenkov/decisium/issues/181)) ([36792f4](https://github.com/andletenkov/decisium/commit/36792f4b90bb62dd72dc1341fc192c629ee4a346))

## [2.0.0](https://github.com/andletenkov/decisium/compare/v1.0.0...v2.0.0) (2026-12-01)


### ⚠ BREAKING CHANGES

* actions do not judge their own effect ([#149](https://github.com/andletenkov/decisium/issues/149))

### Bug Fixes

* a combobox or textbox reads the value its children show ([#168](https://github.com/andletenkov/decisium/issues/168)) ([#170](https://github.com/andletenkov/decisium/issues/170)) ([777536a](https://github.com/andletenkov/decisium/commit/777536a0df5d3ff3d9131d73b23ac6681947d5c6))
* a quoted label of a check's subject is not its value ([#169](https://github.com/andletenkov/decisium/issues/169)) ([#172](https://github.com/andletenkov/decisium/issues/172)) ([83c360a](https://github.com/andletenkov/decisium/commit/83c360ad3c3f84dfe68bdecbb56ad1b46954198e))
* an action waits for a target not on the page yet ([#154](https://github.com/andletenkov/decisium/issues/154)) ([#165](https://github.com/andletenkov/decisium/issues/165)) ([3c8b666](https://github.com/andletenkov/decisium/commit/3c8b6667ba3f444e525e4c4e5c90d8d469096b63))
* every pointer action moves first and presses at that point ([#152](https://github.com/andletenkov/decisium/issues/152)) ([#162](https://github.com/andletenkov/decisium/issues/162)) ([770e4be](https://github.com/andletenkov/decisium/commit/770e4be9dd82cf4bbdd90bacc25dfc736b3309d5))
* every readable element is a drag/gesture target ([#153](https://github.com/andletenkov/decisium/issues/153)) ([#164](https://github.com/andletenkov/decisium/issues/164)) ([ddc6328](https://github.com/andletenkov/decisium/commit/ddc6328861adb99718eb8851c03af575d3745653))
* press a key the Step states before it ends DONE ([#161](https://github.com/andletenkov/decisium/issues/161)) ([1f2fed6](https://github.com/andletenkov/decisium/commit/1f2fed665fd5341e09a5230c673689908fe52b9f))
* press redrawn controls and controls in frames at the pointer ([#152](https://github.com/andletenkov/decisium/issues/152)) ([#166](https://github.com/andletenkov/decisium/issues/166)) ([42fe89c](https://github.com/andletenkov/decisium/commit/42fe89ccd3d05ce79165e06539b1cce6b5335b60))
* read content that paints nothing as not shown ([#151](https://github.com/andletenkov/decisium/issues/151)) ([#163](https://github.com/andletenkov/decisium/issues/163)) ([e9c75e1](https://github.com/andletenkov/decisium/commit/e9c75e112a30724a0ebac44ef34682afd279f106))
* TYPE into a contenteditable field checks the text it renders ([#167](https://github.com/andletenkov/decisium/issues/167)) ([#171](https://github.com/andletenkov/decisium/issues/171)) ([c03e60e](https://github.com/andletenkov/decisium/commit/c03e60ede8c4e4e4e2040fc99af0744dbc3b58ae))


### Performance Improvements

* TYPE reads its effect in the refocus call ([#173](https://github.com/andletenkov/decisium/issues/173)) ([3fbfa90](https://github.com/andletenkov/decisium/commit/3fbfa90eed9b9354d35ba63febad76b5b5769388))


### Code Refactoring

* actions do not judge their own effect ([#149](https://github.com/andletenkov/decisium/issues/149)) ([d6ec787](https://github.com/andletenkov/decisium/commit/d6ec78767f7855ed23c3c837a87986dbff8aa5b2))

## [1.0.0](https://github.com/andletenkov/decisium/compare/v0.5.4...v1.0.0) (2026-11-28)


### ⚠ BREAKING CHANGES

* --judged judges checks code cannot decide, with verified evidence ([#144](https://github.com/andletenkov/decisium/issues/144))

### Features

* --judged judges checks code cannot decide, with verified evidence ([#144](https://github.com/andletenkov/decisium/issues/144)) ([0c62e49](https://github.com/andletenkov/decisium/commit/0c62e49e48c0167d65d2678dc8f1f719831978ca))
* ask Jev which Scenario Step an action belongs to ([#119](https://github.com/andletenkov/decisium/issues/119)) ([c337e6c](https://github.com/andletenkov/decisium/commit/c337e6ca7a51222453671b1077e300fe879048e6))
* resolve targets object-first and pass the old binding on replay miss ([#138](https://github.com/andletenkov/decisium/issues/138)) ([4cf37fb](https://github.com/andletenkov/decisium/commit/4cf37fb23af6039edb7c7fca183de1af460579a5))


### Bug Fixes

* a column check reads a cell and its header as one column ([#143](https://github.com/andletenkov/decisium/issues/143)) ([8d81099](https://github.com/andletenkov/decisium/commit/8d81099c0f44d4de94e8a4cbd4d415968484f73d))
* an action that closes its own tab is performed, not failed ([#132](https://github.com/andletenkov/decisium/issues/132)) ([b2c6762](https://github.com/andletenkov/decisium/commit/b2c6762b6028eee8da049b45595bfc7dd06351d4))
* an action with no accessibility-tree effect reaches done ([#141](https://github.com/andletenkov/decisium/issues/141)) ([acc225f](https://github.com/andletenkov/decisium/commit/acc225fc281a023116357bf635848b2fd1a43dad))
* preserve replayed assertion subjects ([#140](https://github.com/andletenkov/decisium/issues/140)) ([86d697f](https://github.com/andletenkov/decisium/commit/86d697fe82c208057a50e42de18390ecbf7e47fa))
* settle the page before Jev reads it after a replayed action ([#133](https://github.com/andletenkov/decisium/issues/133)) ([#134](https://github.com/andletenkov/decisium/issues/134)) ([ddf6897](https://github.com/andletenkov/decisium/commit/ddf689796880c586f63794d311f95134832acfb6))
* watch iframes, closed popups, hidden boxes and whole-word anchors ([#130](https://github.com/andletenkov/decisium/issues/130)) ([c7c6508](https://github.com/andletenkov/decisium/commit/c7c6508d51aeff5e5b1a77a8be6b567d9a5f3dcc))

## [0.5.4](https://github.com/andletenkov/decisium/compare/v0.5.3...v0.5.4) (2026-11-24)


### Bug Fixes

* count skipped scenarios apart from failed in summary ([#117](https://github.com/andletenkov/decisium/issues/117)) ([1a8d69a](https://github.com/andletenkov/decisium/commit/1a8d69a133afe17c91e87b0bbe702ad82acf7dd2))
* make browser interaction timeout configurable ([#114](https://github.com/andletenkov/decisium/issues/114)) ([d1dd56d](https://github.com/andletenkov/decisium/commit/d1dd56ded8212258ad66048fd4cc171f44383902))
* report state Step failures as test failures ([#115](https://github.com/andletenkov/decisium/issues/115)) ([fe3c10a](https://github.com/andletenkov/decisium/commit/fe3c10afbd5a7318ddf5774ee8ab35e381980385))

## [0.5.3](https://github.com/andletenkov/decisium/compare/v0.5.2...v0.5.3) (2026-11-17)


### Bug Fixes

* forward failed requests in real runs; decide on all failed requests ([#108](https://github.com/andletenkov/decisium/issues/108)) ([abe8cdc](https://github.com/andletenkov/decisium/commit/abe8cdc46d62fb193e02f6201c05df46c313ecd3))
* report a Step blocked by failed requests as APP_ERROR, not AMBIGUOUS ([#106](https://github.com/andletenkov/decisium/issues/106)) ([18d6e87](https://github.com/andletenkov/decisium/commit/18d6e879de4d44be7c3789295193a970240e089a))

## [0.5.2](https://github.com/andletenkov/decisium/compare/v0.5.1...v0.5.2) (2026-11-13)


### Bug Fixes

* install Chromium before mutation tests ([#99](https://github.com/andletenkov/decisium/issues/99)) ([927aed9](https://github.com/andletenkov/decisium/commit/927aed9abf6e6ffab4cab31d3acf387871d4b523))
* Jev observation and done-judgement fixes from a dense-site corpus ([#97](https://github.com/andletenkov/decisium/issues/97)) ([6319b93](https://github.com/andletenkov/decisium/commit/6319b93f657030577e0ce184fad5a3f5fc84653a))

## [0.5.1](https://github.com/andletenkov/decisium/compare/v0.5.0...v0.5.1) (2026-11-12)


### Bug Fixes

* catch resolution regressions; record checks by structure, not text ([#95](https://github.com/andletenkov/decisium/issues/95)) ([9c60e99](https://github.com/andletenkov/decisium/commit/9c60e9990d49d7c3aac057349501827d08400da8))
* record only the answers a check's verdict read; one area distribution ([#96](https://github.com/andletenkov/decisium/issues/96)) ([219b2a4](https://github.com/andletenkov/decisium/commit/219b2a496c864c554158d0c888e1522446f45a2b))
* treat the cassette as a cache, never a judge ([#93](https://github.com/andletenkov/decisium/issues/93)) ([163b90e](https://github.com/andletenkov/decisium/commit/163b90eff5a8531d261206c48adfb705e50e76f2))

## [0.5.0](https://github.com/andletenkov/decisium/compare/v0.4.1...v0.5.0) (2026-11-10)


### Features

* decide assertions on explicit evidence and uncertainty ([#81](https://github.com/andletenkov/decisium/issues/81)) ([#86](https://github.com/andletenkov/decisium/issues/86)) ([9bbbe52](https://github.com/andletenkov/decisium/commit/9bbbe524a899a0f1b8a5826361562b887033cea7))
* decision provider interface with TypeSafe and OpenRouter ([#84](https://github.com/andletenkov/decisium/issues/84)) ([bb7fd5e](https://github.com/andletenkov/decisium/commit/bb7fd5eb8976f8b9db151be44a13fbae7f77d410))


### Bug Fixes

* absence check no longer passes when Jev sees the text shown ([#80](https://github.com/andletenkov/decisium/issues/80)) ([4af2226](https://github.com/andletenkov/decisium/commit/4af2226ec341341302782e3e92678209e6e5d37c))

## [0.4.1](https://github.com/andletenkov/decisium/compare/v0.4.0...v0.4.1) (2026-11-10)


### Bug Fixes

* a control and the text it only wraps are one answer, not a split ([#75](https://github.com/andletenkov/decisium/issues/75)) ([546928f](https://github.com/andletenkov/decisium/commit/546928f9e3d944e35c5ae56a01a3f1a16fd00226))
* replay pre-0.4.0 cassettes whose near holds a date or time ([#78](https://github.com/andletenkov/decisium/issues/78)) ([928502c](https://github.com/andletenkov/decisium/commit/928502c8d4017796ef19da9bae7188c0bf601ae2))


### Performance Improvements

* fewer browser round trips on replay; run the replay bench in CI ([#76](https://github.com/andletenkov/decisium/issues/76)) ([a918fa5](https://github.com/andletenkov/decisium/commit/a918fa5a071e5f679bc58cb4c220eb4c72e9fe42))

## [0.4.0](https://github.com/andletenkov/decisium/compare/v0.3.1...v0.4.0) (2026-11-09)


### Features

* anchor look-alike targets on the Step's quoted values ([#72](https://github.com/andletenkov/decisium/issues/72)) ([333fbe2](https://github.com/andletenkov/decisium/commit/333fbe26c7a838cebe28c97d6028b9e20efa46d8))


### Bug Fixes

* mask run-dependent values in the text that tells look-alikes apart ([#70](https://github.com/andletenkov/decisium/issues/70)) ([4ccc96d](https://github.com/andletenkov/decisium/commit/4ccc96d52fa54e0bc6ee53d72021da0258aef78d))

## [0.3.1](https://github.com/andletenkov/decisium/compare/v0.3.0...v0.3.1) (2026-11-09)


### Bug Fixes

* replay needs only the target a Turn acts on, not its unchosen candidates ([#67](https://github.com/andletenkov/decisium/issues/67)) ([6648935](https://github.com/andletenkov/decisium/commit/66489353652c3272fb27177f9f12253c448466d0))

## [0.3.0](https://github.com/andletenkov/decisium/compare/v0.2.1...v0.3.0) (2026-11-09)


### Features

* validate Decisium tags in lint and before run ([#59](https://github.com/andletenkov/decisium/issues/59)) ([9e5daae](https://github.com/andletenkov/decisium/commit/9e5daae95de40ee363a51208f9908e4d8ac19dcd))


### Performance Improvements

* faster cassette replay waits and observations ([#60](https://github.com/andletenkov/decisium/issues/60)) ([885d7b4](https://github.com/andletenkov/decisium/commit/885d7b4b02ebf49cd16ba1633ca5c45e22c49f00))

## [0.2.1](https://github.com/andletenkov/decisium/compare/v0.2.0...v0.2.1) (2026-11-06)


### Bug Fixes

* install the tarball's own Chromium in the pack smoke test ([#48](https://github.com/andletenkov/decisium/issues/48)) ([b4cfd05](https://github.com/andletenkov/decisium/commit/b4cfd05719db25359ea985dbd09057642939f53f))

## [0.2.0](https://github.com/andletenkov/decisium/compare/v0.1.5...v0.2.0) (2026-11-06)


### Features

* add unique run IDs for test data ([#44](https://github.com/andletenkov/decisium/issues/44)) ([6dfb8f1](https://github.com/andletenkov/decisium/commit/6dfb8f1a6adc71f0519e17bbb324ee1105037d09))
* declarative state preconditions with [@save](https://github.com/save):storage ([#43](https://github.com/andletenkov/decisium/issues/43)) ([bcd56c7](https://github.com/andletenkov/decisium/commit/bcd56c77391c992369dafa1c55c4baba99c41347))
* pin ambiguous action targets for keyless replay ([#35](https://github.com/andletenkov/decisium/issues/35)) ([2a19eb1](https://github.com/andletenkov/decisium/commit/2a19eb1acf651813fd99afe2a2f62a8d7c2e8e80))
* publish decisium docker image ([#42](https://github.com/andletenkov/decisium/issues/42)) ([4e461ce](https://github.com/andletenkov/decisium/commit/4e461ce18976b74f6decd871ba9b089ca856e35a))
* read Step wording with Jev where the rules read nothing ([#34](https://github.com/andletenkov/decisium/issues/34)) ([65bdeb5](https://github.com/andletenkov/decisium/commit/65bdeb5117f1399eb5bb566e579a9b99f5a43157))


### Bug Fixes

* Jev vetoes an inexact text match the words around it negate ([#33](https://github.com/andletenkov/decisium/issues/33)) ([a614877](https://github.com/andletenkov/decisium/commit/a61487730f2c363f808ae880e55e40004636b174))
* no silent 0/0 scenario runs ([#8](https://github.com/andletenkov/decisium/issues/8)) ([#32](https://github.com/andletenkov/decisium/issues/32)) ([8f921d1](https://github.com/andletenkov/decisium/commit/8f921d1d1bee55193a600cefc7d4c47747753126))
* preserve cassette entries across model upgrades ([#36](https://github.com/andletenkov/decisium/issues/36)) ([33af058](https://github.com/andletenkov/decisium/commit/33af058bdffd642d922c9ad100c4d9877187fbe5))
* resolve extensionless TypeScript imports automatically ([#38](https://github.com/andletenkov/decisium/issues/38)) ([75102de](https://github.com/andletenkov/decisium/commit/75102decb7cf9830ccb910f39e6e7fcaf3dfa362))
* run idle callbacks by a deadline so settle never waits the cap ([#41](https://github.com/andletenkov/decisium/issues/41)) ([f892d47](https://github.com/andletenkov/decisium/commit/f892d47307a19fa938c53a5de0e9b08cb8430848))
* write cassette entries on single lines ([#37](https://github.com/andletenkov/decisium/issues/37)) ([e39a795](https://github.com/andletenkov/decisium/commit/e39a795d3e19ce2095dddc37cf0acc56ae0c2de7))
