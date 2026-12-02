# Site queue (from the 90-site list, 2026-11-10)

Fingerprints came from curl plus Camoufox for anything Cloudflare-gated or
client-rendered. Each line is the live engine, not a guess from the site name.

## Done (live-tested)

DanmeiNovel, ManhuaHot, SleepyTranslations, KSGroupScans, YakshaComics, S2Read,
Tritinia (Madara) · EvaScans, MadaraScans, AthreaScans (Themesia/mangareader) ·
LazyGirlTranslations, PandaTranslations, NoodleBrainSquad (src/lightnovel) ·
ErisScans, WriterScans, GrimScans, KewnScans, MistScans (src/meowing) ·
NyxScans, KenComics (src/vcomics) · DesireScans (src/kero) · KeroScans (own) ·
RitharScans, ArtLapsa, KitsuneDawn (src/lwcomics) ·
AquaReader, ArenaScans, LinkManga (Madara with custom skins) ·
MangaMikan, ReadManhwas (src/mangaberri) · RenaScans, FroPi, NuviaToon, ManhwaH, ReadNovel

## Queue

### Madara

- manhuarmtl.com — textbook Madara (`/manga/<slug>/`, ajax chapters); Cloudflare-gated, so local tests need the bypass.

Notes from the three custom skins now done: aquareader keeps stock Madara markup
on `?s=` but aqua cards everywhere else, so its parser reads both; arenascans
serves `a.acard` listings and an `h*`-prefixed hero block but an untouched
chapter ajax route; linkmanga's WAF 403s every query string, so its listing is
`/manga/page/N/`, genres browse as `/manga-genre/<slug>/page/N/`, the reader
must not get `?style=list`, and title search goes through the
`wp-manga-search-manga` POST because `/search/<query>/` now answers "Access
Denied" with a 200.

### Themesia

- katreadingcafe.com — `themesia` + `/series/<slug>/`, novels; Cloudflare-gated. Try src/lightnovel first, fall back to mangastream.

### "meowing" engine — base built as src/meowing, one child left

- asmotoon.com — same vendor, newer JS-rendered build: chapters come from `loadChaptersList()`, series uid in `div#chapters-list[data-series-uid]`, root-level `/<slug>` series URLs, so it needs its own getChapters against that loader
- Base notes: `/series/` ships the whole catalogue in one response (search and filters run locally off it), cards carry `alt`/`title`/`tags`/`data-type`/`data-status`, chapter anchors carry `title`/`d` (date)/`c` (coin cost, >1 = locked), pages are `img.myImage[uid]` under `#pages` resolved to `cdn.meowing.org/uploads/<uid>`, and a bare "start reading" anchor duplicates chapter 1 without attributes

### vcomics — done as src/vcomics

Both sites are driven by a public JSON API on `api.<host>`, so the Astro markup
is never parsed: `/api/query` (page, perPage, view=archive, orderBy of
lastChapterAddedAt|createdAt|views|averageRating, searchTerm, genreIds
comma-joined, seriesType, seriesStatus), `/api/genres`, `/api/post?postId=`,
`/api/chapters?postId=` (complete list, no paging) and `/api/chapter?chapterId=`
(images, or `content` for novels, plus the lock flags). Media urls come back
with a doubled slash after the host.

### Laravel / Livewire

- done as src/lwcomics (ritharscans, artlapsa, kitsunedawn): one Laravel/Livewire platform. Browsing only exists as the `pages::search` component, so listings come from `POST /livewire/update` with the page's csrf token, the component snapshot and the session cookies — which must be tracked by the extension's own interceptor, since the shared cookie store drops them and the site then answers "Your session expired". Paging is a `gotoPage` call, not a property update. Details come from the `ComicSeries` JSON-LD node, chapters from `a[href*="/read/"][title^="Chapter"]`, and pages from page one's own url as a template plus `pageCount` out of the reader snapshot (some sites add a `/revisions/<id>/` folder in that path).
- skydemonorder.com — Livewire, and the only one of this group that stays Cloudflare-gated: /projects renders in Camoufox but under a 403 interstitial with no project links, and it is not the `pages::search` platform src/lwcomics drives. Local tests cannot pass its challenge, so anything written for it can only be verified on device.
- storyseedling.com — **parked, needs a decoder.** Browsing and the chapter list are easy: `POST /ajax` form-urlencoded with `action=fetch_browse` (`search`, `status` of any|ongoing|completed|hiatus|dropped|cancelled, `orderBy` of recent|latest|random, `curpage`, `includeGenres[]=<numeric id>`, plus `post=<token>` scraped from `x-data="browse('<token>')"`), and `action=series_toc` with `id=<seriesId>` and that page's own token returns every chapter with is_locked, price and date. The chapter text is the problem: it renders as Kangxi-radical glyphs (U+2Fxx) under a substitution font, interleaved with ~1500 decoy spans whose `cls<hash><timestamp>` classes are hidden by a per-request stylesheet. Finishing it means fetching that stylesheet to drop the hidden spans and deriving the glyph map, which is its own project.

### "mangaberri" engine — done as src/mangaberri

Shape: `/manga?page=N`, `/latest`, `/ongoing`, `/completed`, `/genre/<slug>`,
`/search?q=`, series at `/title/<slug>`, reader at `/read/<id>`, pages at
`/mangas/<chapterId>/pNNNN_<hash>.webp`. Chapter rows are
`a[data-chapter-row][data-chapter-id][data-created-at]`. The two skins place the
cover inside the series link on some rails and beside it on others, and a reader
page also carries other chapters' covers — both handled in the parser. The
earlier "origin stalls under curl" note was transient; plain curl works.

### Next.js / RSC

- done as src/kero, now DesireScans only (keroscans.net left Next.js — see below): `/series?page=&q=&sort=latest|popular|newest&type=&status=&genre=a,b` (genre is comma-joined AND; repeating the key is ignored), details and chapters from the `"series"` record on `/series/comic/<slug>`, pages from `/series/comic/<slug>/chapter/<n>`. Read the RSC payload by JSON-parsing each `self.__next_f.push([1,"..."])` literal — unescaping the html by hand corrupts any string containing a quote. Page objects carry isEncrypted/hasFragments/hasStrips flags, which this refuses loudly rather than guessing at.
- philiascans.org — `/series/<slug>`, reader `/read/<opaque-token>?lang=en`. The flight payload holds no chapter list and the app calls `/api/v1/internal/bot-verify`, so expect a gate in front of the data; fingerprint that endpoint before writing anything.
- manhuatop.org — `/series/?sort=`, `/manhua/<slug>/chapter-<n>`, `/api/auth/session`; Cloudflare-gated
- oriyami.com — `/manga|/manhwa|/manhua/<slug>`, chapters in the flight payload, `/library?q=`
- komix.to — **done, and not in this repo.** It is built as Komix in the private comix-extension repo and released with Comix, because it is the same owner's catalogue (its rows even carry `rating_seed_comix_avg`). The `enc` on a page record is not encryption at all, it is the token for `/api/images?t=<enc>`; only `descriptionEnc` is encrypted, with AES-256-GCM under a key its own chunk derives from a constant string, so there is nothing to rotate. Install page: https://paperback.samipmainali.dev/cx
- schalescans.com — **check before building**: its chapter records carry `mangadex_id` and `primary_url: https://mangadex.org/chapter/<uuid>`, so the site is largely an index over MangaDex rather than its own library. Worth deciding whether it adds anything over the MangaDex source.
- lunarx.to — Next.js shell over `api.lunarx.to` (`/api/...`)
- hangulplanet.com — `/novel/<slug>`, `?cpage=` chapter paging
- teanovel.com — `/novel/<slug>/<n>`, chapter list behind a dialog
- woopread.com — `/series/<slug>`, `/search?q=`
- lotusscribe.com — `/novel/<slug>/<id>-<title>`, homepage is the full index
- wetriedtls.com — `/series/<slug>`, chapter list client-rendered, `api.wetriedtls.com`
- readnovel.eu — done. The same pages-router app also answers on wuxiaworld.eu and wuxia.click (its payload names the site), so those two need no extension of their own. Data is all in `__NEXT_DATA__`: `/browse?page=&genre=&status=&sort=` (sort of popular|views|latest|new|rating|chapters), title search only at `/search/<query>`, the table of contents a hundred at a time via `?page=`, chapter text as a `paragraphs` array, covers at `cdn.wuxiaworld.eu/<coverKey>-240.webp` with some novels carrying no cover at all.

### JSON APIs

- namicomi.com — `api.namicomi.com`, MangaDex-shaped
- comick.live — `/api/chapters/latest`, `/api/widget/data` (Comick clone, not comick.io)
- manga.uno — `/api/home`, `/api/genres`, SPA routes `/m/<slug>`
- justmanga.cc — `core.justmanga.cc`, AniList ids; route unconfirmed
- wuxiaworld.com — `/api/novels/search`, `/novels` is SSR
- botitranslation.com — `api.mystorywave.com` (StoryWave platform)
- cherrymist.cafe — `/api/public/*`, `/api/settings/*`
- kaliscans.org — bespoke multi-tenant PHP, `/api/manga/search` returns an HTML fragment
- kmanga.kodansha.com — official Kodansha; catalog and episode lists are public, the viewer is ticket-gated, so metadata only

### WordPress one-offs

- mangack.com — theme "Ifenzi", `/manga/<slug>`, `/chapter/<slug>-chapter-<n>`
- mangadrama.com — theme "init-manga", no Madara ajax
- freemanhwa.net — hardened asset paths, root-level series slugs
- asianovel.net — Fictioneer theme, `/chapter/chapter-<id>`, wp-json; Cloudflare-gated
- secondlifetranslations.com — OceanWP + `novel` CPT, chapters under a per-novel abbreviation
- dragonholictranslations.com — theme "lumina" + Alpine, `/wp-json/wp/v2/series/<id>`
- velicresrealm.com — GeneratePress + `novel`/`chapter` CPTs, REST available
- witchculttranslation.com — single work (Re:Zero), per-arc TOC pages
- ninetysevenkoi.wordpress.com — WordPress.com, hand-built TOC pages per series

### Other engines

- reader.deathtollscans.net — FoOlSlide 0.8.19, `/read/<slug>/en/<vol>/<ch>/`, POST search
- bato1.com — Batoto clone; series page showed only 20 of 475+ chapters, check completeness first
- qtoon.org — Laravel + Nuxt shell, `/manhwa/<id>/<slug>`, reader `/read/<id>`
- readmanga.cc — Laravel, `/manga/<slug>`, `/read/<slug>/chapter-<n>`
- mangayi.com — Nuxt SSR, `/read/<slug>/chapter/<n>`
- kuramanga.com — Astro, root-level `/<slug>/chapter-<n>`
- nexcomic.com — custom SSR, `/series/<slug>/chapter-<n>`
- manhuabuddy.com — custom, `/manhwa/<slug>`, `/search?s=`
- timelesstoons.org — htmx, `/chapter/<seriesHex>-<chapterHex>` (no chapter numbers in URLs)
- nineheavens.org — custom, `/novels/<slug>`, `?tab=chapters&page=`, coin paywall
- novelping.com — Node/Express, `/book/<slug>/chapter-<n>`
- puretl.com — Squarespace, `/<slug>/c<n>`, some novels paid
- baka-tsuki.org — MediaWiki at `/project/`, api.php available
- kaizenscan.com — renders behind Cloudflare, engine not identified yet
- lunatoons.net — same

## Not buildable

- comickfan.com — Cloudflare 522, origin down
- hadesscans.com — WP maintenance plugin, no content served

## Skipped as abandoned

- decadencescans.blogspot.com — last post 2014, release posts were DDL links
- nuxscans.blogspot.com — last post 2021

## Discover layout sweep (audited 2026-11-30, mostly not started)

Three rules from the owner: the featured slot should hold popular/trending/
featured titles with latest updates in a plain row below; sections should match
the site's own sections; and a featured card's facts belong **below** the title
as `infoItems` with a symbol each, never crammed above it in `supertitle`.
`FeaturedCarouselItem.infoItems` is typed `[InfoItem] | [InfoItem, InfoItem]`,
so two is a hard ceiling — cap genres at two and let the type enforce it.

**Done:** Webnex · MangaMikan (spotlight meta split into `92 ch` + two genres)
· KeroScans (rebuilt off the new markup: Featured hero, Popular today, then
Latest updates as dated chapter rows; 17/17 live)
· vcomics = NyxScans, KenComics (Most Viewed featured, Latest below; layout
change is NOT live-verified, see the API note below).

**R1 — a latest feed is sitting in the featured slot.** 7 engines, 13 sites:
FroPi (1), kero (1, DesireScans — KeroScans left the engine and is done),
ManhwaH (1), meowing (4), lightnovel (3), AthreaScans (1), LinkManga (1). Most of these pick the featured row by position
(`index === 0 ? DiscoverSectionType.featured : ...`), so grepping for a title
next to the enum misses them — grep the positional pattern instead, then read
the first entry of the rails array.

**R1b — the featured slot holds something odd.** Foxaholic shows "Completed",
lwcomics and NuviaToon show "Ongoing", LGBToon shows "Manga", RenaScans shows
"All Series", and mangaberri puts a _genres chip row_ in the featured slot,
which cannot render as a carousel at all. ~6 engines.

**R3 — featured carousel sets no `infoItems`.** 46 sources. Of those, 26 put a
line above the title via `supertitle`: AquaReader, ArenaScans, BaeToon,
DivineDaoLibrary, Elftoon, ExiledRebels, Foxaholic, Hentai2read, HiperDex,
KnoxT, LGBToon, LagoonScans, MangaFox, MangaHub, ManhwaToon, SanaScans,
ScribbleHub, SoraRaw, Toonz, WebtoonClub, XNovel, lightnovel, lwcomics,
manga3asq, siren. Not a blind sed: each needs a judgement about which two facts
matter and which SF Symbol fits (Toonz already has `★ rating`, MangaHub has a
chapter number, siren composes a subtitle).

**Nyx Scans / KenComics API, unresolved.** `api.nyxscans.com` answers 307 to
its own URL in a loop for every `orderBy`, and `api.kencomics.com` does not
resolve. Both predate the layout change and were seen only from one machine, so
this is not a verdict — check it in the app before concluding anything.

**Not possible:** a selectable chip row that swaps the carousel beneath it
inside one section. `DiscoverSection` is `{id, title, subtitle, type}` through
@paperback/types alpha.95, and the only chip renderer is the genres type, whose
items must each be a `searchQuery`. See the `paperback-0-9-discover-has-no-chips`
note.

### Server-rendered rebuilds (ex-Next.js)

- **keroscans.net left Next.js on or before 2026-12-01** for a server-rendered
  Laravel app (Vite `/build/assets`, Alpine `x-data`, `ks-` classes, XSRF-TOKEN
  and `keroscans-session` cookies). There is no `self.__next_f` any more, so the
  old src/kero parser threw "No flight payload on the page" on every call.
  Rebuilt as its own source in `src/KeroScans` (3.0.0). Series and chapter urls
  kept their shape (`/series/comic/<slug>`, `.../chapter/<number>`), so library
  entries survived. **DesireScans is still on the old Next.js stack**, so
  src/kero stays as it is and now serves that one site.
  - listings: `/series?page=&q(ignored)&sort=latest|added|popular|title_asc|title_desc|year`
    plus `type`, `status`, `demographic`, `format`, `rating`, `year` and the
    repeated keys `genre[]` / `tag[]`. 24 cards a page; the count sits in
    `p[aria-live=polite]` as "120 series · page 1 of 5".
  - **multi-value filters must repeat an encoded `genre%5B%5D=`**: a bare
    repeated `genre=` keeps only the last value, and comma-joining 404s.
  - title search is a different route: `/search?q=` (24 a page, takes the same
    filters, needs a `q`, and matches fuzzily — a nonsense query still returns
    a loose match). `q=` on `/series` is silently ignored.
  - `/ranking?metric=&period=daily|weekly|monthly|all_time&type=` is a podium of
    three plus `ol.ks-ranklist`, 50 entries, never paged.
  - `/latest-updates?page=N` is 12 cards a page with per-card chapter rows and
    exact `time[datetime]`. It prints no counter and links its next page as
    `/?page=N+1#latest-updates`, so the highest `page=` on the page is the only
    paging signal; the link is gone on the last page.
  - series page: a `ComicSeries` JSON-LD block (name, alternateName, image,
    genre, author, illustrator), type and status as `.ks-badge`, chapters as
    `li[data-access] > a.ks-chapter[data-chapter-number]`, ten a page via
    `?page=N&partial=chapters` (404 past the end, so page off `data-total`).
  - `data-access="paid"` chapters cost coins, and their reader page answers 200
    with `pages: 0` and no images.
  - reader: `ol[data-pages] li.ks-page img` — plain webp, no referer, no token.

## Blocked at the site, not in the extension

- **hiperdex.tv** (2026-12-03) — the app and its tRPC API are healthy: search,
  series, chapter lists and `reader.chapterPages` all answer, and the baked
  `x-cfg-auth` token is still the one the site sends. Both media hosts,
  `cloud-7.r2d2storage.com` (covers) and `i1.r2d2storage.com` (pages), answer
  **Cloudflare 1020 "Sorry, you have been blocked"** to everything — the site's
  own reader in a normal browser fired 203 image requests and loaded none, and
  an unrelated host in Europe gets the same 403, so it is not an IP block.
  `i2`/`i3` do not resolve and there is no second CDN; hiperdex.com/.net/.me are
  the same app, not mirrors with other media. Nothing to fix here until the site
  lifts it. A 1020 is **not** a solvable challenge, so the interceptor now
  reports it as a plain refusal instead of asking for a bypass that can never
  finish.
