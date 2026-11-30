/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { DiscoverSectionType } from "@paperback/types";

export const DOMAIN = "https://webnex.cc";

export const seriesUrl = (mangaId: string, page = 1, source?: string): string => {
  const params = [
    page > 1 ? `page=${page}` : "",
    source ? `source=${encodeURIComponent(source)}` : "",
  ]
    .filter(Boolean)
    .join("&");

  return `${DOMAIN}/manga/${mangaId}${params ? `?${params}` : ""}`;
};

export const readUrl = (chapterId: string): string => `${DOMAIN}/read/${chapterId}`;

export const pagesUrl = (chapterId: string): string => `${readUrl(chapterId)}/pages`;

export const homeUrl = (query = ""): string => `${DOMAIN}/${query ? `?${query}` : ""}`;

export const browseUrl = (query = ""): string => `${DOMAIN}/browse${query ? `?${query}` : ""}`;

export const groupsUrl = (page = 1): string =>
  `${DOMAIN}/groups?sort=chapters${page > 1 ? `&page=${page}` : ""}`;

export const CHAPTERS_PER_PAGE = 50;

export const SEEN_LIMIT = 360;

export type TriState = Record<string, "included" | "excluded">;

export type WebnexMetadata = {
  page?: number;
  completed?: boolean;
  seen?: string[];
  kinds?: string[];
  statuses?: string[];
  demographics?: string[];
  languages?: string[];
  // The site takes one `rated` value per allowed rating, not a ceiling.
  rated?: string[];
  genres?: TriState;
  tags?: TriState;
  matchAny?: boolean;
  from?: string;
  to?: string;
  chapters?: string;
  author?: string;
  artist?: string;
  studio?: string;
};

export const SORTS = [
  { id: "coverage", label: "Most sources" },
  { id: "updated", label: "Latest update" },
  { id: "year_newest", label: "Newest releases" },
  { id: "year_oldest", label: "Oldest releases" },
  { id: "title", label: "Title A-Z" },
];

export const KINDS = [
  { id: "manga", title: "Manga" },
  { id: "manhwa", title: "Manhwa" },
  { id: "manhua", title: "Manhua" },
];

export const STATUSES = [
  { id: "ongoing", title: "Ongoing" },
  { id: "completed", title: "Completed" },
  { id: "hiatus", title: "On hiatus" },
  { id: "cancelled", title: "Cancelled" },
];

export const DEMOGRAPHICS = [
  { id: "shounen", title: "Shounen" },
  { id: "shoujo", title: "Shoujo" },
  { id: "seinen", title: "Seinen" },
  { id: "josei", title: "Josei" },
];

// Checkboxes on the site: each ticked rating is included, and sending none
// leaves the site's own default, which hides erotica and 18+.
export const RATINGS = [
  { id: "safe", title: "Safe" },
  { id: "suggestive", title: "Suggestive" },
  { id: "erotica", title: "Erotica" },
  { id: "pornographic", title: "18+" },
];

export const SAFE_RATINGS = ["safe", "suggestive"];

export const ALL_RATINGS = RATINGS.map((rating) => rating.id);

export const LANGUAGES = [
  { id: "ja", title: "Japanese" },
  { id: "ko", title: "Korean" },
  { id: "zh", title: "Chinese" },
  { id: "zh-hk", title: "Chinese (Hong Kong)" },
];

const year = new Date().getFullYear();

// The site's own year buttons, which only fill the from/to pair.
export const YEAR_PRESETS = [
  { id: "", title: "Any year", from: "", to: "" },
  { id: "this", title: "This year", from: String(year), to: "" },
  { id: "recent", title: "Last 5 years", from: String(year - 4), to: "" },
  { id: "2010s", title: "2010s", from: "2010", to: "2019" },
  { id: "2000s", title: "2000s", from: "2000", to: "2009" },
  { id: "old", title: "Before 2000", from: "", to: "1999" },
];

// "Readable now" is the site's wording for at least one chapter.
export const CHAPTER_PRESETS = [
  { id: "", title: "Any", chapters: "" },
  { id: "1", title: "Readable now", chapters: "1" },
  { id: "10", title: "10 or more", chapters: "10" },
  { id: "50", title: "50 or more", chapters: "50" },
  { id: "100", title: "100 or more", chapters: "100" },
  { id: "200", title: "200 or more", chapters: "200" },
];

export const POPULAR_PERIODS = [
  { id: "day", title: "Today", query: "popular=day" },
  { id: "week", title: "This week", query: "" },
  { id: "month", title: "This month", query: "popular=month" },
];

export type ChapterMode = "group" | "chapter";

export const CHAPTER_MODES = [
  { id: "group", title: "One per group" },
  { id: "chapter", title: "One per chapter" },
];

export const SETTINGS = {
  rated: "rated",
  types: "types",
  excludedGenres: "excludedGenres",
  sections: "sections",
  popularPeriod: "popularPeriod",
  chapterMode: "chapterMode",
  hiddenGroups: "hiddenGroups",
  extraHidden: "extraHidden",
  preferredGroups: "preferredGroups",
  extraPreferred: "extraPreferred",
  markOfficial: "markOfficial",
} as const;

export type Row = {
  id: string;
  title: string;
  type: DiscoverSectionType;
  subtitle?: string;
  // `home` reads a shelf off the home page, `side` one of its two tab panels,
  // `browse` pages through /browse, and `chips` is a row of filter links.
  source:
    | { kind: "home"; heading: string; match?: RegExp }
    | { kind: "side"; tab: RegExp }
    | { kind: "browse"; query: string }
    | { kind: "chips" };
};

// The reader's order, top to bottom. Popular's period is a setting because a
// discover section carries no control of its own in 0.9.
export const ROWS: Row[] = [
  {
    id: "trending",
    title: "Recently popular",
    type: DiscoverSectionType.featured,
    source: { kind: "home", heading: "trending-heading", match: /recently popular/i },
  },
  {
    id: "popular",
    title: "Popular",
    type: DiscoverSectionType.simpleCarousel,
    source: { kind: "home", heading: "popular-heading", match: /^popular/i },
  },
  {
    id: "favourites",
    title: "Readers' favourites",
    type: DiscoverSectionType.prominentCarousel,
    // The heading reads "Your taste" for a signed-in reader.
    source: { kind: "home", heading: "taste-heading", match: /readers.? favourites|your taste/i },
  },
  {
    id: "new",
    title: `New in ${year}`,
    type: DiscoverSectionType.simpleCarousel,
    source: { kind: "browse", query: `from=${year}` },
  },
  {
    id: "latest",
    title: "Latest updates",
    type: DiscoverSectionType.chapterUpdates,
    source: { kind: "home", heading: "latest-heading", match: /latest updates/i },
  },
  {
    id: "kinds",
    title: "Browse by type",
    type: DiscoverSectionType.genres,
    source: { kind: "chips" },
  },
  {
    id: "finished",
    title: "Finished",
    type: DiscoverSectionType.simpleCarousel,
    source: { kind: "side", tab: /finished/i },
  },
  {
    id: "added",
    title: "Just added",
    type: DiscoverSectionType.simpleCarousel,
    source: { kind: "side", tab: /just added/i },
  },
  {
    id: "sources",
    title: "On the most sources",
    type: DiscoverSectionType.simpleCarousel,
    source: { kind: "browse", query: "" },
  },
  {
    id: "genres",
    title: "Genres",
    type: DiscoverSectionType.genres,
    source: { kind: "home", heading: "genres-heading", match: /^genres$/i },
  },
];
