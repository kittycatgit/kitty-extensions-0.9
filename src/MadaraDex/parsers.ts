/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  ContentRating,
  type Chapter,
  type SourceManga,
  type Tag,
  type TagSection,
} from "@paperback/types";
import type { CheerioAPI } from "cheerio";

import { DOMAIN, type Card } from "./models";
import type { Protection } from "./reader";

const PLACEHOLDER = `${DOMAIN}/wp-content/themes/madaradex-reader/assets/logo.png`;

function lastSegment(url: string): string {
  return url.split(/[?#]/)[0]!.replace(/\/+$/, "").split("/").pop() ?? "";
}

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function parseCards($: CheerioAPI, scope?: string): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  const selector = scope ? `${scope} article.mdxr-card` : "article.mdxr-card";

  for (const element of $(selector).toArray()) {
    const card = $(element);
    const cover = card.find("a.mdxr-cover-link").first();
    const slug = lastSegment(cover.attr("href") ?? "");
    const title = clean(card.find("h3 a").first().text());

    if (!slug || !title || seen.has(slug)) {
      continue;
    }
    seen.add(slug);

    const newest = card.find("a[data-local-chapter]").first();
    const released = Number(newest.find("time[data-release-at]").attr("data-release-at"));

    cards.push({
      postId: card.find("[data-local-series]").first().attr("data-local-series") ?? "",
      slug,
      title,
      imageUrl: cover.find("img").attr("src") || PLACEHOLDER,
      rating: clean(card.find(".mdxr-card-rating").first().text()),
      chapterId: lastSegment(newest.attr("href") ?? ""),
      chapterName: clean(newest.find(".mdxr-chapter-shortcut-name").text()),
      ...(released > 0 ? { publishDate: new Date(released * 1000) } : {}),
    });
  }

  return cards;
}

export function hasNextPage($: CheerioAPI): boolean {
  return $('.mdxr-index-pagination a[rel="next"]').length > 0;
}

export function parseGenres($: CheerioAPI): Tag[] {
  return $("button[data-genre]")
    .toArray()
    .map((element) => ({
      id: $(element).attr("data-genre") ?? "",
      title: clean($(element).children("span:not([aria-hidden])").first().text()),
    }))
    .filter((genre) => genre.id && genre.title);
}

export function parseSlug($: CheerioAPI): string {
  return lastSegment($('link[rel="canonical"]').attr("href") ?? "");
}

export function parsePostId($: CheerioAPI): string {
  return /\?p=(\d+)/.exec($('link[rel="shortlink"]').attr("href") ?? "")?.[1] ?? "";
}

function parseTerms($: CheerioAPI, group: string): Tag[] {
  return $(`[data-term-group="${group}"] a.mdxr-detail-term`)
    .toArray()
    .map((element) => ({
      id: lastSegment($(element).attr("href") ?? ""),
      title: clean($(element).text()),
    }))
    .filter((tag) => tag.id && tag.title);
}

export function parseMangaDetails($: CheerioAPI, mangaId: string): SourceManga {
  const title = clean($("#mdxr-series-title").text());
  if (!title) {
    throw new Error(`No title found on the page for ${mangaId}`);
  }

  const field = (name: string) =>
    $(`[data-detail-field="${name}"] a`)
      .toArray()
      .map((element) => clean($(element).text()))
      .filter(Boolean)
      .join(", ");

  const tagGroups: TagSection[] = [
    { id: "genres", title: "Genres", tags: parseTerms($, "genres") },
    { id: "tags", title: "Tags", tags: parseTerms($, "tags") },
  ].filter((group) => group.tags.length > 0);

  const synopsis = $("#mdxr-summary-text");
  const paragraphs = synopsis
    .find("p")
    .toArray()
    .map((element) => clean($(element).text()))
    .filter(Boolean);

  const additionalInfo: Record<string, string> = {};
  const facts = {
    Type: clean($(".mdxr-series-cover .mdxr-type-badge").first().text()),
    Views: clean($(".mdxr-title-views").text()),
    Rank: clean($(".mdxr-title-rank").text()),
  };
  for (const [name, value] of Object.entries(facts)) {
    if (value) {
      additionalInfo[name] = value;
    }
  }

  const isAdult = $('.mdxr-series-cover [data-main-badge="adult"]').length > 0;

  return {
    mangaId,
    mangaInfo: {
      primaryTitle: title,
      secondaryTitles: $("[data-alternative-titles] bdi")
        .toArray()
        .map((element) => clean($(element).text()))
        .filter(Boolean),
      thumbnailUrl: $(".mdxr-series-cover img").attr("src") || PLACEHOLDER,
      synopsis: paragraphs.length > 0 ? paragraphs.join("\n\n") : clean(synopsis.text()),
      author: field("author"),
      artist: field("artist"),
      status: field("status"),
      rating: (Number($("[data-rating-value]").attr("data-rating-value")) || 0) / 5,
      contentRating: isAdult ? ContentRating.ADULT : ContentRating.MATURE,
      tagGroups,
      additionalInfo,
      shareUrl: $('link[rel="canonical"]').attr("href") ?? DOMAIN,
    },
  };
}

export function parseChapterPageCount($: CheerioAPI): number {
  return Number(/Page \d+ of (\d+)/.exec($('nav[aria-label="Chapter pages"]').text())?.[1] ?? 1);
}

export function parseChapters($: CheerioAPI, sourceManga: SourceManga): Chapter[] {
  const chapters: Chapter[] = [];

  for (const element of $("ul.mdxr-chapter-rows > li").toArray()) {
    const chapterId = lastSegment($("a[data-local-chapter]", element).attr("href") ?? "");
    const label = $(".mdxr-chapter-name", element);
    if (!chapterId) {
      continue;
    }

    const name = clean(label.attr("data-original-chapter-name") ?? label.text());
    const released = Number(label.attr("data-chapter-release"));

    chapters.push({
      chapterId,
      sourceManga,
      langCode: "en",
      chapNum: Number.parseFloat(label.attr("data-chapter-number") ?? "") || 0,
      // The app prints the number itself, so only the text after it is a title.
      title: name.replace(/^chapter\s*[\d.]+\s*[-–:]?\s*/i, ""),
      ...(released > 0 ? { publishDate: new Date(released * 1000) } : {}),
    });
  }

  return chapters;
}

export function parsePlainPages($: CheerioAPI): string[] {
  return $("img.wp-manga-chapter-img[src]")
    .toArray()
    .map((element) => ($(element).attr("src") ?? "").trim())
    .filter((src) => src.startsWith("http"));
}

export function parseChapterClaim($: CheerioAPI): string {
  return $("img[data-mdx-chapter-claim]").first().attr("data-mdx-chapter-claim") ?? "";
}

export function parseProtection($: CheerioAPI): Protection | undefined {
  const script = $("#madaradex-core-image-protection-js-extra").text();
  const json = /mdxImageProtection\s*=\s*(\{[\s\S]*?\})\s*;/.exec(script)?.[1];
  if (!json) {
    return undefined;
  }

  const config = JSON.parse(json) as Record<string, string>;
  if (!config["refreshUrl"] || !config["imagePrefix"] || !config["siteKey"]) {
    return undefined;
  }
  return {
    refreshUrl: config["refreshUrl"],
    imagePrefix: config["imagePrefix"],
    siteKey: config["siteKey"],
    action: config["action"] ?? "",
    scheme: Number(config["scheme"]),
    configured: config["configured"] === "1",
  };
}
