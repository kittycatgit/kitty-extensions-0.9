/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import * as cheerio from "cheerio";

import {
  DOMAIN,
  type KeroCard,
  type KeroChapterRow,
  type KeroSeries,
  type KeroSlide,
  type KeroTaxonomy,
  type Option,
} from "./models";

type Loaded = cheerio.CheerioAPI;

export function load(html: string): Loaded {
  return cheerio.load(html);
}

function slugOf(href: string | undefined): string {
  const path = (href ?? "").replace(/[?#].*$/, "").replace(/\/+$/, "");
  const match = /\/series\/comic\/([^/]+)/.exec(path);

  return match?.[1] ?? "";
}

function chapterIdOf(href: string | undefined): string {
  const path = (href ?? "").replace(/[?#].*$/, "").replace(/\/+$/, "");

  return /\/chapter\/([^/]+)$/.exec(path)?.[1] ?? "";
}

function absolute(url: string | undefined): string {
  const value = (url ?? "").trim();

  if (!value || value.startsWith("data:")) {
    return "";
  }

  return value.startsWith("http") ? value : `${DOMAIN}${value.startsWith("/") ? "" : "/"}${value}`;
}

function dateOf(value: string | undefined): Date | undefined {
  const date = value ? new Date(value) : undefined;

  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

function squashed(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

// Both listings and search print the same card: cover, two badges and the
// newest chapters, each with its own timestamp.
export function parseCards(html: string): KeroCard[] {
  const $ = load(html);
  const cards: KeroCard[] = [];

  $("article[data-series-id]").each((_, element) => {
    const card = $(element);
    const cover = card.find("a[href] img").first();
    const slug = slugOf(card.find('a[href*="/series/comic/"]').first().attr("href"));
    const title = squashed(card.find("h3").first().text());

    if (!slug || !title) {
      return;
    }

    const badges = card
      .find("span.ks-badge")
      .map((_unused, badge) => squashed($(badge).text()))
      .get();

    cards.push({
      slug,
      title,
      cover: absolute(cover.attr("src")),
      ...(badges[0] ? { kind: badges[0] } : {}),
      ...(badges[1] ? { status: badges[1] } : {}),
      chapters: card
        .find('ul a[href*="/chapter/"]')
        .map((_unused, row) => {
          const link = $(row);

          return {
            id: chapterIdOf(link.attr("href")),
            // The row prints "Free" for anyone signed out, so the first bold
            // span is the chapter, not the access note.
            label: squashed(link.find("span").not(".sr-only").first().text()),
            date: dateOf(link.find("time").attr("datetime")),
          };
        })
        .get()
        .filter((row) => row.id !== ""),
    });
  });

  return cards;
}

// "120 series · page 1 of 5" is the only count on the page; the grid is always
// a full page of cards, so it cannot stand in for one.
export function parsePager(html: string): { page: number; totalPages: number } {
  const $ = load(html);
  const text = squashed($('p[aria-live="polite"]').first().text());
  const match = /page (\d+) of (\d+)/i.exec(text);

  if (match) {
    return { page: Number(match[1]), totalPages: Number(match[2]) };
  }

  // The latest feed prints no counter and links its next page through the front
  // page, so the highest page it offers anywhere is the end of the feed. The
  // link is gone on the last page, which is what stops the walk.
  const offered = $('a[href*="page="], link[href*="page="]')
    .map((_, link) => Number(/[?&]page=(\d+)/.exec($(link).attr("href") ?? "")?.[1] ?? "0"))
    .get();

  return { page: 1, totalPages: Math.max(1, ...offered) };
}

// The front page's hero: the covers sit in the carousel and the facts in a
// caption per slide, so the two are matched on the series they link to.
export function parseFeatured(html: string): KeroSlide[] {
  const $ = load(html);
  const covers = new Map<string, string>();

  $("a.ks-coverflow__slide").each((_, element) => {
    const slide = $(element);
    const slug = slugOf(slide.attr("href"));
    const cover = absolute(slide.find("img").attr("src") ?? slide.attr("data-cover"));

    if (slug && cover && !covers.has(slug)) {
      covers.set(slug, cover);
    }
  });

  const slides: KeroSlide[] = [];

  $('div[x-show^="isActive("]').each((_, element) => {
    const caption = $(element);
    const link = caption.find('h3 a[href*="/series/comic/"]').first();
    const slug = slugOf(link.attr("href"));
    const title = squashed(link.text());

    if (!slug || !title || slides.some((slide) => slide.slug === slug)) {
      return;
    }

    const kind = squashed(caption.find("span.ks-badge").first().text());
    let chapters = "";
    let genres: string[] = [];

    caption
      .find("span")
      .not(".ks-badge")
      .each((_unused, span) => {
        const text = squashed($(span).text());

        if (!text) {
          return;
        }

        if (/^\d+ chapters?$/i.test(text)) {
          chapters = text;
        } else if (!/^\d/.test(text) && genres.length === 0) {
          genres = text
            .split(",")
            .map((genre) => genre.trim())
            .filter(Boolean);
        }
      });

    slides.push({
      slug,
      title,
      cover: covers.get(slug) ?? "",
      ...(kind ? { kind } : {}),
      ...(chapters ? { chapters } : {}),
      genres,
    });
  });

  return slides;
}

// /ranking is a podium of three plus a numbered list, and it is never paged.
export function parseRanking(html: string): KeroCard[] {
  const $ = load(html);
  const cards: KeroCard[] = [];

  $("a.ks-podium__card, a.ks-ranklist__row").each((_, element) => {
    const row = $(element);
    const slug = slugOf(row.attr("href"));
    const title = squashed(row.find(".ks-podium__title, .ks-ranklist__title").first().text());

    if (!slug || !title || cards.some((card) => card.slug === slug)) {
      return;
    }

    const kind = squashed(row.find(".ks-rank-type").first().text());

    cards.push({
      slug,
      title,
      cover: absolute(row.find("img").first().attr("src")),
      ...(kind ? { kind } : {}),
      chapters: [],
    });
  });

  return cards;
}

export function parseSeries(html: string): KeroSeries | undefined {
  const $ = load(html);
  const record = jsonLd($, "ComicSeries");

  if (!record) {
    return undefined;
  }

  const header = $("h1#series-title").closest("header");
  const badges = header
    .find("span.ks-badge")
    .map((_, badge) => squashed($(badge).text()))
    .get();
  const total = Number($("#chapter-list").attr("data-total") ?? "");

  return {
    title: asString(record.name) || squashed($("h1#series-title").text()),
    altTitles: asStrings(record.alternateName),
    description: squashed(asString(record.description).replace(/<[^>]+>/g, " ")),
    cover: absolute(asString(record.image)),
    genres: asStrings(record.genre),
    authors: [...people(record.author), ...people(record.illustrator)],
    ...(badges[0] ? { kind: badges[0] } : {}),
    ...(badges[1] ? { status: badges[1] } : {}),
    ...(Number.isFinite(total) && total > 0 ? { chapterCount: total } : {}),
  };
}

export function parseChapterRows(html: string): KeroChapterRow[] {
  const $ = load(html);
  const rows: KeroChapterRow[] = [];

  $("a.ks-chapter[data-chapter-number]").each((_, element) => {
    const row = $(element);
    const number = Number(row.attr("data-chapter-number"));

    if (!Number.isFinite(number)) {
      return;
    }

    const access = row.closest("li");
    const paid = (access.attr("data-access") ?? "free") !== "free";
    const price = squashed(row.find(".ks-chapter__access .tabular-nums").first().text());

    rows.push({
      number,
      label: squashed(row.find(".ks-chapter__number").first().text()),
      date: dateOf(row.find("time").attr("datetime")),
      paid,
      ...(paid && price ? { price } : {}),
    });
  });

  return rows;
}

export function parsePages(html: string): string[] {
  const $ = load(html);

  return $("ol[data-pages] li.ks-page img")
    .map((_, image) => absolute($(image).attr("src")))
    .get()
    .filter(Boolean);
}

// Genres, tags and years are all listed in the catalog's own filter drawer, so
// one listing request serves the whole search form.
export function parseTaxonomy(html: string): KeroTaxonomy {
  const $ = load(html);

  const pick = (name: string): Option[] =>
    $(`input[name="${name}"]`)
      .map((_, input) => {
        const id = $(input).attr("value") ?? "";
        const title = squashed($(input).parent().find("span").first().text());

        return { id, title: title || id };
      })
      .get()
      .filter((option) => option.id !== "");

  return {
    genres: pick("genre[]"),
    tags: pick("tag[]"),
    years: $('select[name="year"] option')
      .map((_, option) => $(option).attr("value") ?? "")
      .get()
      .filter(Boolean),
  };
}

function jsonLd($: Loaded, type: string): Record<string, unknown> | undefined {
  for (const element of $('script[type="application/ld+json"]').get()) {
    try {
      const parsed = JSON.parse($(element).text()) as unknown;

      for (const record of Array.isArray(parsed) ? parsed : [parsed]) {
        if (
          typeof record === "object" &&
          record !== null &&
          (record as { "@type"?: unknown })["@type"] === type
        ) {
          return record as Record<string, unknown>;
        }
      }
    } catch {
      // A block that will not parse carries nothing this source needs.
    }
  }

  return undefined;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStrings(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }

  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function people(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];

  return list
    .map((entry) =>
      typeof entry === "object" && entry !== null
        ? asString((entry as { name?: unknown }).name)
        : asString(entry),
    )
    .filter(Boolean);
}
