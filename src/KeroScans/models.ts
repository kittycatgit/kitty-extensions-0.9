/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { DiscoverSectionType } from "@paperback/types";

export const DOMAIN = "https://keroscans.net";

// Every series and chapter url kept its shape through the site's rebuild, so
// titles already in the library still resolve.
export const SERIES_PATH = "series/comic";

export type Option = { id: string; title: string };

export type KeroCard = {
  slug: string;
  title: string;
  cover: string;
  kind?: string;
  status?: string;
  chapters: { id: string; label: string; date?: Date }[];
};

export type KeroSlide = {
  slug: string;
  title: string;
  cover: string;
  kind?: string;
  chapters?: string;
  genres: string[];
};

export type KeroChapterRow = {
  number: number;
  label: string;
  date?: Date;
  paid: boolean;
  price?: string;
};

export type KeroSeries = {
  title: string;
  altTitles: string[];
  description: string;
  cover: string;
  genres: string[];
  authors: string[];
  kind?: string;
  status?: string;
  chapterCount?: number;
};

export type KeroTaxonomy = {
  genres: Option[];
  tags: Option[];
  years: string[];
};

export type KeroFilters = {
  genre?: string[];
  tag?: string[];
  type?: string;
  status?: string;
  demographic?: string;
  format?: string;
  rating?: string;
  year?: string;
  sort?: string;
};

export type KeroMetadata = KeroFilters & { page?: number };

export const SORTS: Option[] = [
  { id: "latest", title: "Latest updated" },
  { id: "added", title: "Recently added" },
  { id: "popular", title: "Most popular" },
  { id: "title_asc", title: "Title A–Z" },
  { id: "title_desc", title: "Title Z–A" },
  { id: "year", title: "Release year" },
];

export const TYPES: Option[] = [
  { id: "manga", title: "Manga" },
  { id: "manhwa", title: "Manhwa" },
  { id: "manhua", title: "Manhua" },
];

export const STATUSES: Option[] = [
  { id: "ongoing", title: "Ongoing" },
  { id: "completed", title: "Completed" },
  { id: "hiatus", title: "Hiatus" },
  { id: "cancelled", title: "Cancelled" },
];

export const DEMOGRAPHICS: Option[] = [
  { id: "shounen", title: "Shounen" },
  { id: "shoujo", title: "Shoujo" },
  { id: "seinen", title: "Seinen" },
  { id: "josei", title: "Josei" },
];

export const FORMATS: Option[] = [
  { id: "serialized", title: "Serialized" },
  { id: "one_shot", title: "One shot" },
];

export const RATINGS: Option[] = [
  { id: "all_ages", title: "All ages" },
  { id: "teen", title: "Teen" },
  { id: "mature", title: "Mature" },
  { id: "adult", title: "Adult" },
  { id: "unrated", title: "Unrated" },
];

export type Rail = {
  id: string;
  title: string;
  type: DiscoverSectionType;
  source:
    | { kind: "featured" }
    | { kind: "ranking"; period: string }
    | { kind: "updates" }
    | { kind: "browse"; query: string }
    | { kind: "types" };
};

// The site's own front page runs Featured, Popular today, then Latest updates,
// and a featured carousel of new chapters would bury what the site promotes.
export const RAILS: Rail[] = [
  {
    id: "featured",
    title: "Featured",
    type: DiscoverSectionType.featured,
    source: { kind: "featured" },
  },
  {
    id: "popular",
    title: "Popular today",
    type: DiscoverSectionType.prominentCarousel,
    source: { kind: "ranking", period: "daily" },
  },
  {
    id: "latest",
    title: "Latest updates",
    type: DiscoverSectionType.chapterUpdates,
    source: { kind: "updates" },
  },
  {
    id: "added",
    title: "Recently added",
    type: DiscoverSectionType.simpleCarousel,
    source: { kind: "browse", query: "sort=added" },
  },
  {
    id: "completed",
    title: "Completed",
    type: DiscoverSectionType.simpleCarousel,
    source: { kind: "browse", query: "status=completed" },
  },
  {
    id: "types",
    title: "Types",
    type: DiscoverSectionType.genres,
    source: { kind: "types" },
  },
];
