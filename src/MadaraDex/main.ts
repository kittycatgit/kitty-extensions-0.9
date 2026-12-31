/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  BasicRateLimiter,
  CookieStorageInterceptor,
  type Chapter,
  type ChapterDetails,
  type Cookie,
  DiscoverSectionType,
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
  type Tag,
} from "@paperback/types";
import * as cheerio from "cheerio";

import { learnUserAgent, saveBypass } from "./bypass";
import { MadaraDexSearchForm, MadaraDexSettingsForm, usePostIds } from "./forms";
import {
  DEFAULT_SORT,
  DOMAIN,
  GENRES_SECTION,
  HOME_SECTIONS,
  SORTING_OPTIONS,
  type Card,
  type MadaraDexSearchMetadata,
  type PageMetadata,
} from "./models";
import { MadaraDexInterceptor } from "./network";
import {
  hasNextPage,
  parseCards,
  parseChapterClaim,
  parseChapterPageCount,
  parseChapters,
  parseGenres,
  parseMangaDetails,
  parsePlainPages,
  parsePostId,
  parseProtection,
  parseSlug,
} from "./parsers";
import type pbconfig from "./pbconfig";
import { ChapterAccess } from "./reader";

class MadaraDexExtension implements ExtensionImpl<typeof pbconfig> {
  private readonly access = new ChapterAccess(
    (url) => this.fetchPage(url),
    (url) => this.cookieStorage.cookiesForUrl(url),
  );
  private readonly cookieStorage = new CookieStorageInterceptor({ storage: "stateManager" });
  private readonly rateLimiter = new BasicRateLimiter("ratelimiter", {
    numberOfRequests: 10,
    bufferInterval: 1,
    ignoreImages: true,
  });
  private readonly interceptor = new MadaraDexInterceptor("main", this.access, this.cookieStorage);
  private front?: { at: number; page: Promise<cheerio.CheerioAPI> };

  async initialise(): Promise<void> {
    this.cookieStorage.registerInterceptor();
    this.rateLimiter.registerInterceptor();
    this.interceptor.registerInterceptor();
  }

  async getSettingsForm(): Promise<Form> {
    return new MadaraDexSettingsForm();
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const $ = await this.fetchPage(
      isPostId(mangaId) ? `${DOMAIN}/?p=${mangaId}` : `${DOMAIN}/title/${mangaId}/`,
    );
    this.rememberSlug(mangaId, parseSlug($));
    return parseMangaDetails($, mangaId);
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const url = `${DOMAIN}/title/${await this.slugFor(sourceManga.mangaId)}/`;
    const first = await this.fetchPage(url);
    const chapters = parseChapters(first, sourceManga);

    for (let page = 2; page <= parseChapterPageCount(first); page++) {
      const $ = await this.fetchPage(
        `${url}?mdxr_chapter_page=${page}&mdxr_chapter_order=number-desc`,
      );
      chapters.push(...parseChapters($, sourceManga));
    }

    return chapters.map((chapter, index) => ({
      ...chapter,
      sortingIndex: chapters.length - index,
    }));
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const { mangaId } = chapter.sourceManga;
    const url = `${DOMAIN}/title/${await this.slugFor(mangaId)}/${chapter.chapterId}/`;
    const $ = await this.fetchPage(url);

    let pages = parsePlainPages($);
    if (pages.length === 0) {
      const config = parseProtection($);
      const claim = parseChapterClaim($);
      if (!config || !claim) {
        throw new Error(`No pages found for ${chapter.chapterId}`);
      }
      await learnUserAgent();
      pages = await this.access.open(url, config, claim);
    }

    return { id: chapter.chapterId, mangaId, pages };
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      ...HOME_SECTIONS.map(({ id, title, type }) => ({ id, title, type })),
      { id: GENRES_SECTION, title: "Genres", type: DiscoverSectionType.genres },
    ];
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: PageMetadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    if (section.id === GENRES_SECTION) {
      const genres = await this.fetchGenres();
      return {
        items: genres.map((genre) => ({
          type: "genresCarouselItem" as const,
          name: genre.title,
          searchQuery: { title: "", metadata: { genres: { [genre.id]: "included" } } },
        })),
      };
    }

    const home = HOME_SECTIONS.find((entry) => entry.id === section.id);
    if (!home) {
      throw new Error(`Unknown section ${section.id}`);
    }

    // The front page carries the first screen of every row; paging falls back
    // to the site's sorted index, which is slow enough to be worth avoiding.
    const { cards, next } = metadata
      ? await this.browse([["order", home.order]], metadata)
      : { cards: parseCards(await this.frontPage(), home.shelf), next: { page: 2 } };
    const items = await Promise.all(
      cards.map(async (card): Promise<DiscoverSectionItem> => {
        const base = {
          mangaId: await this.idFor(card),
          imageUrl: card.imageUrl,
          title: card.title,
        };
        switch (home.type) {
          case DiscoverSectionType.featured:
            // The front page's popular cards link the first chapter, not the newest.
            return {
              type: "featuredCarouselItem",
              ...base,
              supertitle: card.chapterName || (card.rating ? `⭐ ${card.rating}` : ""),
            };
          case DiscoverSectionType.chapterUpdates:
            return {
              type: "chapterUpdatesCarouselItem",
              ...base,
              chapterId: card.chapterId,
              subtitle: card.chapterName,
              ...(card.publishDate ? { publishDate: card.publishDate } : {}),
            };
          default:
            return { type: "simpleCarouselItem", ...base, subtitle: subtitleOf(card) };
        }
      }),
    );

    return { items, metadata: next };
  }

  async getAdvancedSearchForm(
    query: SearchQuery<MadaraDexSearchMetadata>,
  ): Promise<MadaraDexSearchForm> {
    return new MadaraDexSearchForm(query.metadata, await this.fetchGenres());
  }

  async getSortingOptions(): Promise<SortingOption[]> {
    return SORTING_OPTIONS;
  }

  async getSearchResults(
    query: SearchQuery<MadaraDexSearchMetadata>,
    metadata: PageMetadata | undefined,
    sortingOption: SortingOption | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const filters = query.metadata ?? {};
    // iOS types curly quotes, which the site does not match.
    const title = (query.title ?? "").trim().replace(/[‘’]/g, "'").replace(/[“”]/g, '"');

    const params: [string, string | undefined][] = [
      ["q", title],
      ["order", sortingOption?.id ?? DEFAULT_SORT],
      ["type", filters.type],
      ["status", filters.status],
      ["nsfw", filters.nsfw],
      ["min_rating", filters.minRating],
      ["author_q", filters.author],
      ["artist_q", filters.artist],
      ["year_min", filters.yearMin],
      ["year_max", filters.yearMax],
      ["views_min", filters.viewsMin],
      ["views_max", filters.viewsMax],
      ["chapters_min", filters.chaptersMin],
      ["chapters_max", filters.chaptersMax],
      ["match", filters.match],
      ...Object.entries(filters.genres ?? {}).map(([id, state]): [string, string] => [
        `genre_state[${id}]`,
        state === "excluded" ? "exclude" : "include",
      ]),
    ];

    const { cards, next } = await this.browse(params, metadata);
    const items = await Promise.all(
      cards.map(async (card) => ({
        mangaId: await this.idFor(card),
        imageUrl: card.imageUrl,
        title: card.title,
        subtitle: subtitleOf(card),
      })),
    );

    return { items, metadata: next };
  }

  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    localStorage: Record<string, string>,
  ): Promise<void> {
    this.keepCookies(cookies, Object.keys(localStorage ?? {}));
  }

  // Older app builds report a finished check here instead.
  async saveCloudflareBypassCookies(cookies: Cookie[]): Promise<void> {
    this.keepCookies(cookies, []);
  }

  private keepCookies(cookies: Cookie[], storageKeys: string[]): void {
    saveBypass(cookies, storageKeys);
    for (const cookie of cookies ?? []) {
      if (!cookie.expires || cookie.expires.getTime() > Date.now()) {
        this.cookieStorage.setCookie(cookie);
      }
    }
  }

  private async browse(
    params: [string, string | undefined][],
    metadata: PageMetadata | undefined,
  ): Promise<{ cards: Card[]; next: PageMetadata }> {
    if (metadata?.completed) {
      return { cards: [], next: { completed: true } };
    }

    const page = metadata?.page ?? 1;
    const query = [["mdxr_index", "1"], ...params, ["mdxr_page", String(page)]]
      .filter(([, value]) => value)
      .map(([name, value]) => `${encodeURIComponent(name!)}=${encodeQuery(value!)}`)
      .join("&");

    // The index answers 404 when a filter has no page this far in.
    const $ = await this.fetchPage(`${DOMAIN}/all/?${query}`, true);
    return {
      cards: parseCards($),
      next: hasNextPage($) ? { page: page + 1 } : { completed: true },
    };
  }

  /** The front page, shared by the rows that read their first screen from it. */
  private async frontPage(): Promise<cheerio.CheerioAPI> {
    const fresh = this.front && Date.now() - this.front.at < 60_000;
    if (!fresh) {
      const page = this.fetchPage(`${DOMAIN}/`);
      this.front = { at: Date.now(), page };
      // A failed load must not sit in the way of the next row.
      page.catch(() => {
        if (this.front?.page === page) {
          this.front = undefined;
        }
      });
    }
    return await this.front!.page;
  }

  private async fetchGenres(): Promise<Tag[]> {
    return parseGenres(await this.fetchPage(`${DOMAIN}/all/`));
  }

  private async fetchPage(url: string, allowMissing = false): Promise<cheerio.CheerioAPI> {
    const [response, buffer] = await Application.scheduleRequest({ url, method: "GET" });
    if (response.status !== 200 && !(allowMissing && response.status === 404)) {
      // Say who refused and what they said; a bare status names neither.
      const said = Application.arrayBufferToUTF8String(buffer)
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 160);
      const server = response.headers?.["server"] ?? response.headers?.["Server"] ?? "unnamed";
      throw new Error(
        `Request failed with status ${response.status}: ${url} - ${server} said: ${said || "nothing"}`,
      );
    }
    return cheerio.load(Application.arrayBufferToUTF8String(buffer));
  }

  private async idFor(card: Card): Promise<string> {
    if (!usePostIds()) {
      return card.slug;
    }

    // A title with no chapters yet has no post id on its card.
    const postId =
      card.postId || parsePostId(await this.fetchPage(`${DOMAIN}/title/${card.slug}/`));
    if (!postId) {
      throw new Error(`No post id found for ${card.slug}`);
    }
    this.rememberSlug(postId, card.slug);
    return postId;
  }

  private async slugFor(mangaId: string): Promise<string> {
    if (!isPostId(mangaId)) {
      return mangaId;
    }

    const known = Application.getState(mangaId);
    if (typeof known === "string" && known) {
      return known;
    }

    const slug = parseSlug(await this.fetchPage(`${DOMAIN}/?p=${mangaId}`));
    if (!slug) {
      throw new Error(`No title found for post ${mangaId}`);
    }
    this.rememberSlug(mangaId, slug);
    return slug;
  }

  private rememberSlug(mangaId: string, slug: string): void {
    if (isPostId(mangaId) && slug && Application.getState(mangaId) !== slug) {
      Application.setState(slug, mangaId);
    }
  }
}

function isPostId(mangaId: string): boolean {
  return /^\d+$/.test(mangaId);
}

function encodeQuery(value: string): string {
  return encodeURIComponent(value).replace(/%20/g, "+");
}

function subtitleOf(card: Card): string {
  return [card.chapterName, card.rating ? `⭐ ${card.rating}` : ""].filter(Boolean).join(" | ");
}

export const MadaraDex = new MadaraDexExtension();
