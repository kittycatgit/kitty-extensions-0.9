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
  type FormSectionElement,
} from "@paperback/types";
import * as cheerio from "cheerio";

import { CHAPTER_MODES, groupsUrl, POPULAR_PERIODS, SETTINGS, type ChapterMode } from "./models";
import { parseGroupNames } from "./parsers";

// Four pages of the busiest groups. The directory runs to ~360 pages, so a
// complete list is not a picker; the groups worth hiding are the loud ones.
const GROUP_PAGES = 4;

const GROUP_CACHE = "groupNames";

function stored(key: string): unknown {
  return Application.getState(key);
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
  const picked = stored(SETTINGS.hiddenGroups);
  const extra = stored(SETTINGS.extraHidden);
  const names = Array.isArray(picked)
    ? picked.filter((name): name is string => typeof name === "string")
    : [];

  if (typeof extra === "string") {
    names.push(...extra.split(",").map((name) => name.trim()));
  }

  // Group names are compared case-insensitively; the site's own casing varies.
  return new Set(names.filter(Boolean).map((name) => name.toLowerCase()));
}

function cachedGroups(): string[] {
  const names = stored(GROUP_CACHE);

  return Array.isArray(names)
    ? names.filter((name): name is string => typeof name === "string")
    : [];
}

export class WebnexSettingsForm extends Form {
  private loading = false;

  private failure = "";

  override formDidAppear(): void {
    if (cachedGroups().length === 0) {
      void this.loadGroups();
    }
  }

  private async loadGroups(): Promise<void> {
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

  override getSections(): FormSectionElement<unknown>[] {
    const groups = cachedGroups();
    const picked = stored(SETTINGS.hiddenGroups);
    const chosen = Array.isArray(picked)
      ? picked.filter((name): name is string => typeof name === "string")
      : [];
    const extra = stored(SETTINGS.extraHidden);

    return [
      Section(
        {
          id: "chapters",
          header: "Chapter list",
          footer:
            "One per group lists every group that uploaded a chapter, so you can pick who to read. One per chapter keeps only the upload the site rates best.",
        },
        [
          SelectRow("chapterMode", {
            title: "Show",
            layout: "list",
            value: [chapterMode()],
            items: CHAPTER_MODES,
            minItemCount: 1,
            maxItemCount: 1,
            onValueChange: Application.Selector(this as WebnexSettingsForm, "modeChanged"),
          }),
          ToggleRow("markOfficial", {
            title: "Mark official releases",
            subtitle: "Puts a checkmark beside a publisher's own upload.",
            value: markOfficial(),
            onValueChange: Application.Selector(this as WebnexSettingsForm, "officialChanged"),
          }),
        ],
      ),
      Section(
        {
          id: "hidden",
          header: "Hidden groups",
          footer: this.failure
            ? `The group list could not be loaded: ${this.failure}`
            : "Chapters from these groups are left out of every chapter list. The picker holds the site's busiest groups; name any other below.",
        },
        [
          ...(groups.length > 0
            ? [
                SelectRow("hiddenGroups", {
                  title: "Hide",
                  subtitle: chosen.length > 0 ? `${chosen.length} hidden` : "None",
                  layout: "list",
                  value: chosen,
                  items: groups.map((name) => ({ id: name, title: name })),
                  minItemCount: 0,
                  maxItemCount: groups.length,
                  onValueChange: Application.Selector(this as WebnexSettingsForm, "hiddenChanged"),
                }),
              ]
            : [
                LabelRow("groupsStatus", {
                  title: this.loading ? "Loading the group list…" : "No group list yet",
                }),
              ]),
          InputRow("extraHidden", {
            title: "Also hide",
            value: typeof extra === "string" ? extra : "",
            onValueChange: Application.Selector(this as WebnexSettingsForm, "extraChanged"),
          }),
          ButtonRow("refreshGroups", {
            title: this.loading ? "Loading…" : "Refresh group list",
            onSelect: Application.Selector(this as WebnexSettingsForm, "refreshGroups"),
          }),
        ],
      ),
      Section(
        {
          id: "discover",
          header: "Discover",
          footer: "Which window the Popular shelf covers.",
        },
        [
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
    ];
  }

  async modeChanged(value: string[]): Promise<void> {
    Application.setState(value[0] ?? "group", SETTINGS.chapterMode);
  }

  async officialChanged(value: boolean): Promise<void> {
    Application.setState(value, SETTINGS.markOfficial);
  }

  async hiddenChanged(value: string[]): Promise<void> {
    Application.setState(value, SETTINGS.hiddenGroups);
    this.reloadForm();
  }

  async extraChanged(value: string): Promise<void> {
    Application.setState(value.trim(), SETTINGS.extraHidden);
  }

  async periodChanged(value: string[]): Promise<void> {
    Application.setState(value[0] ?? "week", SETTINGS.popularPeriod);
  }

  async refreshGroups(): Promise<void> {
    Application.setState([], GROUP_CACHE);
    await this.loadGroups();
  }
}
