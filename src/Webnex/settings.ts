/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  ButtonRow,
  Form,
  InputRow,
  LabelRow,
  Section,
  SelectRow,
  ToggleRow,
  type FormItemElement,
  type FormSectionElement,
} from "@paperback/types";
import { DiscoverSectionType } from "@paperback/types";
import * as cheerio from "cheerio";

import {
  ALL_RATINGS,
  CHAPTER_MODES,
  groupsUrl,
  KINDS,
  POPULAR_PERIODS,
  RATINGS,
  ROWS,
  SAFE_RATINGS,
  SETTINGS,
  type ChapterMode,
} from "./models";
import { nameOf, parseGroupNames } from "./parsers";

// Four pages of the busiest groups. The directory runs to ~360 pages, so a
// complete list is not a picker; the groups worth ranking are the loud ones.
const GROUP_PAGES = 4;

const GROUP_CACHE = "groupNames";

const GENRE_CACHE = "genreNames";

type Handler =
  | "ratedChanged"
  | "typesChanged"
  | "excludedChanged"
  | "sectionsChanged"
  | "hiddenChanged"
  | "preferredChanged";

function stored(key: string): unknown {
  return Application.getState(key);
}

function strings(key: string): string[] {
  const value = stored(key);

  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

// A name list the reader typed, which is the only way to fix an order.
function typed(key: string): string[] {
  const value = stored(key);

  return typeof value === "string"
    ? value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
    : [];
}

export function chapterMode(): ChapterMode {
  return stored(SETTINGS.chapterMode) === "chapter" ? "chapter" : "group";
}

export function markOfficial(): boolean {
  return stored(SETTINGS.markOfficial) !== false;
}

export function popularPeriod(): string {
  const value = stored(SETTINGS.popularPeriod);

  return POPULAR_PERIODS.some((period) => period.id === value) ? (value as string) : "week";
}

export function hiddenGroups(): Set<string> {
  return new Set(
    [...strings(SETTINGS.hiddenGroups), ...typed(SETTINGS.extraHidden)].map((name) =>
      name.toLowerCase(),
    ),
  );
}

// Typed names come first, because typing them is the only way to say an order.
export function preferredGroups(): string[] {
  const names = [...typed(SETTINGS.extraPreferred), ...strings(SETTINGS.preferredGroups)];

  return [...new Set(names.map((name) => name.toLowerCase()))];
}

export function ratedSetting(): string[] {
  const chosen = strings(SETTINGS.rated).filter((rating) => ALL_RATINGS.includes(rating));
  const wanted = chosen.length > 0 ? chosen : ALL_RATINGS;

  // The app's own adult switch still wins over the source setting.
  return Application.filterAdultTitles
    ? wanted.filter((rating) => SAFE_RATINGS.includes(rating))
    : wanted;
}

export function typeSetting(): string[] {
  return strings(SETTINGS.types).filter((kind) => KINDS.some((entry) => entry.id === kind));
}

export function excludedGenres(): string[] {
  return strings(SETTINGS.excludedGenres);
}

// Browse takes one `rated` per included rating, so it can match any set
// exactly. A home shelf cannot be filtered at all, so it can only be trusted
// when the chosen ratings run from the bottom with no gap.
export function ratingsAreContiguous(): boolean {
  const chosen = new Set(ratedSetting());

  return ALL_RATINGS.every((rating, index) => chosen.has(rating) === index < chosen.size);
}

export function visibleSectionIds(): Set<string> {
  const chosen = strings(SETTINGS.sections);
  const picked = chosen.length > 0 ? chosen : ROWS.map((row) => row.id);
  const exact = ratingsAreContiguous();

  return new Set(
    ROWS.filter((row) => picked.includes(row.id))
      // A chip row lists filters, not titles, so no rating applies to it.
      .filter(
        (row) =>
          exact ||
          row.type === DiscoverSectionType.genres ||
          row.source.kind === "browse" ||
          row.source.kind === "chips",
      )
      .map((row) => row.id),
  );
}

function cached(key: string): string[] {
  return strings(key);
}

export class WebnexSettingsForm extends Form {
  private loading = false;

  private failure = "";

  override formDidAppear(): void {
    if (cached(GROUP_CACHE).length === 0 || cached(GENRE_CACHE).length === 0) {
      void this.load();
    }
  }

  private async load(): Promise<void> {
    if (this.loading) {
      return;
    }

    this.loading = true;
    this.failure = "";
    this.reloadForm();

    try {
      const pages = await Promise.all(
        Array.from({ length: GROUP_PAGES }, async (_unused, index) => {
          const [, buffer] = await Application.scheduleRequest({
            url: groupsUrl(index + 1),
            method: "GET",
          });

          return parseGroupNames(cheerio.load(Application.arrayBufferToUTF8String(buffer)));
        }),
      );

      const names: string[] = [];

      for (const name of pages.flat()) {
        if (!names.includes(name)) {
          names.push(name);
        }
      }

      if (names.length === 0) {
        throw new Error("the group directory listed no groups");
      }

      Application.setState(names, GROUP_CACHE);
    } catch (error) {
      this.failure = error instanceof Error ? error.message : String(error);
    } finally {
      this.loading = false;
      this.reloadForm();
    }
  }

  private multi(
    id: string,
    title: string,
    items: Array<{ id: string; title: string }>,
    value: string[],
    handler: Handler,
    layout: "flow" | "list" = "list",
  ): FormItemElement<unknown> {
    return SelectRow(id, {
      title,
      layout,
      value,
      items,
      minItemCount: 0,
      maxItemCount: items.length,
      onValueChange: Application.Selector(this as WebnexSettingsForm, handler),
    });
  }

  override getSections(): FormSectionElement<unknown>[] {
    const groups = cached(GROUP_CACHE);
    const genres = cached(GENRE_CACHE);
    const groupItems = groups.map((name) => ({ id: name, title: name }));

    return [
      Section(
        {
          id: "content",
          header: "Content",
          footer:
            "Selecting a higher rating while skipping a lower one shows exact matches from Browse.",
        },
        [
          this.multi(
            "rated",
            "Content Rating",
            RATINGS,
            strings(SETTINGS.rated).length > 0 ? strings(SETTINGS.rated) : ALL_RATINGS,
            "ratedChanged",
          ),
          this.multi("types", "Types", KINDS, typeSetting(), "typesChanged"),
          genres.length > 0
            ? this.multi(
                "excludedGenres",
                "Excluded Genres",
                genres.map((id) => ({ id, title: nameOf(id) })),
                excludedGenres(),
                "excludedChanged",
              )
            : LabelRow("genresStatus", {
                title: "Excluded Genres",
                subtitle: "Open Search once to load the genre list.",
              }),
        ],
      ),
      Section(
        {
          id: "discover",
          header: "Discover",
          footer: ratingsAreContiguous()
            ? "Sections you turn off are left out of Discover."
            : "Your content ratings skip one, like Pornographic without Erotica, so Recently popular, Popular, Readers' favourites, Latest updates, Finished and Just added are hidden: they come off the home page, which cannot be filtered, and only the other sections can match your ratings exactly.",
        },
        [
          this.multi(
            "sections",
            "Sections",
            ROWS.map((row) => ({ id: row.id, title: row.title })),
            strings(SETTINGS.sections).length > 0
              ? strings(SETTINGS.sections)
              : ROWS.map((row) => row.id),
            "sectionsChanged",
          ),
          SelectRow("popularPeriod", {
            title: "Popular over",
            layout: "flow",
            value: [popularPeriod()],
            items: POPULAR_PERIODS.map((period) => ({ id: period.id, title: period.title })),
            minItemCount: 1,
            maxItemCount: 1,
            onValueChange: Application.Selector(this as WebnexSettingsForm, "periodChanged"),
          }),
        ],
      ),
      Section(
        {
          id: "chapters",
          header: "Chapters",
          footer:
            "One per Chapter keeps one upload of each chapter, taken from your Preferred Groups in list order, otherwise the most liked one without a warning. Group names aren't case sensitive.",
        },
        [
          SelectRow("chapterMode", {
            title: "Chapter List",
            layout: "list",
            value: [chapterMode()],
            items: CHAPTER_MODES,
            minItemCount: 1,
            maxItemCount: 1,
            onValueChange: Application.Selector(this as WebnexSettingsForm, "modeChanged"),
          }),
          ...(groupItems.length > 0
            ? [
                this.multi(
                  "hiddenGroups",
                  "Hidden Groups",
                  groupItems,
                  strings(SETTINGS.hiddenGroups),
                  "hiddenChanged",
                ),
                this.multi(
                  "preferredGroups",
                  "Preferred Groups",
                  groupItems,
                  strings(SETTINGS.preferredGroups),
                  "preferredChanged",
                ),
              ]
            : [
                LabelRow("groupsStatus", {
                  title: this.loading ? "Loading the group list…" : "No group list yet",
                  ...(this.failure ? { subtitle: this.failure } : {}),
                }),
              ]),
          InputRow("extraHidden", {
            title: "Also hide",
            value: (stored(SETTINGS.extraHidden) as string | undefined) ?? "",
            onValueChange: Application.Selector(this as WebnexSettingsForm, "extraHiddenChanged"),
          }),
          InputRow("extraPreferred", {
            title: "Also prefer",
            value: (stored(SETTINGS.extraPreferred) as string | undefined) ?? "",
            onValueChange: Application.Selector(
              this as WebnexSettingsForm,
              "extraPreferredChanged",
            ),
          }),
          ToggleRow("markOfficial", {
            title: "Mark official releases",
            subtitle: "Puts a checkmark beside a publisher's own upload.",
            value: markOfficial(),
            onValueChange: Application.Selector(this as WebnexSettingsForm, "officialChanged"),
          }),
          ButtonRow("refreshGroups", {
            title: this.loading ? "Loading…" : "Refresh group list",
            onSelect: Application.Selector(this as WebnexSettingsForm, "refreshGroups"),
          }),
        ],
      ),
    ];
  }

  async ratedChanged(value: string[]): Promise<void> {
    Application.setState(value, SETTINGS.rated);
    this.reloadForm();
  }

  async typesChanged(value: string[]): Promise<void> {
    Application.setState(value, SETTINGS.types);
  }

  async excludedChanged(value: string[]): Promise<void> {
    Application.setState(value, SETTINGS.excludedGenres);
  }

  async sectionsChanged(value: string[]): Promise<void> {
    Application.setState(value, SETTINGS.sections);
    this.reloadForm();
  }

  async modeChanged(value: string[]): Promise<void> {
    Application.setState(value[0] ?? "group", SETTINGS.chapterMode);
    this.reloadForm();
  }

  async officialChanged(value: boolean): Promise<void> {
    Application.setState(value, SETTINGS.markOfficial);
  }

  async hiddenChanged(value: string[]): Promise<void> {
    Application.setState(value, SETTINGS.hiddenGroups);
    this.reloadForm();
  }

  async preferredChanged(value: string[]): Promise<void> {
    Application.setState(value, SETTINGS.preferredGroups);
    this.reloadForm();
  }

  async extraHiddenChanged(value: string): Promise<void> {
    Application.setState(value.trim(), SETTINGS.extraHidden);
  }

  async extraPreferredChanged(value: string): Promise<void> {
    Application.setState(value.trim(), SETTINGS.extraPreferred);
  }

  async periodChanged(value: string[]): Promise<void> {
    Application.setState(value[0] ?? "week", SETTINGS.popularPeriod);
  }

  async refreshGroups(): Promise<void> {
    Application.setState([], GROUP_CACHE);
    await this.load();
  }
}

// The taxonomy is loaded for the search form; keeping the genre ids here lets
// the settings offer the same list without a second fetch.
export function rememberGenres(ids: string[]): void {
  if (ids.length > 0) {
    Application.setState(ids, GENRE_CACHE);
  }
}
