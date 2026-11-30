/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  AdvancedSearchForm,
  closureSelector,
  InputRow,
  LabelRow,
  Section,
  SelectRow,
  ToggleRow,
  TriStateSelectRow,
  type FormItemElement,
  type FormSectionElement,
} from "@paperback/types";

import {
  CHAPTER_PRESETS,
  DEMOGRAPHICS,
  KINDS,
  LANGUAGES,
  RATINGS,
  STATUSES,
  YEAR_PRESETS,
  type TriState,
  type WebnexMetadata,
} from "./models";
import type { Taxonomy } from "./parsers";

type Option = { id: string; title: string };

export class WebnexSearchForm extends AdvancedSearchForm {
  private readonly taxonomy: Taxonomy | undefined;

  private state: WebnexMetadata;

  constructor(
    metadata: WebnexMetadata | undefined,
    taxonomy: Taxonomy | undefined,
    rated: string[],
  ) {
    super();
    this.taxonomy = taxonomy;
    this.state = { rated, ...metadata };
  }

  private multi(
    id: string,
    title: string,
    options: Option[],
    key: "kinds" | "statuses" | "demographics" | "languages" | "rated",
  ): FormItemElement<unknown> {
    return SelectRow(id, {
      title,
      layout: "flow",
      value: this.state[key] ?? [],
      items: options,
      minItemCount: 0,
      maxItemCount: options.length,
      onValueChange: closureSelector(this, id, async (value: string[]) => {
        this.state[key] = value;
        this.reloadForm();
      }),
    });
  }

  private tri(
    id: string,
    title: string,
    options: Option[],
    key: "genres" | "tags",
  ): FormItemElement<unknown> {
    return TriStateSelectRow(id, {
      title,
      layout: "flow",
      value: this.state[key] ?? {},
      items: options,
      allowExclusion: true,
      allowEmptySelection: true,
      onValueChange: closureSelector(this, id, async (value: TriState) => {
        this.state[key] = value;
        this.reloadForm();
      }),
    });
  }

  private input(
    id: string,
    title: string,
    key: "from" | "to" | "chapters" | "author" | "artist" | "studio",
  ): FormItemElement<unknown> {
    return InputRow(id, {
      title,
      value: this.state[key] ?? "",
      onValueChange: closureSelector(this, id, async (value: string) => {
        this.state[key] = value.trim();
      }),
    });
  }

  // The site's year buttons only fill the from/to pair, so the preset is a
  // shortcut into those two fields rather than a filter of its own.
  private yearPreset(): FormItemElement<unknown> {
    const current =
      YEAR_PRESETS.find(
        (preset) =>
          preset.id !== "" &&
          preset.from === (this.state.from ?? "") &&
          preset.to === (this.state.to ?? ""),
      )?.id ?? "";

    return SelectRow("yearPreset", {
      title: "Release year",
      layout: "flow",
      value: [current],
      items: YEAR_PRESETS.map((preset) => ({ id: preset.id, title: preset.title })),
      minItemCount: 1,
      maxItemCount: 1,
      onValueChange: closureSelector(this, "yearPreset", async (value: string[]) => {
        const preset = YEAR_PRESETS.find((entry) => entry.id === (value[0] ?? ""));

        if (preset) {
          this.state.from = preset.from;
          this.state.to = preset.to;
        }

        this.reloadForm();
      }),
    });
  }

  private chapterPreset(): FormItemElement<unknown> {
    const current =
      CHAPTER_PRESETS.find(
        (preset) => preset.id !== "" && preset.chapters === (this.state.chapters ?? ""),
      )?.id ?? "";

    return SelectRow("chapterPreset", {
      title: "Chapters",
      layout: "flow",
      value: [current],
      items: CHAPTER_PRESETS.map((preset) => ({ id: preset.id, title: preset.title })),
      minItemCount: 1,
      maxItemCount: 1,
      onValueChange: closureSelector(this, "chapterPreset", async (value: string[]) => {
        const preset = CHAPTER_PRESETS.find((entry) => entry.id === (value[0] ?? ""));

        if (preset) {
          this.state.chapters = preset.chapters;
        }

        this.reloadForm();
      }),
    });
  }

  override getSections(): FormSectionElement<unknown>[] {
    const taxonomy = this.taxonomy;

    return [
      Section({ id: "catalog", header: "Catalog" }, [
        this.multi("kinds", "Type", KINDS, "kinds"),
        this.multi("statuses", "Status", STATUSES, "statuses"),
        this.multi("demographics", "Demographic", DEMOGRAPHICS, "demographics"),
        this.multi("languages", "Original language", LANGUAGES, "languages"),
      ]),
      Section(
        {
          id: "rating",
          header: "Content rating",
          footer: "Each ticked rating is included.",
        },
        [this.multi("rated", "Include", RATINGS, "rated")],
      ),
      Section(
        {
          id: "taxonomy",
          header: "Genres and tags",
          footer: taxonomy
            ? "Tap once to include, twice to exclude."
            : "The genre list could not be loaded. Every other filter still works.",
        },
        taxonomy
          ? [
              this.tri("genres", "Genres", taxonomy.genres, "genres"),
              this.tri("tags", "Tags", taxonomy.tags, "tags"),
              ToggleRow("matchAny", {
                title: "Match any",
                subtitle: "Off: a series needs every included genre and tag.",
                value: this.state.matchAny ?? false,
                onValueChange: closureSelector(this, "matchAny", async (value: boolean) => {
                  this.state.matchAny = value;
                }),
              }),
            ]
          : [LabelRow("unavailable", { title: "Genres could not be loaded" })],
      ),
      Section({ id: "years", header: "Release year" }, [
        this.yearPreset(),
        this.input("from", "Year from", "from"),
        this.input("to", "Year to", "to"),
      ]),
      Section({ id: "length", header: "Length" }, [
        this.chapterPreset(),
        this.input("chapters", "Minimum chapters", "chapters"),
      ]),
      Section({ id: "credits", header: "Author, artist or studio" }, [
        this.input("author", "Author", "author"),
        this.input("artist", "Artist", "artist"),
        this.input("studio", "Studio", "studio"),
      ]),
    ];
  }

  override getSearchQueryMetadata(): WebnexMetadata {
    // An explicit undefined cannot cross the bridge, so omit empty keys.
    const metadata: WebnexMetadata = {};

    for (const key of ["kinds", "statuses", "demographics", "languages", "rated"] as const) {
      const value = this.state[key];

      if (value && value.length > 0) {
        metadata[key] = value;
      }
    }

    for (const key of ["genres", "tags"] as const) {
      const value = this.state[key];

      if (value && Object.keys(value).length > 0) {
        metadata[key] = value;
      }
    }

    for (const key of ["from", "to", "chapters", "author", "artist", "studio"] as const) {
      const value = this.state[key];

      if (value) {
        metadata[key] = value;
      }
    }

    if (this.state.matchAny) {
      metadata.matchAny = true;
    }

    return metadata;
  }
}
