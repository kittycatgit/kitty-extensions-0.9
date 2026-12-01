/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  ContentRating,
  DiscoverSectionType,
  type Chapter,
  type ChapterDetails,
  type DiscoverSection,
  type DiscoverSectionItem,
  type ExtensionImpl,
  type PagedResults,
  type SearchQuery,
  type SearchResultItem,
  type SortingOption,
  type SourceManga,
} from "@paperback/types";

import { KeroSearchForm } from "./forms";
import {
  DOMAIN,
  RAILS,
  SERIES_PATH,
  SORTS,
  TYPES,
  type KeroCard,
  type KeroFilters,
  type KeroMetadata,
  type KeroSlide,
  type KeroTaxonomy,
  type Rail,
} from "./models";
import {
  parseCards,
  parseChapterRows,
  parseFeatured,
  parsePager,
  parsePages,
  parseRanking,
  parseSeries,
  parseTaxonomy,
} from "./parsers";
import type pbConfig from "./pbconfig";

const TAXONOMY_TTL_MS = 24 * 60 * 60 * 1000;

const HOME_TTL_MS = 60 * 1000;

// The chapter list hands back ten rows a page and 404s past the last one, so
// the count it declares is what decides how many pages to ask for.
const CHAPTERS_PER_PAGE = 10;

type InfoItem = { symbol: string; text: string };

class KeroScansExtension implements ExtensionImpl<typeof pbConfig> {
  domain = DOMAIN;

  name = "KeroScans";

  contentRating: ContentRating = ContentRating.MATURE;

  language = "en";

  private taxonomyCache?: { at: number; taxonomy: KeroTaxonomy };

  private homeCache = new Map<string, { at: number; html: string }>();

  async initialise(): Promise<void> {
    // The site needs no cookie, token or sign-in to be read.
  }

  private async getText(url: string): Promise<string> {
    const [response, buffer] = await Application.scheduleRequest({ url, method: "GET" });

    if (response.status !== 200) {
      throw new Error(`${url} answered ${response.status.toString()}`);
    }

    return Application.arrayBufferToUTF8String(buffer);
  }

  // One front page feeds both of the rails that come off it.
  private async getShared(url: string): Promise<string> {
    const cached = this.homeCache.get(url);

    if (cached && Date.now() - cached.at < HOME_TTL_MS) {
      return cached.html;
    }

    const html = await this.getText(url);

    this.homeCache.set(url, { at: Date.now(), html });

    return html;
  }

  // Multi-value filters go as a repeated `name[]`, and the key is encoded here:
  // a raw bracket makes iOS re-encode the whole url and the filter is lost.
  private url(path: string, page: number, filters: Record<string, string | string[]>): string {
    const parts: string[] = [];

    const add = (key: string, value: string) => {
      if (value.length > 0) {
        parts.push(
          `${encodeURIComponent(key)}=${encodeURIComponent(value).replaceAll("%20", "+")}`,
        );
      }
    };

    for (const [key, value] of Object.entries(filters)) {
      if (Array.isArray(value)) {
        for (const entry of value) {
          add(`${key}[]`, entry);
        }
      } else {
        add(key, value);
      }
    }

    if (page > 1) {
      parts.push(`page=${page.toString()}`);
    }

    return parts.length > 0 ? `${DOMAIN}/${path}?${parts.join("&")}` : `${DOMAIN}/${path}`;
  }

  private browseUrl(page: number, filters: KeroFilters, title = ""): string {
    const query = title.trim();

    return this.url(query ? "search" : "series", page, {
      ...(query ? { q: query } : {}),
      genre: filters.genre ?? [],
      tag: filters.tag ?? [],
      type: filters.type ?? "",
      status: filters.status ?? "",
      demographic: filters.demographic ?? "",
      format: filters.format ?? "",
      rating: filters.rating ?? "",
      year: filters.year ?? "",
      sort: filters.sort ?? "",
    });
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return RAILS.map((rail) => ({ id: rail.id, title: rail.title, type: rail.type }));
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: KeroMetadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const rail = RAILS.find((entry) => entry.id === section.id);

    if (!rail) {
      throw new Error(`Unknown discover section ${section.id}`);
    }

    const page = metadata?.page ?? 1;

    if (rail.source.kind === "types") {
      return {
        items: TYPES.map((type) => ({
          type: "genresCarouselItem" as const,
          searchQuery: { title: "", filters: [], metadata: { type: type.id } },
          name: type.title,
        })),
      };
    }

    if (rail.source.kind === "featured") {
      return {
        items: parseFeatured(await this.getShared(DOMAIN)).map((slide) => this.slide(slide)),
      };
    }

    if (rail.source.kind === "ranking") {
      const html = await this.getShared(this.url("ranking", 1, { period: rail.source.period }));

      return { items: parseRanking(html).flatMap((card) => this.item(card, rail)) };
    }

    const url =
      rail.source.kind === "updates"
        ? this.url("latest-updates", page, {})
        : `${DOMAIN}/series?${rail.source.query}${page > 1 ? `&page=${page.toString()}` : ""}`;
    const html = await this.getText(url);
    const cards = parseCards(html);
    const pager = parsePager(html);

    return {
      items: cards.flatMap((card) => this.item(card, rail)),
      ...(cards.length > 0 && page < pager.totalPages ? { metadata: { page: page + 1 } } : {}),
    };
  }

  // The cocomic treatment: nothing above the title, and below it the chapter
  // count and at most two genres, each behind its own symbol.
  private slide(slide: KeroSlide): DiscoverSectionItem {
    const items: InfoItem[] = [];

    if (slide.chapters) {
      items.push({ symbol: "book.closed", text: slide.chapters.replace(/ chapters?$/i, " ch") });
    }

    if (slide.genres.length > 0) {
      items.push({ symbol: "tag", text: slide.genres.slice(0, 2).join(", ") });
    }

    const infoItems: [InfoItem] | [InfoItem, InfoItem] | undefined =
      items.length >= 2 ? [items[0]!, items[1]!] : items.length === 1 ? [items[0]!] : undefined;

    return {
      type: "featuredCarouselItem",
      mangaId: slide.slug,
      title: slide.title,
      imageUrl: slide.cover,
      ...(slide.kind ? { supertitle: slide.kind } : {}),
      ...(infoItems ? { infoItems } : {}),
    };
  }

  private item(card: KeroCard, rail: Rail): DiscoverSectionItem[] {
    const base = {
      mangaId: card.slug,
      title: Application.decodeHTMLEntities(card.title),
      imageUrl: card.cover,
    };

    if (rail.type === DiscoverSectionType.chapterUpdates) {
      // One row per new chapter is what makes this rail worth scanning.
      return card.chapters.map((chapter) => ({
        ...base,
        type: "chapterUpdatesCarouselItem" as const,
        chapterId: chapter.id,
        subtitle: this.subtitle(chapter.label, card.kind),
        ...(chapter.date ? { publishDate: chapter.date } : {}),
      }));
    }

    const subtitle = this.subtitle(card.chapters[0]?.label, card.kind);

    if (rail.type === DiscoverSectionType.prominentCarousel) {
      return [
        { ...base, type: "prominentCarouselItem" as const, ...(subtitle ? { subtitle } : {}) },
      ];
    }

    return [{ ...base, type: "simpleCarouselItem" as const, ...(subtitle ? { subtitle } : {}) }];
  }

  private subtitle(label: string | undefined, kind: string | undefined): string {
    const chapter = label?.replace(/^chapter\s*/i, "Ch. ").replace(/^ch\.?\s*/i, "Ch. ");

    return [chapter, kind].filter(Boolean).join(" • ");
  }

  async getSortingOptions(): Promise<SortingOption[]> {
    return SORTS.map((sort) => ({ id: sort.id, label: sort.title }));
  }

  async getAdvancedSearchForm(query: SearchQuery<KeroFilters>) {
    return new KeroSearchForm(query.metadata, await this.taxonomy());
  }

  private async taxonomy(): Promise<KeroTaxonomy> {
    if (this.taxonomyCache && Date.now() - this.taxonomyCache.at < TAXONOMY_TTL_MS) {
      return this.taxonomyCache.taxonomy;
    }

    const taxonomy = parseTaxonomy(await this.getText(`${DOMAIN}/series`));

    if (taxonomy.genres.length === 0) {
      throw new Error("Parsed no genres from the catalog filters");
    }

    this.taxonomyCache = { at: Date.now(), taxonomy };

    return taxonomy;
  }

  async getSearchResults(
    query: SearchQuery<KeroFilters>,
    metadata: KeroMetadata | undefined,
    sortingOption?: SortingOption,
  ): Promise<PagedResults<SearchResultItem>> {
    const filters: KeroFilters = { ...query.metadata, ...metadata };
    const page = metadata?.page ?? 1;
    const title = (query.title ?? "").trim();

    const html = await this.getText(
      this.browseUrl(
        page,
        // Searching by title runs through /search, which has no sort of its own.
        { ...filters, ...(title ? {} : { sort: sortingOption?.id ?? filters.sort ?? "" }) },
        title,
      ),
    );

    const cards = parseCards(html);
    const pager = parsePager(html);

    return {
      items: cards.map((card) => ({
        mangaId: card.slug,
        title: Application.decodeHTMLEntities(card.title),
        imageUrl: card.cover,
        subtitle: this.subtitle(card.chapters[0]?.label, card.kind),
      })),
      ...(cards.length > 0 && page < pager.totalPages
        ? { metadata: { ...filters, page: page + 1 } }
        : {}),
    };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const url = `${DOMAIN}/${SERIES_PATH}/${mangaId}`;
    const series = parseSeries(await this.getText(url));

    if (!series) {
      throw new Error(`No series record on the page for ${mangaId}`);
    }

    const tags = series.genres.map((genre) => ({
      id: genre.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      title: genre,
    }));

    return {
      mangaId,
      mangaInfo: {
        primaryTitle: Application.decodeHTMLEntities(series.title),
        secondaryTitles: series.altTitles
          .filter((title) => title !== series.title)
          .map((title) => Application.decodeHTMLEntities(title)),
        thumbnailUrl: series.cover,
        synopsis: Application.decodeHTMLEntities(series.description),
        contentRating: this.contentRating,
        shareUrl: url,
        ...(series.status ? { status: series.status } : {}),
        ...(series.authors[0] ? { author: series.authors[0] } : {}),
        ...(series.authors[1] ? { artist: series.authors[1] } : {}),
        ...(tags.length > 0 ? { tagGroups: [{ id: "genres", title: "Genres", tags }] } : {}),
        ...(series.kind ? { additionalInfo: { Type: series.kind } } : {}),
      },
    };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const base = `${DOMAIN}/${SERIES_PATH}/${sourceManga.mangaId}`;
    const first = await this.getText(base);
    const rows = parseChapterRows(first);
    const declared = Number(/id="chapter-list"[^>]*data-total="(\d+)"/.exec(first)?.[1] ?? "0");
    const pages = Math.ceil(Math.max(declared, rows.length) / CHAPTERS_PER_PAGE);
    const seen = new Set(rows.map((row) => row.number));

    for (let page = 2; page <= pages; page++) {
      // `partial=chapters` returns the rows alone instead of the whole page.
      const more = parseChapterRows(
        await this.getText(`${base}?page=${page.toString()}&partial=chapters`),
      );
      const fresh = more.filter((row) => !seen.has(row.number));

      if (fresh.length === 0) {
        break;
      }

      for (const row of fresh) {
        seen.add(row.number);
        rows.push(row);
      }
    }

    if (rows.length === 0) {
      throw new Error(`No chapters listed for ${sourceManga.mangaId}`);
    }

    return rows
      .map((row) => ({
        // The reader is addressed by chapter number, decimals included.
        chapterId: row.number.toString(),
        sourceManga,
        langCode: this.language,
        chapNum: row.number,
        ...(row.date ? { publishDate: row.date } : {}),
        ...(row.paid
          ? { additionalInfo: { Access: row.price ? `${row.price} coins` : "Paid" } }
          : {}),
      }))
      .sort((left, right) => right.chapNum - left.chapNum);
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const pages = parsePages(
      await this.getText(
        `${DOMAIN}/${SERIES_PATH}/${chapter.sourceManga.mangaId}/chapter/${chapter.chapterId}`,
      ),
    );

    if (pages.length === 0) {
      throw new Error(
        `Chapter ${chapter.chapterId} serves no pages: it is paid on ${this.name} and has to be unlocked there.`,
      );
    }

    return { id: chapter.chapterId, mangaId: chapter.sourceManga.mangaId, pages };
  }
}

export const KeroScans = new KeroScansExtension();
