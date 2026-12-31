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

export const HOME_SECTIONS = [
  {
    id: "popular_week",
    title: "Popular This Week",
    order: "popular",
    type: DiscoverSectionType.featured,
  },
  {
    id: "recently_updated",
    title: "Latest Updates",
    order: "latest",
    type: DiscoverSectionType.chapterUpdates,
  },
  {
    id: "new_series",
    title: "New on MadaraDex",
    order: "new",
    type: DiscoverSectionType.simpleCarousel,
  },
  {
    id: "popular_day",
    title: "Popular Today",
    order: "popular_day",
    type: DiscoverSectionType.simpleCarousel,
  },
  {
    id: "popular_month",
    title: "Popular This Month",
    order: "popular_month",
    type: DiscoverSectionType.simpleCarousel,
  },
  {
    id: "most_popular",
    title: "All-Time Popular",
    order: "views",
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
const PAGE_HANDLE = /^(https:\/\/madaradex\.org\/title\/[^?#]+\/)\?mdxr_page=(\d+)$/;

export function pageHandle(chapterUrl: string, index: number): string {
  return `${chapterUrl}?mdxr_page=${index}`;
}

export function parsePageHandle(url: string): { chapterUrl: string; index: number } | undefined {
  const match = PAGE_HANDLE.exec(url);
  return match ? { chapterUrl: match[1]!, index: Number(match[2]) } : undefined;
}
