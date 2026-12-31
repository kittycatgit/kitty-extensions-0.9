/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  AdvancedSearchForm,
  ButtonRow,
  closureSelector,
  Form,
  InputRow,
  LabelRow,
  Section,
  SelectRow,
  ToggleRow,
  TriStateSelectRow,
  WebViewRow,
  type Cookie,
  type FormSectionElement,
  type Tag,
} from "@paperback/types";

import {
  clearProbe,
  describeLastCheck,
  describeProbe,
  mergeCookies,
  noteProbeFinished,
  PROBE_URL,
} from "./bypass";
import {
  MATCH_OPTIONS,
  NSFW_OPTIONS,
  RATING_OPTIONS,
  STATUS_OPTIONS,
  TYPE_OPTIONS,
  type MadaraDexSearchMetadata,
} from "./models";

type TextKey = Exclude<keyof MadaraDexSearchMetadata, "genres">;

export class MadaraDexSearchForm extends AdvancedSearchForm {
  private readonly values: MadaraDexSearchMetadata;
  private readonly genres: Tag[];

  constructor(metadata: MadaraDexSearchMetadata | undefined, genres: Tag[]) {
    super();
    this.values = { ...metadata };
    this.genres = genres;
  }

  override getSections(): FormSectionElement<unknown>[] {
    return [
      Section({ id: "genres", header: "Genres" }, [
        TriStateSelectRow("genres", {
          title: "Genres",
          layout: "flow",
          value: this.values.genres ?? {},
          items: this.genres.map((genre) => ({ id: genre.id, title: genre.title })),
          allowExclusion: true,
          allowEmptySelection: true,
          onValueChange: closureSelector(this, "genres", async (value) => {
            this.values.genres = value;
            this.reloadForm();
          }),
        }),
        this.choice("match", "Match included genres", MATCH_OPTIONS),
      ]),
      Section({ id: "attributes", header: "Attributes" }, [
        this.choice("type", "Type", TYPE_OPTIONS),
        this.choice("status", "Status", STATUS_OPTIONS),
        this.choice("nsfw", "NSFW", NSFW_OPTIONS),
        this.choice("minRating", "Minimum rating", RATING_OPTIONS),
      ]),
      Section({ id: "creators", header: "Creators" }, [
        this.text("author", "Author"),
        this.text("artist", "Artist"),
      ]),
      Section({ id: "ranges", header: "Ranges", footer: "Leave a box empty for no limit." }, [
        this.text("yearMin", "Release year from"),
        this.text("yearMax", "Release year to"),
        this.text("viewsMin", "Views from"),
        this.text("viewsMax", "Views to"),
        this.text("chaptersMin", "Chapters from"),
        this.text("chaptersMax", "Chapters to"),
      ]),
    ];
  }

  private choice(key: TextKey, title: string, items: { id: string; title: string }[]) {
    const current = this.values[key];
    return SelectRow(key, {
      title,
      layout: "list",
      value: current ? [current] : [],
      items,
      minItemCount: 0,
      maxItemCount: 1,
      onValueChange: closureSelector(this, key, async (value: string[]) => {
        this.set(key, value[0]);
        this.reloadForm();
      }),
    });
  }

  private text(key: TextKey, title: string) {
    return InputRow(key, {
      title,
      value: this.values[key] ?? "",
      onValueChange: closureSelector(this, key, async (value: string) => {
        this.set(key, value.trim());
      }),
    });
  }

  // An explicit undefined member cannot cross the bridge to the app.
  private set(key: TextKey, value: string | undefined): void {
    if (value) {
      this.values[key] = value;
    } else {
      delete this.values[key];
    }
  }

  override getSearchQueryMetadata(): MadaraDexSearchMetadata {
    return this.values;
  }
}

// The key and its string values are Inkdex's, so a reader's choice carries over.
const POST_IDS_KEY = "postIds";

export function usePostIds(): boolean {
  const stored = Application.getState(POST_IDS_KEY);
  return stored !== false && stored !== "false";
}

export class MadaraDexSettingsForm extends Form {
  override getSections(): FormSectionElement<unknown>[] {
    return [
      Section(
        {
          id: "ids",
          footer:
            "Post IDs keep a title working if the site renames it. Changing this loses your reading progress for this source.",
        },
        [
          ToggleRow("postIds", {
            title: "Use Post IDs",
            value: usePostIds(),
            onValueChange: closureSelector(this, "postIds", async (value: boolean) => {
              Application.setState(String(value), POST_IDS_KEY);
              this.reloadForm();
            }),
          }),
        ],
      ),
      Section({ id: "check" }, [
        LabelRow("lastCheck", { title: "Last bot check", subtitle: describeLastCheck() }),
      ]),
      Section(
        {
          id: "probe",
          header: "Web view test",
          footer:
            "Opens madaradex.org in a web view you can see. It answers one question: " +
            "whether the extension gets to touch what a visible web view loads. If it " +
            "does, the chapter check can be put on a screen you can tap.",
        },
        [
          WebViewRow("probe", {
            title: "Open the test page",
            request: { url: PROBE_URL, method: "GET" },
            onComplete: closureSelector(this, "probeDone", async (cookies: Cookie[]) => {
              mergeCookies(cookies ?? []);
              noteProbeFinished(`${cookies?.length ?? 0} cookies`);
              this.reloadForm();
            }),
            onCancel: closureSelector(this, "probeCancel", async () => {
              noteProbeFinished("cancelled");
              this.reloadForm();
            }),
          }),
          LabelRow("probeResult", { title: "Result", subtitle: describeProbe() }),
          ButtonRow("probeClear", {
            title: "Clear the test",
            onSelect: closureSelector(this, "probeClearTap", async () => {
              clearProbe();
              this.reloadForm();
            }),
          }),
        ],
      ),
    ];
  }
}
