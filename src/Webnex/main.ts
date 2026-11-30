/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  DiscoverSectionType,
  type Chapter,
  type ChapterDetails,
  type Cookie,
  type DiscoverSection,
  type DiscoverSectionItem,
  type ExtensionImpl,
  type Form,
  type PagedResults,
  type Request,
  type SearchQuery,
  type SearchResultItem,
  type SortingOption,
  type SourceManga,
} from "@paperback/types";
import * as cheerio from "cheerio";

import { WebnexSearchForm } from "./forms";
import {
  browseUrl,
  CHAPTERS_PER_PAGE,
  DOMAIN,
  homeUrl,
  KINDS,
  pagesUrl,
  POPULAR_PERIODS,
  readUrl,
  ROWS,
  SEEN_LIMIT,
  seriesUrl,
  SORTS,
  type Row,
  type WebnexMetadata,
} from "./models";
import { WebnexInterceptor } from "./network";
import {
  catalogError,
  flightPayload,
  homeSection,
  nameOf,
  parseCards,
  parseChapterRows,
  parseChapterSources,
  parseGenreCloud,
  parsePages,
  parseSeries,
  parseSideList,
  parseTaxonomy,
  relativeDate,
  type Card,
  type ChapterSource,
  type Taxonomy,
} from "./parsers";
import pbconfig from "./pbconfig";
import {
  chapterMode,
  hiddenGroups,
  excludedGenres,
  markOfficial,
  popularPeriod,
  preferredGroups,
  ratedSetting,
  rememberGenres,
  typeSetting,
  visibleSectionIds,
  WebnexSettingsForm,
} from "./settings";

const TAXONOMY_TTL_MS = 24 * 60 * 60 * 1000;
const TAXONOMY_LIMIT = 150;
const CHAPTER_PAGE_BATCH = 4;
// The app asks every discover section at once, so one home page answers them
// all; a minute is long enough to collapse a refresh and short enough that a
// pull-to-refresh still sees new chapters.
const HOME_TTL_MS = 60 * 1000;

// The full list is a few hundred KB, far past what setState accepts.
let taxonomyCache: { at: number; taxonomy: Taxonomy } | undefined;
const homeCache = new Map<string, { at: number; page: Page }>();

type Page = { $: cheerio.CheerioAPI; html: string };

type InfoItem = { symbol: string; text: string };

class WebnexExtension implements ExtensionImpl<typeof pbconfig> {
  private readonly interceptor = new WebnexInterceptor("main");

  async initialise(): Promise<void> {
    this.interceptor.registerInterceptor();
  }

  async getSettingsForm(): Promise<Form> {
    return new WebnexSettingsForm();
  }

  async cloudflareBypassCompleted(_request: Request, _cookies: Cookie[]): Promise<void> {
    // The app's own cookie store keeps the bypass cookies; nothing to hold here.
  }

  private async page(url: string): Promise<Page> {
    const html = await this.markup(url);

    return { $: cheerio.load(html), html };
  }

  private async document(url: string): Promise<cheerio.CheerioAPI> {
    return (await this.page(url)).$;
  }

  private async markup(url: string): Promise<string> {
    const [, buffer] = await Application.scheduleRequest({ url, method: "GET" });

    return Application.arrayBufferToUTF8String(buffer);
  }

  // One request per home URL per refresh, shared by every section reading it.
  private async home(query = ""): Promise<Page> {
    const url = homeUrl(query);
    const cached = homeCache.get(url);

    if (cached && Date.now() - cached.at < HOME_TTL_MS) {
      return cached.page;
    }

    const page = await this.page(url);

    homeCache.set(url, { at: Date.now(), page });

    return page;
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const html = await this.markup(seriesUrl(mangaId));

    return parseSeries(cheerio.load(html), mangaId, html);
  }

  // Fifty rows per page; past the end the site repeats the last page.
  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const mangaId = sourceManga.mangaId;
    const first = await this.page(seriesUrl(mangaId));
    const listing = parseChapterRows(first.$);
    const rows = new Map(listing.rows.map((row) => [row.number, row]));
    const sources = parseChapterSources(flightPayload(first.html));
    const pages = Math.ceil(listing.total / CHAPTERS_PER_PAGE);

    for (let page = 2; page <= pages; page += CHAPTER_PAGE_BATCH) {
      const batch = [];

      for (let offset = 0; offset < CHAPTER_PAGE_BATCH && page + offset <= pages; offset++) {
        batch.push(this.page(seriesUrl(mangaId, page + offset)));
      }

      const before = rows.size;

      for (const next of await Promise.all(batch)) {
        for (const row of parseChapterRows(next.$).rows) {
          if (!rows.has(row.number)) {
            rows.set(row.number, row);
          }
        }

        for (const [number, found] of parseChapterSources(flightPayload(next.html))) {
          if (!sources.has(number)) {
            sources.set(number, found);
          }
        }
      }

      if (rows.size === before) {
        break;
      }
    }

    if (rows.size === 0) {
      throw new Error(`No chapters were listed for ${mangaId}.`);
    }

    const numbers = [...rows.keys()].sort((left, right) => right - left);
    const hidden = hiddenGroups();
    const preferred = preferredGroups();
    const perGroup = chapterMode() === "group";
    const entries: Array<{ number: number; source?: ChapterSource }> = [];

    for (const number of numbers) {
      // A chapter only one group uploaded has no switcher, so its group is
      // named in the row itself rather than in the page's data.
      if (!sources.has(number)) {
        const only = rows.get(number)?.group ?? "";

        if (!only || !hidden.has(only.toLowerCase())) {
          entries.push({ number });
        }

        continue;
      }

      const available = this.visible(sources.get(number)!, hidden, preferred);

      for (const source of perGroup ? available : available.slice(0, 1)) {
        entries.push({ number, source });
      }
    }

    return entries.map((entry, index) => {
      const row = rows.get(entry.number)!;
      const source = entry.source;
      const group = source
        ? this.groupLabel(source.group, source.official)
        : row.group && this.groupLabel(row.group, row.official === true);
      const published = source ? (relativeDate(source.when) ?? row.published) : row.published;

      return {
        chapterId: source?.chapterId ?? row.chapterId,
        sourceManga,
        langCode: "en",
        chapNum: entry.number,
        sortingIndex: entries.length - index,
        ...(row.title ? { title: row.title } : {}),
        ...(group ? { version: group } : {}),
        ...(published ? { publishDate: published } : {}),
        ...(source && source.likes > 0 ? { additionalInfo: { Likes: String(source.likes) } } : {}),
      };
    });
  }

  // A preferred group first, in the order they were listed, then an upload
  // the site has not flagged, then whichever the readers liked most.
  private visible(
    sources: ChapterSource[],
    hidden: Set<string>,
    preferred: string[],
  ): ChapterSource[] {
    const seen = new Set<string>();
    const rank = (source: ChapterSource): number => {
      const index = preferred.indexOf(source.group.toLowerCase());

      return index === -1 ? preferred.length : index;
    };

    return sources
      .filter((source) => {
        const key = source.group.toLowerCase();

        if (hidden.has(key) || seen.has(source.chapterId)) {
          return false;
        }

        seen.add(source.chapterId);

        return true;
      })
      .sort(
        (left, right) =>
          rank(left) - rank(right) ||
          Number(left.degraded) - Number(right.degraded) ||
          right.likes - left.likes ||
          left.group.localeCompare(right.group),
      );
  }

  // The site's own badge beside an official upload, as a mark the app can show.
  private groupLabel(group: string, official: boolean): string {
    return official && markOfficial() ? `✓ ${group}` : group;
  }

  // The pages endpoint only answers a request carrying the reader cookie the
  // chapter page sets, with that chapter page as referer.
  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const chapterId = chapter.chapterId;
    // The reader page sets its cookie from an inline script, and only for
    // what looks like a page navigation.
    const [, page] = await Application.scheduleRequest({
      url: readUrl(chapterId),
      method: "GET",
      headers: {
        accept: "text/html,application/xhtml+xml",
        "sec-fetch-site": "none",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    });
    const cookie = /<script data-wnx-reader>document\.cookie=\["([^"=]+)=([^"]+)"/.exec(
      Application.arrayBufferToUTF8String(page),
    );

    if (!cookie) {
      throw new Error(
        `webnex.cc issued no reader cookie for ${chapterId}; the chapter may be gone.`,
      );
    }

    const [, buffer] = await Application.scheduleRequest({
      url: pagesUrl(chapterId),
      method: "GET",
      // The gate wants the whole same-origin fetch signature once any
      // Sec-Fetch header is present, and the test harness always sends one.
      headers: {
        referer: readUrl(chapterId),
        accept: "application/json",
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty",
      },
      cookies: { [cookie[1]!]: cookie[2]! },
    });
    const { pages, message } = parsePages(Application.arrayBufferToUTF8String(buffer));

    if (pages.length === 0) {
      throw new Error(message ?? `No pages were listed for ${chapterId}.`);
    }

    return { id: chapterId, mangaId: chapter.sourceManga.mangaId, pages };
  }

  async getSortingOptions(): Promise<SortingOption[]> {
    return SORTS.map((sort) => ({ id: sort.id, label: sort.label }));
  }

  // The site hides erotica and 18+ until each rating is ticked explicitly, so
  // every wanted rating is sent, from the setting and the app's adult switch.
  private defaultRated(): string[] {
    return ratedSetting();
  }

  private browseQuery(
    title: string,
    filters: WebnexMetadata,
    sort: string | undefined,
    page: number,
  ): string {
    const params: string[] = [];
    const add = (key: string, value: string | undefined): void => {
      if (value) {
        params.push(`${key}=${encodeURIComponent(value)}`);
      }
    };

    add("q", title);
    // A search names its own types; otherwise the setting narrows the catalog.
    const kinds: string[] =
      filters.kinds && filters.kinds.length > 0 ? filters.kinds : typeSetting();
    kinds.forEach((kind) => add("kind", kind));
    filters.statuses?.forEach((status) => add("status", status));
    filters.demographics?.forEach((demographic) => add("demographic", demographic));
    filters.languages?.forEach((language) => add("language", language));
    (filters.rated && filters.rated.length > 0 ? filters.rated : this.defaultRated()).forEach(
      (rated) => add("rated", rated),
    );

    for (const [key, prefix] of [
      ["genres", "genre"],
      ["tags", "tag"],
    ] as const) {
      for (const [id, mode] of Object.entries(filters[key] ?? {})) {
        add(mode === "excluded" ? `x${prefix}` : prefix, nameOf(id));
      }
    }

    for (const id of excludedGenres()) {
      if (!filters.genres?.[id]) {
        add("xgenre", nameOf(id));
      }
    }

    if (filters.matchAny) {
      add("match", "any");
    }

    add("from", filters.from);
    add("to", filters.to);
    add("chapters", filters.chapters);
    add("author", filters.author);
    add("artist", filters.artist);
    add("studio", filters.studio);

    if (sort && sort !== SORTS[0]!.id) {
      add("sort", sort);
    }

    if (page > 1) {
      add("page", String(page));
    }

    return params.join("&");
  }

  private async browse(query: string): Promise<Card[]> {
    const $ = await this.document(browseUrl(query));
    const failure = catalogError($);

    if (failure) {
      throw new Error(`webnex.cc could not list the catalog: ${failure}`);
    }

    return parseCards($, $("section.browse"));
  }

  async getSearchResults(
    query: SearchQuery<WebnexMetadata>,
    metadata: WebnexMetadata | undefined,
    sortingOption: SortingOption | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    if (metadata?.completed) {
      return { items: [] };
    }

    const page = metadata?.page ?? 1;
    const filters = { ...(query.metadata as WebnexMetadata | undefined), ...metadata };
    const found = await this.browse(
      this.browseQuery((query.title ?? "").trim(), filters, sortingOption?.id, page),
    );

    return this.paged(this.described(found), page, filters);
  }

  // The filter panel loads its lists through a Next.js server action whose id
  // changes with every site build, so the id is read from the page's scripts.
  private async taxonomyAction(): Promise<string> {
    const html = await this.markup(browseUrl());

    for (const path of new Set(html.match(/\/_next\/static\/chunks\/[^"']+\.js/g) ?? [])) {
      const id = /"([0-9a-f]{40,})",[^()]*"loadTaxonomy"/.exec(
        await this.markup(`${DOMAIN}${path}`),
      )?.[1];

      if (id) {
        Application.setState(id, "taxonomyAction");

        return id;
      }
    }

    throw new Error("webnex.cc no longer ships its genre list action.");
  }

  private async loadTaxonomy(action: string): Promise<Taxonomy | undefined> {
    const [response, buffer] = await Application.scheduleRequest({
      url: browseUrl(),
      method: "POST",
      headers: {
        "next-action": action,
        accept: "text/x-component",
        "content-type": "text/plain;charset=UTF-8",
      },
      body: "[]",
    });

    // A retired id answers 409 "Server Action unavailable".
    return response.status === 200
      ? parseTaxonomy(Application.arrayBufferToUTF8String(buffer), TAXONOMY_LIMIT)
      : undefined;
  }

  private async taxonomy(): Promise<Taxonomy | undefined> {
    if (taxonomyCache && Date.now() - taxonomyCache.at < TAXONOMY_TTL_MS) {
      return taxonomyCache.taxonomy;
    }

    try {
      const saved = Application.getState("taxonomyAction") as string | undefined;
      const taxonomy =
        (saved ? await this.loadTaxonomy(saved) : undefined) ??
        (await this.loadTaxonomy(await this.taxonomyAction()));

      if (!taxonomy) {
        return taxonomyCache?.taxonomy;
      }

      taxonomyCache = { at: Date.now(), taxonomy };
      rememberGenres(taxonomy.genres.map((genre) => genre.id));

      return taxonomy;
    } catch {
      return taxonomyCache?.taxonomy;
    }
  }

  async getAdvancedSearchForm(query: SearchQuery<WebnexMetadata>): Promise<WebnexSearchForm> {
    return new WebnexSearchForm(
      query.metadata as WebnexMetadata | undefined,
      await this.taxonomy(),
      this.defaultRated(),
    );
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    const period = POPULAR_PERIODS.find((entry) => entry.id === popularPeriod());
    const visible = visibleSectionIds();

    return ROWS.filter((row) => visible.has(row.id)).map((row) => ({
      id: row.id,
      title: row.title,
      type: row.type,
      // The shelf's window has no control of its own, so it is named here.
      ...(row.id === "popular" && period ? { subtitle: period.title } : {}),
      ...(row.subtitle ? { subtitle: row.subtitle } : {}),
    }));
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: WebnexMetadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    if (metadata?.completed) {
      return { items: [] };
    }

    const row = ROWS.find((entry) => entry.id === section.id);

    if (!row) {
      throw new Error(`Invalid sectionId provided: ${section.id}`);
    }

    const page = metadata?.page ?? 1;

    if (row.source.kind === "chips") {
      return {
        items: KINDS.map((kind) => ({
          type: "genresCarouselItem" as const,
          name: kind.title,
          searchQuery: { title: "", metadata: { kinds: [kind.id] } },
        })),
        metadata: { completed: true },
      };
    }

    if (row.source.kind === "browse") {
      const query = [
        row.source.query,
        this.defaultRated()
          .map((rated) => `rated=${rated}`)
          .join("&"),
        page > 1 ? `page=${page}` : "",
      ]
        .filter(Boolean)
        .join("&");
      const results = this.paged(await this.browse(query), page, metadata);

      return {
        items: results.items.map((item) => this.item(row, item as Card)),
        metadata: results.metadata,
      };
    }

    if (row.source.kind === "side") {
      const cards = parseSideList((await this.home()).$, row.source.tab);

      return {
        items: cards.map((card) => this.item(row, card)),
        metadata: { completed: true },
      };
    }

    if (row.type === DiscoverSectionType.genres) {
      return {
        items: parseGenreCloud((await this.home()).$).map((genre) => ({
          type: "genresCarouselItem" as const,
          name: genre.title,
          searchQuery: { title: "", metadata: { genres: { [genre.id]: "included" } } },
        })),
        metadata: { completed: true },
      };
    }

    // Only the latest grid pages; the other home rails are one shelf each.
    const paged = row.id === "latest";
    const period = POPULAR_PERIODS.find((entry) => entry.id === popularPeriod());
    const query =
      paged && page > 1 ? `latest=${page}` : row.id === "popular" ? (period?.query ?? "") : "";
    const { $ } = await this.home(query);
    const cards = parseCards($, homeSection($, row.source.heading, row.source.match));

    if (!paged) {
      return { items: cards.map((item) => this.item(row, item)), metadata: { completed: true } };
    }

    const results = this.paged(cards, page, metadata);

    return {
      items: results.items.map((item) => this.item(row, item as Card)),
      metadata: results.metadata,
    };
  }

  // "Ch. 86 • Manhwa" wherever the listing names both; a home shelf prints a
  // reader count instead of a chapter, so that is what its cards show.
  private subtitleOf(card: Card): string {
    const chapter = card.chapterLabel?.replace(/^ch\.?\s*/i, "Ch. ");

    return [chapter, card.kind ?? card.note].filter(Boolean).join(" • ");
  }

  private described(cards: Card[]): Card[] {
    return cards.map((card) => {
      const subtitle = this.subtitleOf(card);

      return subtitle ? { ...card, subtitle } : card;
    });
  }

  // Two at most, which is all the carousel takes, and each with the symbol
  // that belongs to it rather than a run-on line above the title.
  private infoItems(card: Card): [InfoItem] | [InfoItem, InfoItem] | undefined {
    const items: InfoItem[] = [];

    if (card.rank) {
      items.push({ symbol: "chart.line.uptrend.xyaxis", text: `#${card.rank}` });
    }

    if (card.chapterLabel) {
      items.push({ symbol: "book.closed", text: card.chapterLabel.replace(/^ch\.?\s*/i, "Ch. ") });
    }

    if (items.length < 2 && card.kind) {
      items.push({ symbol: "rectangle.stack", text: card.kind });
    }

    if (items.length < 2 && card.note) {
      items.push({ symbol: "person.2", text: card.note });
    }

    if (items.length < 2 && card.when) {
      items.push({ symbol: "clock", text: card.when });
    }

    if (items.length === 0) {
      return undefined;
    }

    return items.length === 1 ? [items[0]!] : [items[0]!, items[1]!];
  }

  private item(row: Row, card: Card): DiscoverSectionItem {
    const base = { mangaId: card.mangaId, imageUrl: card.imageUrl, title: card.title };
    const subtitle = this.subtitleOf(card);

    switch (row.type) {
      case DiscoverSectionType.featured: {
        const infoItems = this.infoItems(card);

        return {
          type: "featuredCarouselItem",
          ...base,
          ...(infoItems ? { infoItems } : {}),
        };
      }
      case DiscoverSectionType.prominentCarousel:
        return {
          type: "prominentCarouselItem",
          ...base,
          ...(subtitle ? { subtitle } : {}),
        };
      case DiscoverSectionType.chapterUpdates: {
        const published = card.publishDate ?? (card.when ? relativeDate(card.when) : undefined);

        return {
          type: "chapterUpdatesCarouselItem",
          ...base,
          chapterId: card.chapterId ?? "",
          ...(subtitle ? { subtitle } : {}),
          ...(published ? { publishDate: published } : {}),
        };
      }
      default:
        return {
          type: "simpleCarouselItem",
          ...base,
          ...(subtitle ? { subtitle } : {}),
        };
    }
  }

  // Past the last page the site serves the last one again, so an all-seen
  // page ends the row.
  private paged(
    found: Card[],
    page: number,
    metadata: WebnexMetadata | undefined,
  ): PagedResults<SearchResultItem> {
    const seen = new Set(metadata?.seen ?? []);
    const fresh = found.filter((item) => !seen.has(item.mangaId));

    if (fresh.length === 0) {
      return { items: [], metadata: { completed: true } };
    }

    for (const item of found) {
      seen.add(item.mangaId);
    }

    return {
      items: fresh,
      metadata: { ...metadata, page: page + 1, seen: [...seen].slice(-SEEN_LIMIT) },
    };
  }
}

export const Webnex = new WebnexExtension();

export { DOMAIN };
