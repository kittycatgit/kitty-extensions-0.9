/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  ContentRating,
  type Chapter,
  type SearchResultItem,
  type SourceManga,
  type Tag,
  type TagSection,
} from "@paperback/types";
import type { CheerioAPI } from "cheerio";

export function slugFromUrl(url: string | undefined): string | undefined {
  const parts = (url ?? "").split("?")[0]?.replace(/\/+$/, "").split("/");
  const index = parts?.indexOf("manhwa") ?? -1;
  return index >= 0 ? parts?.[index + 1] : undefined;
}

// Search results, genre listings and the home page all use these same rows.
export function parseSearchResults($: CheerioAPI): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  const seen = new Set<string>();

  for (const element of $("div.story_item").toArray()) {
    const link = $("div.mg_name a, a[href*='/manhwa/']", element).first();
    const mangaId = slugFromUrl(link.attr("href"));
    if (!mangaId || seen.has(mangaId)) {
      continue;
    }
    seen.add(mangaId);

    const image = $("img", element).first();
    const title = link.attr("title")?.trim() || link.text().trim() || image.attr("alt")?.trim();
    const subtitle = $("div.mg_chapter a, div.chapter_count a", element).first().text().trim();

    items.push({
      mangaId,
      title: title ?? mangaId,
      imageUrl: image.attr("src") ?? image.attr("data-src") ?? "",
      ...(subtitle ? { subtitle } : {}),
    });
  }

  return items;
}

// Pagination links only. Series rows link to /manhwa/<slug>/96, and that trailing
// number reads as a page number, which paginates forever.
export function hasNextPage($: CheerioAPI, currentPage: number): boolean {
  return $("a[href*='/list-manga'], a[href*='/manga-list']")
    .toArray()
    .some((element) => {
      const path = ($(element).attr("href") ?? "").split("?")[0] ?? "";
      const match = /\/(\d+)\/?$/.exec(path);
      return match?.[1] !== undefined && Number(match[1]) > currentPage;
    });
}

export function parseMangaDetails($: CheerioAPI, mangaId: string, domain: string): SourceManga {
  const primaryTitle = $("h1").first().text().trim() || mangaId;

  const thumbnailUrl =
    $("img.img-responsive[src*='/manga/'], div.story_avatar img, div.detail_avatar img")
      .first()
      .attr("src") ??
    $("meta[property='og:image']").attr("content") ??
    "";

  const synopsis =
    $("div.story-detail-info, div.summary_content, div#summary, div.detail_reviewContent")
      .first()
      .text()
      .trim() ||
    $("meta[name='description']").attr("content")?.trim() ||
    "";

  // Info rows are `div.item` pairs of `div.info_label` and `div.info_value`. Scoping
  // to them matters: the nav menu on every page also links to every genre.
  const infoValue = (label: string) =>
    $("div.detail_listInfo div.item")
      .filter((_, item) => $("div.info_label", item).text().trim().toLowerCase() === label)
      .first()
      .find("div.info_value");

  const people = (label: string): string | undefined => {
    const value = infoValue(label);
    const links = $("a", value)
      .toArray()
      .map((element) => $(element).text().trim());
    const names = (links.length ? links : [value.text().trim()]).filter(
      (name) => name && !/^updating$/i.test(name),
    );
    return names.length ? names.join(", ") : undefined;
  };

  const tags: Tag[] = [];
  for (const element of $("a[href*='/manga-list/']", infoValue("categories")).toArray()) {
    const id = $(element).attr("href")?.replace(/\/+$/, "").split("/").pop();
    const title = $(element).text().trim();
    if (id && title && !tags.some((tag) => tag.id === id)) {
      tags.push({ id, title });
    }
  }
  const tagGroups: TagSection[] = tags.length ? [{ id: "genres", title: "Genres", tags }] : [];

  // The row separates names with a slash, sometimes without the spaces around it, and on some titles with commas
  // instead. Commas also appear inside a name, so they only count when the row has no slash at all.
  const otherNames = infoValue("other name").text().trim();
  const secondaryTitles = otherNames
    .split(otherNames.includes("/") ? "/" : ",")
    .map((name) => name.trim())
    .filter((name, index, names) => {
      const key = name.toLowerCase();
      return (
        name &&
        key !== primaryTitle.toLowerCase() &&
        names.findIndex((other) => other.toLowerCase() === key) === index
      );
    });

  const author = people("author");
  const artist = people("artist");
  const status = infoValue("status").text().trim() || undefined;

  return {
    mangaId,
    mangaInfo: {
      primaryTitle,
      secondaryTitles,
      thumbnailUrl,
      synopsis,
      contentRating: ContentRating.ADULT,
      shareUrl: `${domain}/manhwa/${mangaId}`,
      ...(author ? { author } : {}),
      ...(artist ? { artist } : {}),
      ...(status ? { status } : {}),
      ...(tagGroups.length ? { tagGroups } : {}),
    },
  };
}

// Chapter rows give the day only, as DD-MM-YYYY, which `new Date` misreads or rejects.
function parseChapterDate(text: string): Date | undefined {
  const match = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(text.trim());
  return match
    ? new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])))
    : undefined;
}

// The detail page carries the whole chapter list, newest first. Chapter slugs are
// not uniform within one title (`chapter-12`, `chap-152`, `chap-129-5`), so rows
// are matched by their class, not by the slug.
export function parseChapters($: CheerioAPI, sourceManga: SourceManga): Chapter[] {
  const chapters: Chapter[] = [];
  const seen = new Set<string>();

  for (const element of $("a.chapter_num[href]").toArray()) {
    const href = $(element).attr("href")?.split("?")[0]?.replace(/\/+$/, "");
    const parts = href?.split("/") ?? [];
    const chapterId = parts.pop();
    // "Related" rails link to chapters of other titles.
    if (!href || !chapterId || seen.has(chapterId) || parts.pop() !== sourceManga.mangaId) {
      continue;
    }
    seen.add(chapterId);

    const title = $(element).text().trim();
    const slugNumber = /(\d+)(?:-(\d+))?$/.exec(chapterId);
    const chapNum = Number(
      /chapter\s+(\d+(?:\.\d+)?)/i.exec(title)?.[1] ??
        (slugNumber ? `${slugNumber[1]}${slugNumber[2] ? `.${slugNumber[2]}` : ""}` : NaN),
    );

    const publishDate = parseChapterDate($(element).siblings("p.chapter_info").first().text());

    chapters.push({
      chapterId,
      sourceManga,
      langCode: "en",
      chapNum: isNaN(chapNum) ? chapters.length + 1 : chapNum,
      ...(title ? { title } : {}),
      ...(publishDate ? { publishDate } : {}),
    });
  }

  return chapters;
}

export function parseChapterPages($: CheerioAPI, html: string): string[] {
  const pages: string[] = [];

  // Page URLs are base64 inside an inline script, so they appear neither as text nor as
  // <img> tags. Document order is reading order.
  for (const candidate of html.match(/[A-Za-z0-9+/]{60,}={0,2}/g) ?? []) {
    const decoded = Application.base64Decode(candidate);
    if (typeof decoded !== "string") {
      continue;
    }

    const url = decoded.trim();
    if (/\/chapters\/.+\.(?:jpg|jpeg|png|webp)$/i.test(url) && !pages.includes(url)) {
      pages.push(url);
    }
  }

  if (pages.length > 0) {
    return pages;
  }

  // Some chapters are still served with the images in the markup.
  for (const element of $("div#chapter_boxImages img, img.image-chapter").toArray()) {
    const source = ($(element).attr("src") ?? $(element).attr("data-src") ?? "").trim();
    if (source && !pages.includes(source)) {
      pages.push(source);
    }
  }

  return pages;
}
