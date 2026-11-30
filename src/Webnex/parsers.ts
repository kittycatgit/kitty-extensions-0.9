/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  ContentRating,
  type SearchResultItem,
  type SourceManga,
  type Tag,
  type TagSection,
} from "@paperback/types";
import type { Cheerio, CheerioAPI } from "cheerio";
import type { Element } from "domhandler";

import { CHAPTERS_PER_PAGE, DOMAIN, KINDS, seriesUrl } from "./models";

// An empty imageUrl empties the whole row, so point coverless titles at a path
// the host will not serve and let the app draw its placeholder.
const MISSING_COVER = `${DOMAIN}/apple-icon.png`;

const KIND_NAMES = new Set(KINDS.map((kind) => kind.title.toLowerCase()));

const CHAPTER_LABEL = /^ch\.?\s*[\d.]+/i;

// A selector no markup can match, for a typed empty selection.
const NOTHING = "webnex-no-such-element";

// Genre and tag names carry spaces and apostrophes, which ids may not; percent
// encoding is reversible and only uses characters the bridge accepts.
export function idOf(name: string): string {
  return encodeURIComponent(name).replace(
    /[!'()*~]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function nameOf(id: string): string {
  return decodeURIComponent(id);
}

export function slugOf(href: string): string {
  return (href ?? "").split(/[?#]/)[0]!.replace(/\/$/, "").split("/").pop()!.trim();
}

function absolute(url: string): string {
  const trimmed = url.trim();

  if (trimmed.startsWith("//")) {
    return `https:${trimmed}`;
  }

  return trimmed.startsWith("/") ? `${DOMAIN}${trimmed}` : trimmed;
}

function text(node: Cheerio<Element>): string {
  return Application.decodeHTMLEntities(node.text().replace(/\s+/g, " ").trim());
}

// React streams each Suspense boundary as an empty <template id="P:x"> whose
// markup lands later in <div hidden id="S:x">, so a node's children can sit
// anywhere in the document. This follows the placeholders.
export function resolved($: CheerioAPI, root: Cheerio<Element>, selector: string): Element[] {
  const found = root.find(selector).toArray();
  const queue = root.find('template[id^="P:"]').toArray();
  const visited = new Set<string>();

  while (queue.length > 0) {
    const id = ($(queue.shift()!).attr("id") ?? "").slice(2);

    if (!id || visited.has(id)) {
      continue;
    }

    visited.add(id);

    const chunk = $(`div[hidden][id="S:${id}"]`);
    found.push(...chunk.find(selector).toArray());
    queue.push(...chunk.find('template[id^="P:"]').toArray());
  }

  return found;
}

function cover($: CheerioAPI, element: Element): string {
  const src = ($("img.cover-img", element).first().attr("src") ?? "").trim();

  return src ? absolute(src) : MISSING_COVER;
}

export type Card = SearchResultItem & {
  chapterId?: string;
  rank?: number;
  // "Manhwa", when the markup names it; home shelves do not.
  kind?: string;
  // "Ch.86", kept apart from the timestamp so a subtitle can be composed.
  chapterLabel?: string;
  when?: string;
  publishDate?: Date;
  // Whatever else the card prints, which on a home shelf is "90 readers".
  note?: string;
};

const UNITS: Record<string, number> = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
  mo: 30 * 24 * 60 * 60 * 1000,
  y: 365 * 24 * 60 * 60 * 1000,
};

// The latest shelf and a chapter's alternate uploads print "2d ago" and no
// exact stamp, so the date is reconstructed from what the reader is shown.
export function relativeDate(value: string): Date | undefined {
  const trimmed = value.trim();

  if (/^(just now|now)$/i.test(trimmed)) {
    return new Date();
  }

  const match = /^(\d+)\s*(mo|[smhdwy])\w*\s+ago$/i.exec(trimmed);
  const unit = match ? UNITS[match[2]!.toLowerCase()] : undefined;

  return match && unit ? new Date(Date.now() - Number(match[1]) * unit) : undefined;
}

function dateOf(node: Cheerio<Element>): Date | undefined {
  const stamp = node.attr("datetime") ?? node.attr("dateTime") ?? "";
  const parsed = new Date(stamp);

  return stamp && !isNaN(parsed.getTime()) ? parsed : undefined;
}

type CardMeta = Pick<Card, "kind" | "chapterLabel" | "when" | "publishDate" | "chapterId" | "note">;

// Reads the spans of a card's meta line, whatever order they come in: a type,
// a "Ch.N" label, and anything else the shelf prints, such as "90 readers".
function metaSpans(
  $: CheerioAPI,
  meta: Cheerio<Element>,
): Pick<CardMeta, "kind" | "chapterLabel" | "note"> {
  let kind: string | undefined;
  let chapterLabel: string | undefined;
  let note: string | undefined;

  for (const span of meta.find("span").toArray()) {
    const value = text($(span));

    if (!value) {
      continue;
    }

    if (CHAPTER_LABEL.test(value)) {
      chapterLabel ??= value;
    } else if (KIND_NAMES.has(value.toLowerCase())) {
      kind ??= value;
    } else {
      note ??= value;
    }
  }

  return {
    ...(kind ? { kind } : {}),
    ...(chapterLabel ? { chapterLabel } : {}),
    ...(note ? { note } : {}),
  };
}

// The latest shelf lists a card's two newest chapters in a <ul> with relative
// times; every other listing prints one <p> with the type and an exact date.
function cardMeta($: CheerioAPI, element: Element): CardMeta {
  const latest = $("ul.card-chapters a", element).first();

  if (latest.length > 0) {
    const label = text(latest.find("span.card-ch-label"));
    const when = text(latest.find("span.card-ch-time"));
    const chapterId = slugOf(latest.attr("href") ?? "");

    return {
      ...(label ? { chapterLabel: label } : {}),
      ...(when ? { when } : {}),
      ...(chapterId ? { chapterId } : {}),
    };
  }

  const meta = $("p.card-meta", element).first();
  const time = meta.find("time").first();
  const published = dateOf(time);

  return {
    ...metaSpans($, meta),
    ...(text(time) ? { when: text(time) } : {}),
    ...(published ? { publishDate: published } : {}),
  };
}

export function parseCards($: CheerioAPI, root: Cheerio<Element>): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();

  for (const element of resolved($, root, "li.card-item")) {
    const mangaId = slugOf($("a.card-link", element).first().attr("href") ?? "");
    const title = text($("h3.card-title", element).first());

    if (!mangaId || !title || seen.has(mangaId)) {
      continue;
    }

    seen.add(mangaId);

    const meta = cardMeta($, element);
    const rank = Number(text($("span.card-rank", element).first()));

    cards.push({
      mangaId,
      title,
      imageUrl: cover($, element),
      ...meta,
      ...(Number.isFinite(rank) && rank > 0 ? { rank } : {}),
    });
  }

  return cards.sort((left, right) => (left.rank ?? Infinity) - (right.rank ?? Infinity));
}

// The sidebar's "Just added" and "Finished" panels, which are plain rows
// rather than cards and do name the type.
export function parseSideList($: CheerioAPI, tab: RegExp): Card[] {
  const panels = resolved(
    $,
    $.root() as unknown as Cheerio<Element>,
    "div.side-tabs button[role=tab]",
  );
  const button = panels.find((element) => tab.test(text($(element))));
  const panelId = button ? ($(button).attr("aria-controls") ?? "") : "";
  const panel = $(
    panelId ? `#${panelId.replace(/([^\w-])/g, "\\$1")}` : NOTHING,
  ) as Cheerio<Element>;
  const cards: Card[] = [];
  const seen = new Set<string>();

  for (const element of resolved($, panel, "a.side-row")) {
    const mangaId = slugOf($(element).attr("href") ?? "");
    const title = text($("span.side-title", element).first());

    if (!mangaId || !title || seen.has(mangaId)) {
      continue;
    }

    seen.add(mangaId);

    const meta = $("span.side-meta", element).first();
    const time = meta.find("time").first();
    const published = dateOf(time);

    cards.push({
      mangaId,
      title,
      imageUrl: cover($, element),
      ...metaSpans($, meta),
      ...(text(time) ? { when: text(time) } : {}),
      ...(published ? { publishDate: published } : {}),
    });
  }

  return cards;
}

// The heading id is what the markup labels the shelf with, but the favourites
// shelf is renamed for a signed-in reader, so fall back to its text.
export function homeSection($: CheerioAPI, heading: string, match?: RegExp): Cheerio<Element> {
  const byId = $(`section[aria-labelledby="${heading}"]`).first();

  if (byId.length > 0 || !match) {
    return byId;
  }

  for (const element of $("section.home-section h2[id]").toArray()) {
    if (match.test(text($(element)))) {
      return $(element).closest("section.home-section") as Cheerio<Element>;
    }
  }

  return $(NOTHING);
}

export function parseGenreCloud($: CheerioAPI): Tag[] {
  const genres: Tag[] = [];

  for (const element of $("ul.genre-cloud a.chip").toArray()) {
    const name = text($(element));

    if (name && !genres.some((genre) => genre.title === name)) {
      genres.push({ id: idOf(name), title: name });
    }
  }

  return genres;
}

// The group directory, busiest first, for the hidden-groups picker.
export function parseGroupNames($: CheerioAPI): string[] {
  const names: string[] = [];

  for (const element of resolved(
    $,
    $.root() as unknown as Cheerio<Element>,
    "span.group-card-name",
  )) {
    const name = text($(element));

    if (name && !names.includes(name)) {
      names.push(name);
    }
  }

  return names;
}

// The listing renders its failure inline rather than failing the request.
export function catalogError($: CheerioAPI): string | undefined {
  const notice = text(
    $("section.browse p.notice-error, section.browse .notice.notice-error").first(),
  );

  return /could not load/i.test(notice) ? notice : undefined;
}

function ratingOf(label: string, tags: string[]): ContentRating {
  if (
    /^18\+$|erotica/i.test(label) ||
    tags.some((tag) => /^(\+18|18\+|adult|smut|hentai|pornographic|erotica)$/i.test(tag))
  ) {
    return ContentRating.ADULT;
  }

  if (/suggestive/i.test(label) || tags.some((tag) => /^(mature|ecchi|gore)$/i.test(tag))) {
    return ContentRating.MATURE;
  }

  return ContentRating.EVERYONE;
}

// Everything the page streams after the first flush, as one decoded string.
export function flightPayload(html: string): string {
  let payload = "";

  for (const match of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try {
      payload += JSON.parse(match[1]!) as string;
    } catch {
      // A chunk that is not a string holds no markup.
    }
  }

  return payload;
}

// The details panel prints a dozen tags and keeps the rest behind "+N more";
// the full lists are the panel's props.
function hiddenTags(payload: string): string[] {
  const lists =
    /"className":"detail-list","children":\[\["\$","\$L\w+",null,(\{"genres":\[[^\]]*\],"tags":\[[^\]]*\]\})/.exec(
      payload,
    );

  if (!lists) {
    return [];
  }

  const { genres, tags } = JSON.parse(lists[1]!) as { genres: string[]; tags: string[] };

  return [...genres, ...tags];
}

export function parseSeries($: CheerioAPI, mangaId: string, html = ""): SourceManga {
  const title = text($("h1.series-title").first());

  if (!title) {
    throw new Error(`webnex.cc returned no series page for ${mangaId}.`);
  }

  const secondaryTitles = $("span.series-alt-name")
    .toArray()
    .map((element) => text($(element)))
    .filter((name, index, all) => name && name !== title && all.indexOf(name) === index);

  let author: string | undefined;
  let artist: string | undefined;

  for (const element of $("p.series-credits > span").toArray()) {
    const names = $("a", element)
      .toArray()
      .map((link) => text($(link)))
      .filter(Boolean)
      .join(", ");
    const label = text($(element));

    if (/^art by/i.test(label)) {
      artist = names;
    } else if (/^by/i.test(label)) {
      author = names;
    }
  }

  const facts = $("ul.series-badges").first();
  const status = text(facts.find("li.series-badge.is-info"));
  const kind = text(facts.find('a[href*="kind="]'));
  const year = text(facts.find('a[href*="from="]'));
  const plain = facts
    .find("li.series-badge:not(.is-info)")
    .toArray()
    .map((element) => text($(element)));
  const ratingLabel = plain.find((value) => /^(18\+|erotica|suggestive|safe)$/i.test(value)) ?? "";
  const language = plain.find((value) => value && value !== ratingLabel);

  const genres: Tag[] = [];
  const tags: Tag[] = [];
  const add = (list: Tag[], name: string): void => {
    if (name && ![...genres, ...tags].some((tag) => tag.title === name)) {
      list.push({ id: idOf(name), title: name });
    }
  };

  for (const element of $("dl.detail-list a.chip").toArray()) {
    const href = $(element).attr("href") ?? "";

    if (/[?&]genre=/.test(href)) {
      add(genres, text($(element)));
    } else if (/[?&]tag=/.test(href)) {
      add(tags, text($(element)));
    }
  }

  const payload = flightPayload(html);

  for (const name of hiddenTags(payload)) {
    add(tags, name);
  }

  const tagGroups: TagSection[] = [];

  if (genres.length > 0) {
    tagGroups.push({ id: "genres", title: "Genres", tags: genres });
  }

  if (tags.length > 0) {
    tagGroups.push({ id: "tags", title: "Tags", tags });
  }

  // A page that streams its hero carries the cover only in the payload.
  const thumbnail =
    ($("header.series-top img.cover-img").first().attr("src") ?? "").trim() ||
    (/"src":"(https:\/\/images\.webnex\.cc\/catalog\/v1\/covers\/[^"]+)"[^}]*"className":"cover-img"/.exec(
      payload,
    )?.[1] ??
      "");
  const additionalInfo: Record<string, string> = {};

  for (const [key, value] of [
    ["Type", kind],
    ["Year", year],
    ["Language", language ?? ""],
    ["Chapters", text($("span.cover-chapters strong").first())],
  ]) {
    if (value) {
      additionalInfo[key!] = value;
    }
  }

  return {
    mangaId,
    mangaInfo: {
      primaryTitle: title,
      secondaryTitles,
      thumbnailUrl: thumbnail ? absolute(thumbnail) : MISSING_COVER,
      ...(thumbnail ? { bannerUrl: absolute(thumbnail) } : {}),
      synopsis: text($("div.series-desc").first()),
      contentRating: ratingOf(
        ratingLabel,
        [...genres, ...tags].map((tag) => tag.title),
      ),
      contentType: "comic",
      ...(status ? { status } : {}),
      ...(author ? { author } : {}),
      ...(artist ? { artist } : {}),
      ...(tagGroups.length > 0 ? { tagGroups } : {}),
      ...(Object.keys(additionalInfo).length > 0 ? { additionalInfo } : {}),
      shareUrl: seriesUrl(mangaId),
    },
  };
}

export type ChapterRow = {
  chapterId: string;
  number: number;
  title?: string;
  group?: string;
  published?: Date;
  official?: boolean;
  likes?: number;
};

// One upload of one chapter. The site shows the pick it rates best and keeps
// the rest behind a switcher, so every group is in the payload, not the markup.
export type ChapterSource = {
  chapterId: string;
  group: string;
  official: boolean;
  person: boolean;
  // The site's own flag on an upload it is not happy with.
  degraded: boolean;
  likes: number;
  when: string;
};

type PayloadSource = {
  href?: string;
  name?: string;
  person?: boolean;
  official?: boolean;
  degraded?: boolean;
  likes?: number;
  time?: string;
};

function sourceOf(raw: PayloadSource): ChapterSource | undefined {
  const chapterId = slugOf(raw.href ?? "");
  const group = (raw.name ?? "").trim();

  return chapterId && group
    ? {
        chapterId,
        group,
        official: raw.official === true,
        person: raw.person === true,
        degraded: raw.degraded === true,
        likes: typeof raw.likes === "number" ? raw.likes : 0,
        when: raw.time ?? "",
      }
    : undefined;
}

// Each switcher is one flat object per chapter; no source object nests, so the
// braces and brackets can be matched without a parser.
const SOURCE_LIST =
  /"label":"([^"]*)","current":(\{[^{}]*\}),"fallback":(?:true|false),"choices":(\[[^[\]]*\])/g;

export function parseChapterSources(payload: string): Map<number, ChapterSource[]> {
  const byNumber = new Map<number, ChapterSource[]>();

  for (const match of payload.matchAll(SOURCE_LIST)) {
    // The label reads "Ch.86"; the bare number is what a chapter sorts on.
    const number = Number(/([\d.]+)\s*$/.exec(match[1]!.replace(/^ch\.?\s*/i, ""))?.[1] ?? NaN);

    if (!Number.isFinite(number)) {
      continue;
    }

    let current: PayloadSource;
    let choices: PayloadSource[];

    try {
      current = JSON.parse(match[2]!) as PayloadSource;
      choices = JSON.parse(match[3]!) as PayloadSource[];
    } catch {
      continue;
    }

    const sources = [current, ...choices]
      .map(sourceOf)
      .filter((source): source is ChapterSource => source !== undefined);

    if (sources.length > 0) {
      byNumber.set(number, [...(byNumber.get(number) ?? []), ...sources]);
    }
  }

  return byNumber;
}

export function parseChapterRows($: CheerioAPI): { rows: ChapterRow[]; total: number } {
  const rows: ChapterRow[] = [];

  for (const element of resolved($, $("ol.ch-list").first(), "li.ch-row")) {
    // A row still loading when the page flushed is itself made of
    // placeholders, so every field goes through the resolver.
    const row = $(element);
    const field = (selector: string): Cheerio<Element> => $(resolved($, row, selector)).first();
    const chapterId = slugOf(field("a.ch-link").attr("href") ?? "");
    // The number sits behind a visual "Ch." and a screen-reader "Chapter" label.
    const number = Number(/([\d.]+)\s*$/.exec(text(field("span.ch-num")))?.[1] ?? NaN);

    if (!chapterId || !Number.isFinite(number)) {
      continue;
    }

    const titleNode = field("span.ch-title");
    const title = titleNode.hasClass("is-plain") ? "" : text(titleNode);
    // One uploader shows as a credit; several show as a source picker. Only a
    // badge next to that name is this upload's: the picker holds the others'.
    const nameNode = field("span.ch-credit-group, span.ch-source-name");
    const group = text(nameNode);
    const official = nameNode.next("span.verified-mark").length > 0;
    const stamp = field("time.ch-time").attr("datetime") ?? "";
    const published = new Date(stamp);

    rows.push({
      chapterId,
      number,
      official,
      ...(title ? { title } : {}),
      ...(group ? { group } : {}),
      ...(stamp && !isNaN(published.getTime()) ? { published } : {}),
    });
  }

  // No total is printed any more; the pager's last page number says how many pages there are.
  const section = $("section#chapters").first();
  const lastPage = Math.max(
    0,
    ...resolved(
      $,
      section.length ? section : ($.root() as unknown as Cheerio<Element>),
      "ol.pagination-pages li",
    )
      .map((li) => Number(text($(li))))
      .filter((n) => Number.isFinite(n)),
  );

  return { rows, total: lastPage > 1 ? lastPage * CHAPTERS_PER_PAGE : rows.length };
}

export function parsePages(body: string): { pages: string[]; message?: string } {
  const payload = JSON.parse(body) as { pages?: unknown; message?: string };
  const pages: string[] = [];

  for (const page of Array.isArray(payload.pages) ? payload.pages : []) {
    if (typeof page === "string" && page.trim()) {
      pages.push(absolute(page));
    }
  }

  return { pages, ...(payload.message ? { message: payload.message } : {}) };
}

export type Taxonomy = { genres: Tag[]; tags: Tag[] };

// The action streams RSC lines; the list is the one keyed "1:".
export function parseTaxonomy(body: string, limit: number): Taxonomy {
  const line = body.split("\n").find((entry) => entry.startsWith("1:"));

  if (!line) {
    throw new Error("webnex.cc returned no genre list.");
  }

  const payload = JSON.parse(line.slice(2)) as {
    genres?: Array<{ name: string; count: number }>;
    tags?: Array<{ name: string; count: number }>;
  };

  const pick = (entries: Array<{ name: string; count: number }> = []): Tag[] => {
    const tags: Tag[] = [];

    for (const entry of [...entries].sort((a, b) => b.count - a.count)) {
      const name = entry.name.trim();

      if (name && !tags.some((tag) => tag.title === name)) {
        tags.push({ id: idOf(name), title: name });
      }

      if (tags.length >= limit) {
        break;
      }
    }

    return tags.sort((a, b) => a.title.localeCompare(b.title));
  };

  return { genres: pick(payload.genres), tags: pick(payload.tags) };
}
