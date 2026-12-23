/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  ContentRating,
  CookieStorageInterceptor,
  DiscoverSectionType,
  type Chapter,
  type ChapterDetails,
  type Cookie,
  type DiscoverSection,
  type DiscoverSectionItem,
  type ExtensionImpl,
  type Metadata,
  type PagedResults,
  type Request,
  type SearchQuery,
  type SearchResultItem,
  type SortingOption,
  type SourceManga,
  type Tag,
  type TagSection,
} from "@paperback/types";

import { ToonTopSearchForm } from "./forms";
import {
  DEFAULT_SORT,
  HOME_SECTIONS,
  RANKED_SECTIONS,
  SORTING_OPTIONS,
  type ToonTopChapter,
  type ToonTopChapterFeed,
  type ToonTopFeedItem,
  type ToonTopItem,
  type ToonTopPagination,
  type ToonTopRef,
  type ToonTopSearchMetadata,
  type ToonTopStats,
} from "./models";
import { ToonTopInterceptor } from "./network";
import type pbconfigType from "./pbconfig";

const DOMAIN = "https://toontop.io";

// The series page embeds only the newest 50 chapters; the site's own reader
// reads the whole list from here.
const API_DOMAIN = "https://api.toontop.io";

class ToonTopExtension implements ExtensionImpl<typeof pbconfigType> {
  private readonly cookieStorage = new CookieStorageInterceptor({ storage: "stateManager" });

  private readonly interceptor = new ToonTopInterceptor("main", DOMAIN);

  /** Next.js embeds a build id in its data routes; it changes on every deploy. */
  private buildId?: string;

  private genreCache?: ToonTopRef[];

  private pool?: { at: number; items: ToonTopItem[] };

  async initialise(): Promise<void> {
    this.cookieStorage.registerInterceptor();
    this.interceptor.registerInterceptor();
  }

  private async getText(url: string): Promise<string> {
    const [, buffer] = await Application.scheduleRequest({ url, method: "GET" });
    return Application.arrayBufferToUTF8String(buffer);
  }

  private async getBuildId(force = false): Promise<string> {
    if (this.buildId && !force) {
      return this.buildId;
    }

    const html = await this.getText(`${DOMAIN}/home`);
    const buildId = /"buildId":"([^"]+)"/.exec(html)?.[1];
    if (!buildId) {
      throw new Error("Unable to resolve the site build id");
    }

    this.buildId = buildId;
    return buildId;
  }

  // A stale build id yields a 404, so resolve it again once before giving up.
  private async getPageProps<T>(path: string, query = ""): Promise<T> {
    for (const force of [false, true]) {
      const buildId = await this.getBuildId(force);
      try {
        const url = `${DOMAIN}/_next/data/${buildId}`;
        const body = await this.getText(`${url}/${path}${query}`);
        const props = (JSON.parse(body) as { pageProps: T & { __N_REDIRECT?: string } }).pageProps;
        if (!props.__N_REDIRECT) {
          return props;
        }

        // Titles live at /titles/<id>-<slug> now; the bare slug answers with where to go.
        const moved = await this.getText(`${url}${props.__N_REDIRECT}.json`);
        return (JSON.parse(moved) as { pageProps: T }).pageProps;
      } catch (error) {
        if (force) {
          throw error;
        }
      }
    }

    throw new Error(`Unable to load ${path}`);
  }

  // Only the `latest` rows carry real day/week view counts; the precomputed
  // home rails report zero for both and are folded in just to widen coverage.
  private async getRankingPool(): Promise<ToonTopItem[]> {
    const cached = this.pool;
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
      return cached.items;
    }

    const items: ToonTopItem[] = [];
    const seen = new Set<string>();
    const absorb = (rows: ToonTopItem[] | undefined): void => {
      for (const row of rows ?? []) {
        if (row?.slug && !seen.has(row.slug)) {
          seen.add(row.slug);
          items.push(row);
        }
      }
    };

    for (const page of [1, 2, 3, 4, 5, 6]) {
      try {
        const listing = await this.getPageProps<{ items?: ToonTopItem[] }>(
          "latest.json",
          `?page=${page}`,
        );
        absorb(listing.items);
      } catch {
        // A missing page just means a smaller pool; the rails still work.
      }
    }

    try {
      const home = await this.getHomeRails();
      for (const section of HOME_SECTIONS) {
        absorb(home[section.feed]);
      }
    } catch {
      // Optional widening only.
    }

    this.pool = { at: Date.now(), items };
    return items;
  }

  // The site loads these rails from its API after the page, so the page props lack them.
  private async getHomeRails(): Promise<Record<string, ToonTopItem[]>> {
    const sections = HOME_SECTIONS.map((section) => section.feed).filter(Boolean);
    const body = await this.getText(`${API_DOMAIN}/titles/home?sections=${sections.join(",")}`);
    const data = (JSON.parse(body) as { data?: Record<string, ToonTopFeedItem[]> }).data ?? {};
    return Object.fromEntries(
      Object.entries(data).map(([key, rows]) => [key, rows.map((row) => fromFeed(row))]),
    );
  }

  private toSearchResult(item: ToonTopItem): SearchResultItem {
    const subtitle = [item.displayChapters, item.displayUpdated].filter(Boolean).join(" · ");

    return {
      mangaId: item.slug,
      title: item.name,
      imageUrl: item.cover ?? "",
      contentRating: item.isAdult ? ContentRating.ADULT : ContentRating.MATURE,
      ...(subtitle ? { subtitle } : {}),
    };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const props = await this.getPageProps<{ initialManga: ToonTopItem }>(`${mangaId}.json`);
    const manga = props.initialManga;

    const tagGroups: TagSection[] = [];
    const asTags = (refs: ToonTopRef[] | undefined): Tag[] =>
      (refs ?? []).map((ref) => ({ id: ref.slug, title: ref.name }));
    if (manga.genres?.length) {
      tagGroups.push({ id: "genres", title: "Genres", tags: asTags(manga.genres) });
    }
    if (manga.tags?.length) {
      tagGroups.push({ id: "tags", title: "Tags", tags: asTags(manga.tags) });
    }

    const additionalInfo: Record<string, string> = {};
    if (manga.displayChapters) additionalInfo["Chapters"] = manga.displayChapters;
    if (manga.displayViews) additionalInfo["Views"] = manga.displayViews;
    if (manga.displayUpdated) additionalInfo["Updated"] = manga.displayUpdated;
    if (manga.isRaw) additionalInfo["Raw"] = "Yes";
    if (manga.isMtl) additionalInfo["Machine translated"] = "Yes";

    // `altNames` holds `{ name, language }` objects; `secondaryTitles` is a
    // plain string array and the app rejects anything else.
    const secondaryTitles: string[] = [];
    for (const alt of manga.altNames ?? []) {
      const name = typeof alt === "string" ? alt : alt?.name;
      if (name && !secondaryTitles.includes(name)) {
        secondaryTitles.push(name);
      }
    }
    if (manga.altName && !secondaryTitles.includes(manga.altName)) {
      secondaryTitles.push(manga.altName);
    }

    return {
      mangaId,
      mangaInfo: {
        primaryTitle: manga.name,
        secondaryTitles,
        thumbnailUrl: manga.cover ?? "",
        synopsis: manga.summary ?? "",
        contentRating: manga.isAdult ? ContentRating.ADULT : ContentRating.MATURE,
        shareUrl: `${DOMAIN}/${mangaId}`,
        ...(manga.status ? { status: manga.status } : {}),
        ...(manga.authors?.[0] ? { author: manga.authors.map((a) => a.name).join(", ") } : {}),
        ...(manga.artists?.[0] ? { artist: manga.artists.map((a) => a.name).join(", ") } : {}),
        ...(manga.rating ? { rating: manga.rating } : {}),
        ...(tagGroups.length ? { tagGroups } : {}),
        ...(Object.keys(additionalInfo).length ? { additionalInfo } : {}),
      },
    };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const props = await this.getPageProps<{ initialManga: ToonTopItem; mangaHsid?: string }>(
      `${sourceManga.mangaId}.json`,
    );

    const rows = props.mangaHsid
      ? await this.getChapterFeed(props.mangaHsid)
      : (props.initialManga.chapters ?? []);

    const chapters: Chapter[] = [];
    for (const entry of rows) {
      const chapterId = entry.slug || entry.url.split("/").filter(Boolean).pop();
      if (!chapterId) {
        continue;
      }

      const updated = entry.updatedAt ?? entry.updated_at;
      const published = updated ? new Date(updated) : undefined;
      chapters.push({
        chapterId,
        sourceManga,
        langCode: "en",
        chapNum: chapterNumber(entry),
        ...(entry.name ? { title: entry.name } : {}),
        ...(entry.group ? { version: entry.group } : {}),
        ...(published && !isNaN(published.getTime()) ? { publishDate: published } : {}),
      });
    }

    return chapters.sort((a, b) => b.chapNum - a.chapNum);
  }

  private async getChapterFeed(hsid: string): Promise<ToonTopChapter[]> {
    const body = await this.getText(`${API_DOMAIN}/titles/${hsid}/chapters`);
    const rows = (JSON.parse(body) as ToonTopChapterFeed).data?.chapters ?? [];

    // Better to fail than to quietly hand back the truncated page-props list.
    if (rows.length === 0) {
      throw new Error(`No chapters were returned for ${hsid}.`);
    }

    return rows;
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const props = await this.getPageProps<{
      initialChapter: { images?: string[]; pages?: { url?: string }[] };
    }>(`${chapter.sourceManga.mangaId}/${chapter.chapterId}.json`);

    const images = props.initialChapter.images?.length
      ? props.initialChapter.images
      : (props.initialChapter.pages ?? []).map((page) => page.url ?? "");

    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages: images.filter((page) => !!page),
    };
  }

  async getSortingOptions(): Promise<SortingOption[]> {
    return SORTING_OPTIONS;
  }

  private async getGenres(): Promise<ToonTopRef[]> {
    if (this.genreCache) {
      return this.genreCache;
    }

    const props = await this.getPageProps<{ genres?: ToonTopRef[] }>("latest.json");
    this.genreCache = props.genres ?? [];
    return this.genreCache;
  }

  async getAdvancedSearchForm(query: SearchQuery<Metadata>): Promise<ToonTopSearchForm> {
    return new ToonTopSearchForm(
      query.metadata as ToonTopSearchMetadata | undefined,
      this.getGenres(),
    );
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: Metadata | undefined,
    sortingOption: SortingOption | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const paging = metadata as ToonTopSearchMetadata | undefined;
    if (paging?.completed) {
      return { items: [] };
    }

    const page = paging?.page ?? 1;
    const sort = sortingOption?.id ?? DEFAULT_SORT;
    const title = (query.title ?? "").trim();
    const genre = paging?.genre ?? (query.metadata as ToonTopSearchMetadata | undefined)?.genre;

    let items: ToonTopItem[];
    let pagination: ToonTopPagination | undefined;

    if (title) {
      // Title search has its own page and cannot be combined with a genre.
      const props = await this.getPageProps<{
        ssrItems?: ToonTopItem[];
        ssrPagination?: ToonTopPagination;
      }>("search.json", `?q=${encodeURIComponent(title)}&page=${page}`);
      items = props.ssrItems ?? [];
      pagination = props.ssrPagination;
    } else {
      const path = genre ? `genres/${genre}.json` : "latest.json";
      const props = await this.getPageProps<{
        items?: ToonTopItem[];
        pagination?: ToonTopPagination;
      }>(path, `?sort=${sort}&page=${page}`);
      items = props.items ?? [];
      pagination = props.pagination;
    }

    const next: ToonTopSearchMetadata = hasMore(pagination, page)
      ? { page: page + 1 }
      : { completed: true };
    if (genre && next.page) {
      next.genre = genre;
    }

    return { items: items.map((item) => this.toSearchResult(item)), metadata: next };
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      ...HOME_SECTIONS.map((section) => ({
        id: section.id,
        title: section.title,
        type:
          section.id === "hero" ? DiscoverSectionType.featured : DiscoverSectionType.simpleCarousel,
      })),
      ...RANKED_SECTIONS.map((section) => ({
        id: section.id,
        title: section.title,
        type: DiscoverSectionType.simpleCarousel,
      })),
      { id: "latest", title: "Latest Updates", type: DiscoverSectionType.simpleCarousel },
      { id: "genres", title: "Genres", type: DiscoverSectionType.genres },
    ];
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata?: Metadata,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    if (section.id === "genres") {
      const genres = await this.getGenres();
      return {
        items: genres.map((genre) => ({
          type: "genresCarouselItem" as const,
          name: genre.name,
          searchQuery: {
            title: "",
            metadata: { genre: genre.slug } satisfies ToonTopSearchMetadata,
          },
        })),
      };
    }

    const paging = metadata as ToonTopSearchMetadata | undefined;
    if (paging?.completed) {
      return { items: [] };
    }

    const page = paging?.page ?? 1;
    const home = HOME_SECTIONS.find((entry) => entry.id === section.id);
    const ranked = RANKED_SECTIONS.find((entry) => entry.id === section.id);

    let items: ToonTopItem[];
    let pagination: ToonTopPagination | undefined;

    if (ranked) {
      const pool = await this.getRankingPool();
      items = [...pool]
        .filter((item) => scoreOf(item, ranked.by) > 0)
        .sort((a, b) => {
          const delta = scoreOf(b, ranked.by) - scoreOf(a, ranked.by);
          // Ratings tie constantly, so fall back to overall views.
          return delta !== 0 ? delta : (b.stats?.views ?? 0) - (a.stats?.views ?? 0);
        })
        .slice(0, 40);
    } else if (home) {
      // Every home rail is delivered in one payload, so it does not paginate.
      items = (await this.getHomeRails())[home.feed] ?? [];
    } else {
      const props = await this.getPageProps<{
        items?: ToonTopItem[];
        pagination?: ToonTopPagination;
      }>("latest.json", `?page=${page}`);
      items = props.items ?? [];
      pagination = props.pagination;
    }

    const isFeatured = section.id === "hero";
    return {
      items: items.map((item) => {
        const base = {
          mangaId: item.slug,
          imageUrl: item.cover ?? "",
          title: item.name,
          ...(item.isAdult ? { contentRating: ContentRating.ADULT } : {}),
        };

        if (isFeatured) {
          return {
            type: "featuredCarouselItem" as const,
            ...base,
            ...(item.summary ? { summary: item.summary } : {}),
          };
        }

        const subtitle = [item.displayChapters, item.displayUpdated].filter(Boolean).join(" · ");
        return {
          type: "simpleCarouselItem" as const,
          ...base,
          ...(subtitle ? { subtitle } : {}),
        };
      }),
      metadata:
        home || ranked
          ? { completed: true }
          : hasMore(pagination, page)
            ? { page: page + 1 }
            : { completed: true },
    };
  }

  async cloudflareBypassCompleted(_request: Request, cookies: Cookie[]): Promise<void> {
    for (const cookie of cookies) {
      this.cookieStorage.setCookie(cookie);
    }
  }
}

// The feed's `number` is a running index (Chapter 126 is number 128 once the
// .5 chapters and Chapter 0 are counted), so the number is read off the name.
function chapterNumber(entry: { name: string; slug?: string }): number {
  const fromName = /(\d+(?:\.\d+)?)/.exec(entry.name)?.[1];
  if (fromName) {
    return Number(fromName);
  }

  const fromSlug = /chapter-(\d+)(?:-(\d+))?(?:$|-)/.exec(entry.slug ?? "")?.slice(1);
  if (fromSlug?.[0]) {
    return Number(fromSlug[1] ? `${fromSlug[0]}.${fromSlug[1]}` : fromSlug[0]);
  }

  return 0;
}

function scoreOf(item: ToonTopItem, by: keyof ToonTopStats | "rating"): number {
  if (by === "rating") {
    return item.rating ?? 0;
  }

  return item.stats?.[by] ?? 0;
}

function fromFeed(row: ToonTopFeedItem): ToonTopItem {
  const count = row.stats?.chapters_count;
  return {
    ...row,
    isAdult: row.is_adult,
    stats: { views: row.stats?.views, bookmarksCount: row.stats?.bookmarks_count },
    ...(count ? { displayChapters: `${count} chapters` } : {}),
  };
}

function hasMore(pagination: ToonTopPagination | undefined, page: number): boolean {
  if (!pagination) {
    return false;
  }

  if (typeof pagination.has_next === "boolean") {
    return pagination.has_next;
  }

  return (pagination.total_pages ?? page) > page;
}

export const ToonTop = new ToonTopExtension();
