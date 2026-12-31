/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { DiscoverSectionType, type SortingOption } from "@paperback/types";

export const DOMAIN = "https://madaradex.org";

export type GenreStates = Record<string, "included" | "excluded">;

export type MadaraDexSearchMetadata = {
  genres?: GenreStates;
  match?: string;
  type?: string;
  status?: string;
  nsfw?: string;
  minRating?: string;
  author?: string;
  artist?: string;
  yearMin?: string;
  yearMax?: string;
  viewsMin?: string;
  viewsMax?: string;
  chaptersMin?: string;
  chaptersMax?: string;
};

export type PageMetadata = { page?: number; completed?: boolean };

export interface Card {
  postId: string;
  slug: string;
  title: string;
  imageUrl: string;
  rating: string;
  chapterId: string;
  chapterName: string;
  publishDate?: Date;
}

export const DEFAULT_SORT = "latest";

// Ids are the values of the site's own "Sort by" list.
export const SORTING_OPTIONS: SortingOption[] = [
  { id: "latest", label: "Latest update" },
  { id: "new", label: "Newest titles" },
  { id: "oldest", label: "Oldest titles" },
  { id: "popular_day", label: "Popular today" },
  { id: "popular", label: "Popular this week" },
  { id: "popular_month", label: "Popular this month" },
  { id: "views", label: "Most viewed" },
  { id: "rating", label: "Highest rated" },
  { id: "az", label: "Title A to Z" },
  { id: "za", label: "Title Z to A" },
];

export const GENRES_SECTION = "genres";

// The site's own front page, which answers in about two seconds; its sorted
// index takes ten to twenty for the same rows, so that is kept for paging only.
export const HOME_SECTIONS = [
  {
    id: "popular_week",
    title: "Popular This Week",
    order: "popular",
    shelf: '[data-popularity-shelf="week"]',
    type: DiscoverSectionType.featured,
  },
  {
    id: "recently_updated",
    title: "Latest Updates",
    order: "latest",
    shelf: "section.mdxr-shelf",
    type: DiscoverSectionType.chapterUpdates,
  },
  {
    id: "new_series",
    title: "New on MadaraDex",
    order: "new",
    shelf: "section.mdxr-new",
    type: DiscoverSectionType.simpleCarousel,
  },
];

export const TYPE_OPTIONS = ["Manga", "Manhwa", "Manhua", "Webtoon", "Other"].map((type) => ({
  id: type,
  title: type,
}));

export const STATUS_OPTIONS = [
  { id: "on-going", title: "Ongoing" },
  { id: "end", title: "Completed" },
  { id: "on-hold", title: "On hold" },
  { id: "canceled", title: "Cancelled" },
];

export const NSFW_OPTIONS = [
  { id: "exclude", title: "Exclude NSFW" },
  { id: "only", title: "Only NSFW" },
  { id: "uncensored", title: "Uncensored" },
];

export const RATING_OPTIONS = [
  { id: "3", title: "3+ / 5" },
  { id: "4", title: "4+ / 5" },
  { id: "4.5", title: "4.5+ / 5" },
];

export const MATCH_OPTIONS = [
  { id: "all", title: "All selected" },
  { id: "any", title: "Any selected" },
];

// A page the app asks for by chapter and number; the interceptor turns it into
// the encrypted image the live grant points at.

// A page is handed to the app as one of the site's own pictures, because the
// app draws what the site calls a picture and the encrypted page is served as
// a byte stream. The bytes are swapped for the real page on the way back.
//
// The handle carries a plain hex name for the chapter, never its path: the app
// re-encodes a percent-escaped query, and a path that comes back through that
// twice is no longer a path.
const PAGE_ASSET = `${DOMAIN}/wp-content/uploads/cropped-logo.png`;
const PAGE_HANDLE = /\?mdxr=([a-f0-9]{32})&p=(\d+)$/;
const CHAPTER_KEY = "madaradex.pages";
const CHAPTERS_KEPT = 40;

export function pageHandle(chapterUrl: string, index: number): string {
  const id = Application.crypto_md5Hash(chapterUrl);
  const kept = (Application.getState(CHAPTER_KEY) as Record<string, string> | undefined) ?? {};
  if (kept[id] !== chapterUrl) {
    const names = Object.keys(kept).slice(-CHAPTERS_KEPT);
    const next: Record<string, string> = {};
    for (const name of names) {
      next[name] = kept[name]!;
    }
    next[id] = chapterUrl;
    Application.setState(next, CHAPTER_KEY);
  }
  return `${PAGE_ASSET}?mdxr=${id}&p=${index}`;
}

export function parsePageHandle(url: string): { chapterUrl: string; index: number } | undefined {
  if (!url.startsWith(PAGE_ASSET)) {
    return undefined;
  }
  const match = PAGE_HANDLE.exec(url);
  if (!match) {
    return undefined;
  }
  const kept = (Application.getState(CHAPTER_KEY) as Record<string, string> | undefined) ?? {};
  const chapterUrl = kept[match[1]!];
  return chapterUrl ? { chapterUrl, index: Number(match[2]) } : undefined;
}
