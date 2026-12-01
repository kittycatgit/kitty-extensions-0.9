/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  AdvancedSearchForm,
  Section,
  SelectRow,
  closureSelector,
  type FormSectionElement,
} from "@paperback/types";

import {
  DEMOGRAPHICS,
  FORMATS,
  RATINGS,
  STATUSES,
  TYPES,
  type KeroFilters,
  type KeroTaxonomy,
  type Option,
} from "./models";

type Handler = "genre" | "tag" | "type" | "status" | "demographic" | "format" | "rating" | "year";

export class KeroSearchForm extends AdvancedSearchForm {
  private readonly taxonomy: KeroTaxonomy;

  private chosen: Record<Handler, string[]>;

  constructor(filters: KeroFilters | undefined, taxonomy: KeroTaxonomy) {
    super();
    this.taxonomy = taxonomy;
    this.chosen = {
      genre: filters?.genre ?? [],
      tag: filters?.tag ?? [],
      type: filters?.type ? [filters.type] : [],
      status: filters?.status ? [filters.status] : [],
      demographic: filters?.demographic ? [filters.demographic] : [],
      format: filters?.format ? [filters.format] : [],
      rating: filters?.rating ? [filters.rating] : [],
      year: filters?.year ? [filters.year] : [],
    };
  }

  private row(id: Handler, title: string, items: Option[], many: boolean) {
    return SelectRow(id, {
      title,
      layout: "list",
      value: this.chosen[id],
      items,
      minItemCount: 0,
      maxItemCount: many ? Math.max(items.length, 1) : 1,
      onValueChange: closureSelector(this, id, async (value: string[]) => {
        this.chosen = { ...this.chosen, [id]: value };
        this.reloadForm();
      }),
    });
  }

  override getSections(): FormSectionElement<unknown>[] {
    const years = this.taxonomy.years.map((year) => ({ id: year, title: year }));

    return [
      Section({ id: "genres", footer: "A series has to carry every genre you pick." }, [
        this.row("genre", "Genres", this.taxonomy.genres, true),
      ]),
      ...(this.taxonomy.tags.length > 0
        ? [Section({ id: "tags" }, [this.row("tag", "Tags", this.taxonomy.tags, true)])]
        : []),
      Section({ id: "filters" }, [
        this.row("type", "Type", TYPES, false),
        this.row("status", "Status", STATUSES, false),
        this.row("demographic", "Demographic", DEMOGRAPHICS, false),
        this.row("format", "Format", FORMATS, false),
        this.row("rating", "Content rating", RATINGS, false),
        ...(years.length > 0 ? [this.row("year", "Release year", years, false)] : []),
      ]),
    ];
  }

  override getSearchQueryMetadata(): KeroFilters {
    const one = (id: Handler) => this.chosen[id][0];

    return {
      ...(this.chosen.genre.length ? { genre: this.chosen.genre } : {}),
      ...(this.chosen.tag.length ? { tag: this.chosen.tag } : {}),
      ...(one("type") ? { type: one("type")! } : {}),
      ...(one("status") ? { status: one("status")! } : {}),
      ...(one("demographic") ? { demographic: one("demographic")! } : {}),
      ...(one("format") ? { format: one("format")! } : {}),
      ...(one("rating") ? { rating: one("rating")! } : {}),
      ...(one("year") ? { year: one("year")! } : {}),
    };
  }
}
