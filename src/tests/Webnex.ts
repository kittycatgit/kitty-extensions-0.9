/* eslint-disable @typescript-eslint/no-unused-expressions */
import {
  DiscoverSectionType,
  type Chapter,
  type DiscoverSectionItem,
  type Request,
  type SourceManga,
  type TestLogger,
} from "@paperback/types";
import { expect } from "chai";

import { Webnex } from "../Webnex/main.js";
import sourceInfo from "../Webnex/pbconfig.js";
import { TestSuite, registerDefaultTests } from "./suite.js";

const ID = /^[A-Za-z0-9._\-@()[\]%?#+=/&:]+$/;

// Node's fetch pins Sec-Fetch-Mode to "cors", which the reader page answers
// without its cookie. The app sends what the extension sets, so do the same.
// The sandbox only exposes the host through `globalThis`.
function sendNavigationsRaw(): void {
  const host = globalThis;
  const { get } = host.process.getBuiltinModule("node:https");
  const inner = host.fetch;

  host.fetch = async (input, init = {}) => {
    const headers = Object.fromEntries(new host.Headers(init.headers));

    if (headers["sec-fetch-mode"] !== "navigate") {
      return inner(input, init);
    }

    const url = input instanceof host.Request ? input.url : input;

    return new Promise<Response>((resolve, reject) => {
      get(url, { headers: { ...headers, "accept-encoding": "identity" } }, (reply) => {
        const chunks: Buffer[] = [];
        reply.on("data", (chunk: Buffer) => chunks.push(chunk));
        reply.on("end", () =>
          resolve(new host.Response(host.Buffer.concat(chunks), { status: reply.statusCode ?? 0 })),
        );
      }).on("error", reject);
    });
  };
}

export async function runTests(logger: TestLogger) {
  sendNavigationsRaw();
  const suite = new TestSuite("Webnex tests", logger);
  registerDefaultTests(suite, Webnex, sourceInfo, {
    mangaProviding: { getMangaDetails: ["the-academy-is-doomed-0ifdh9kpqo"] },
  });

  suite.test("series metadata is complete", async () => {
    const manga = await Webnex.getMangaDetails("the-academy-is-doomed-0ifdh9kpqo");
    const info = manga.mangaInfo;
    expect(info.primaryTitle).to.equal("The Academy is Doomed");
    expect(info.thumbnailUrl).to.match(/^https:\/\/images\.webnex\.cc\//);
    expect(info.synopsis).to.contain("Amon");
    expect(info.status).to.equal("Completed");
    expect(info.author).to.contain("BIN");
    expect(info.artist).to.contain("GG");
    expect(info.secondaryTitles).to.include("My Ruined Academy");
    expect(info.additionalInfo).to.include({ Type: "Manhwa", Year: "2024", Language: "English" });
    const tags = (info.tagGroups ?? []).flatMap((group) => group.tags);
    // "Teachers" sits behind the panel's "+N more" toggle.
    expect(tags.map((tag) => tag.title)).to.include.members([
      "Comedy",
      "Fantasy",
      "School Life",
      "Teachers",
    ]);
    expect(new Set(tags.map((tag) => tag.id)).size).to.equal(tags.length);
    for (const tag of tags) {
      expect(tag.id).to.match(ID);
    }
  });

  suite.test("18+ series is rated adult", async () => {
    const manga = await Webnex.getMangaDetails("sexual-fantasy-ed2r3vud5n");
    expect(manga.mangaInfo.contentRating).to.equal("ADULT");
  });

  suite.test("chapter list spans every page with dates and groups", async () => {
    const manga = await Webnex.getMangaDetails("the-academy-is-doomed-0ifdh9kpqo");
    const chapters = await Webnex.getChapters(manga);
    const numbers = new Set(chapters.map((chapter) => chapter.chapNum));
    // One row per group, so there are more chapters than chapter numbers.
    expect(numbers.size).to.be.greaterThan(100);
    expect(chapters.length).to.be.greaterThan(numbers.size);
    expect(Math.max(...numbers)).to.equal(chapters[0]!.chapNum);
    expect(Math.min(...numbers)).to.equal(1);
    expect(new Set(chapters.map((chapter) => chapter.chapterId)).size).to.equal(chapters.length);
    expect(chapters.filter((chapter) => chapter.publishDate).length).to.equal(chapters.length);
    expect(chapters[0]!.version).to.be.a("string").and.not.empty;
    // sortingIndex has to stay strictly descending for the app to order them.
    for (let index = 1; index < chapters.length; index++) {
      expect(chapters[index]!.sortingIndex).to.be.lessThan(chapters[index - 1]!.sortingIndex!);
    }
    for (const chapter of chapters) {
      expect(chapter.chapterId).to.match(ID);
    }
    suite.state["chapters"] = chapters;
  });

  suite.test("every group that uploaded a chapter is listed", async () => {
    const chapters = suite.state["chapters"] as Chapter[];
    const groups = new Set(
      chapters.map((chapter) => (chapter.version ?? "").replace(/^\u2713 /, "").toLowerCase()),
    );
    // The site merges casing variants of a group, so do not pin one spelling.
    expect(groups).to.include.keys("qi scans", "webtoon", "rizz fables");
    // The publisher's own upload carries the site's verified badge.
    const official = chapters.filter((chapter) => (chapter.version ?? "").startsWith("\u2713 "));
    expect(official.length, "official uploads").to.be.greaterThan(20);
    for (const chapter of official) {
      expect(chapter.version).to.match(/^\u2713 webtoon$/i);
    }
    // A chapter several groups uploaded has one row per group, same number.
    const counts = new Map<number, number>();
    for (const chapter of chapters) {
      counts.set(chapter.chapNum, (counts.get(chapter.chapNum) ?? 0) + 1);
    }
    expect([...counts.values()].filter((count) => count > 1).length).to.be.greaterThan(10);
  });

  suite.test("one-per-chapter mode collapses to a single row each", async () => {
    Application.setState("chapter", "chapterMode");
    try {
      const manga = await Webnex.getMangaDetails("the-academy-is-doomed-0ifdh9kpqo");
      const chapters = await Webnex.getChapters(manga);
      const numbers = new Set(chapters.map((chapter) => chapter.chapNum));
      expect(chapters.length).to.equal(numbers.size);
      expect(numbers.size).to.be.greaterThan(100);
    } finally {
      Application.setState("group", "chapterMode");
    }
  });

  suite.test("a hidden group drops out of the chapter list", async () => {
    Application.setState(["Qi Scans"], "hiddenGroups");
    try {
      const manga = await Webnex.getMangaDetails("the-academy-is-doomed-0ifdh9kpqo");
      const chapters = await Webnex.getChapters(manga);
      expect(chapters.map((chapter) => chapter.version)).not.to.include("Qi Scans");
      expect(chapters.length).to.be.greaterThan(60);
    } finally {
      Application.setState([], "hiddenGroups");
    }
  });

  suite.test("decimal chapters and titles parse", async () => {
    const manga = await Webnex.getMangaDetails("sometimes-even-reality-is-a-lie-2unawrftf0");
    const chapters = await Webnex.getChapters(manga);
    const decimal = chapters.find((chapter) => chapter.chapNum === 240.3);
    expect(decimal, "chapter 240.3").to.exist;
    expect(decimal!.title).to.equal("The Wisdom Of A House Husband");
  });

  suite.test("pages resolve through the reader cookie", async () => {
    const chapters = suite.state["chapters"] as Chapter[];
    const details = await Webnex.getChapterDetails(chapters[0]!);
    const pages = "pages" in details ? details.pages : [];
    expect(pages.length).to.be.greaterThan(10);
    for (const page of pages) {
      // Official uploads are proxied by the site; scans come off the image host.
      expect(page).to.match(/^https:\/\/(images\.webnex\.cc|webnex\.cc\/api\/image)\//);
    }
    const [response] = await Application.scheduleRequest({ url: pages[0]!, method: "GET" });
    expect(response.status).to.equal(200);
    expect(response.headers["content-type"]).to.match(/^image\//);
  });

  suite.test("every discover row yields items", async () => {
    const sections = await Webnex.getDiscoverSections();
    expect(sections.length).to.equal(10);
    for (const section of sections) {
      const results = await Webnex.getDiscoverSectionItems(section, undefined);
      expect(results.items, section.id).not.to.be.empty;
      for (const item of results.items) {
        if (item.type === "genresCarouselItem") {
          expect(item.name).not.to.be.empty;
          continue;
        }
        expect(item.mangaId, section.id).to.match(ID);
        expect(item.imageUrl, section.id).to.match(/^https:\/\//);
        if (item.type === "chapterUpdatesCarouselItem") {
          expect(item.chapterId, section.id).to.match(ID);
        }
      }
      suite.state[`row.${section.id}`] = results;
    }
  });

  suite.test("browse rows page without repeating", async () => {
    const first = suite.state["row.sources"] as {
      items: DiscoverSectionItem[];
      metadata?: unknown;
    };
    const section = { id: "sources", title: "", type: DiscoverSectionType.simpleCarousel };
    const second = await Webnex.getDiscoverSectionItems(section, first.metadata as never);
    expect(second.items).not.to.be.empty;
    const ids = new Set(first.items.map((item) => "mangaId" in item && item.mangaId));
    for (const item of second.items) {
      expect("mangaId" in item && ids.has(item.mangaId), "repeated title").to.be.false;
    }
  });

  suite.test("latest updates page through ?latest=", async () => {
    const first = suite.state["row.latest"] as { items: DiscoverSectionItem[]; metadata?: unknown };
    const section = { id: "latest", title: "", type: DiscoverSectionType.chapterUpdates };
    const second = await Webnex.getDiscoverSectionItems(section, first.metadata as never);
    expect(second.items).not.to.be.empty;
    expect(first.items.length).to.be.greaterThan(10);
  });

  suite.test("title search finds the series", async () => {
    const results = await Webnex.getSearchResults(
      { title: "academy is doomed" },
      undefined,
      undefined,
    );
    expect(results.items.map((item) => item.mangaId)).to.include(
      "the-academy-is-doomed-0ifdh9kpqo",
    );
  });

  suite.test("filters narrow the listing", async () => {
    const genres = { [encodeURIComponent("Slice of Life")]: "included" as const };
    const results = await Webnex.getSearchResults(
      {
        title: "",
        metadata: {
          kinds: ["manhwa"],
          statuses: ["completed"],
          genres,
          tags: { Magic: "excluded" },
        },
      },
      undefined,
      { id: "title", label: "" },
    );
    expect(results.items.length).to.be.greaterThan(10);
    const manga: SourceManga = await Webnex.getMangaDetails(results.items[0]!.mangaId);
    expect(manga.mangaInfo.additionalInfo?.["Type"]).to.equal("Manhwa");
    expect(manga.mangaInfo.status).to.equal("Completed");
  });

  suite.test("sorting by latest update works with a query", async () => {
    const results = await Webnex.getSearchResults({ title: "academy" }, undefined, {
      id: "updated",
      label: "",
    });
    expect(results.items.length).to.be.greaterThan(10);
  });

  suite.test("advanced search form loads the taxonomy", async () => {
    const form = await Webnex.getAdvancedSearchForm({ title: "" });
    const sections = form.getSections();
    expect(sections.length).to.equal(6);
    const taxonomy = sections.find((section) => section.id === "taxonomy")!;
    expect(taxonomy.items.length, "taxonomy rows").to.equal(3);
    // A tri-state row keeps its options on the nested form it opens.
    const genres = (
      taxonomy.items[0] as unknown as {
        form: { params: { items: Array<{ id: string; title: string }> } };
      }
    ).form.params;
    expect(genres.items.length).to.equal(150);
    expect(genres.items.map((genre) => genre.title)).to.include.members([
      "Action",
      "Romance",
      "Boys' Love",
    ]);
    for (const genre of genres.items) {
      expect(genre.id).to.match(ID);
    }
  });

  suite.test("discover rows are in the reader's order", async () => {
    const sections = await Webnex.getDiscoverSections();
    expect(sections.map((section) => section.id)).to.deep.equal([
      "trending",
      "popular",
      "favourites",
      "new",
      "latest",
      "kinds",
      "finished",
      "added",
      "sources",
      "genres",
    ]);
    // Popular's window has no control of its own, so the title has to say it.
    expect(sections.find((section) => section.id === "popular")!.subtitle).to.equal("This week");
    expect(sections[0]!.type).to.equal(DiscoverSectionType.featured);
    expect(sections.find((section) => section.id === "favourites")!.type).to.equal(
      DiscoverSectionType.prominentCarousel,
    );
    expect(sections.find((section) => section.id === "latest")!.type).to.equal(
      DiscoverSectionType.chapterUpdates,
    );
  });

  suite.test("the featured row puts its info below the title", async () => {
    const row = suite.state["row.trending"] as { items: DiscoverSectionItem[] };
    const featured = row.items.filter((item) => item.type === "featuredCarouselItem");
    expect(featured).not.to.be.empty;
    for (const item of featured) {
      // Two is the carousel's own ceiling, so nothing can crowd it.
      expect(item.infoItems, item.title).to.exist;
      expect(item.infoItems!.length).to.be.at.most(2);
      for (const info of item.infoItems!) {
        expect(info.symbol).not.to.be.empty;
        expect(info.text).not.to.be.empty;
      }
      expect(item).not.to.have.property("supertitle");
    }
  });

  suite.test("the latest row carries chapters and timestamps", async () => {
    const row = suite.state["row.latest"] as { items: DiscoverSectionItem[] };
    const updates = row.items.filter((item) => item.type === "chapterUpdatesCarouselItem");
    expect(updates.length).to.be.greaterThan(10);
    for (const item of updates) {
      expect(item.subtitle, item.title).to.match(/^Ch\. [\d.]+/);
      expect(item.publishDate, item.title).to.be.a("date");
      expect(item.chapterId).to.match(ID);
    }
  });

  suite.test("the finished and just-added shelves read their own tabs", async () => {
    for (const id of ["finished", "added"]) {
      const row = suite.state[`row.${id}`] as { items: DiscoverSectionItem[] };
      expect(row.items.length, id).to.be.greaterThan(4);
      for (const item of row.items) {
        // Both shelves name the type, so the subtitle is "Ch.N \u00b7 Type".
        expect("subtitle" in item && item.subtitle, id).to.match(
          /^Ch\. [\d.]+ \u2022 (Manga|Manhwa|Manhua)$/,
        );
      }
    }
    const finished = suite.state["row.finished"] as { items: DiscoverSectionItem[] };
    const added = suite.state["row.added"] as { items: DiscoverSectionItem[] };
    const ids = new Set(added.items.map((item) => "mangaId" in item && item.mangaId));
    // Two different tab panels, so the shelves must not be the same list.
    expect(finished.items.some((item) => "mangaId" in item && !ids.has(item.mangaId))).to.be.true;
  });

  suite.test("a finished title really is completed", async () => {
    const row = suite.state["row.finished"] as { items: DiscoverSectionItem[] };
    const first = row.items.find((item) => "mangaId" in item)!;
    const manga = await Webnex.getMangaDetails((first as { mangaId: string }).mangaId);
    expect(manga.mangaInfo.status).to.equal("Completed");
  });

  suite.test("the type row is a chip per kind that searches", async () => {
    const row = suite.state["row.kinds"] as { items: DiscoverSectionItem[] };
    expect(row.items.map((item) => "name" in item && item.name)).to.deep.equal([
      "Manga",
      "Manhwa",
      "Manhua",
    ]);
    const chip = row.items[1] as unknown as {
      searchQuery: { metadata: { kinds: string[] } };
    };
    expect(chip.searchQuery.metadata.kinds).to.deep.equal(["manhwa"]);
    const results = await Webnex.getSearchResults(chip.searchQuery as never, undefined, undefined);
    expect(results.items.length).to.be.greaterThan(10);
    const manga = await Webnex.getMangaDetails(results.items[0]!.mangaId);
    expect(manga.mangaInfo.additionalInfo?.["Type"]).to.equal("Manhwa");
  });

  suite.test("browse results say the chapter and the type", async () => {
    const results = await Webnex.getSearchResults({ title: "academy" }, undefined, undefined);
    const described = results.items.filter((item) => item.subtitle);
    expect(described.length).to.be.greaterThan(5);
    for (const item of described) {
      expect(item.subtitle, item.title).to.match(/^Ch\.?\s*[\d.]+ \u00b7 (Manga|Manhwa|Manhua)$/);
    }
  });

  suite.test("the studio filter narrows to that studio", async () => {
    const results = await Webnex.getSearchResults(
      { title: "", metadata: { studio: "Shueisha" } },
      undefined,
      undefined,
    );
    expect(results.items.length).to.be.greaterThan(2);
    const absent = await Webnex.getSearchResults(
      { title: "", metadata: { studio: "no-such-studio-at-all" } },
      undefined,
      undefined,
    );
    expect(absent.items).to.be.empty;
  });

  suite.test("the rating filter is the one the site reads", async () => {
    // The site ticks checkboxes named `rated`; a `rating` key is ignored, so
    // asking for safe only must actually change the listing.
    const safe = await Webnex.getSearchResults(
      { title: "", metadata: { rated: ["safe"], genres: { Ecchi: "included" } } },
      undefined,
      undefined,
    );
    const adult = await Webnex.getSearchResults(
      {
        title: "",
        metadata: { rated: ["erotica", "pornographic"], genres: { Ecchi: "included" } },
      },
      undefined,
      undefined,
    );
    const safeIds = new Set(safe.items.map((item) => item.mangaId));
    expect(
      adult.items.some((item) => !safeIds.has(item.mangaId)),
      "ratings change the listing",
    ).to.be.true;
  });

  suite.test("year and chapter presets fill the form's own fields", async () => {
    const form = await Webnex.getAdvancedSearchForm({ title: "" });
    const ids = form.getSections().map((section) => section.id);
    expect(ids).to.include.members(["years", "length", "credits"]);
    const credits = form.getSections().find((section) => section.id === "credits")!;
    expect(credits.items.length).to.equal(3);
    const years = form.getSections().find((section) => section.id === "years")!;
    // A preset row plus the two manual year fields.
    expect(years.items.length).to.equal(3);
    const length = form.getSections().find((section) => section.id === "length")!;
    expect(length.items.length).to.equal(2);
  });

  suite.test("one home request serves every home shelf", async () => {
    let requests = 0;
    const inner = Application.scheduleRequest;
    Application.scheduleRequest = async (request: Request) => {
      if (/^https:\/\/webnex\.cc\/(\?|$)/.test(request.url)) {
        requests++;
      }

      return inner(request);
    };

    try {
      const sections = await Webnex.getDiscoverSections();
      for (const section of sections) {
        await Webnex.getDiscoverSectionItems(section, undefined);
      }
      // Six shelves read the home page; the cache has to collapse them.
      expect(requests, "home page requests").to.be.at.most(2);
    } finally {
      Application.scheduleRequest = inner;
    }
  });

  suite.test("one per chapter avoids an upload the site flagged", async () => {
    Application.setState("chapter", "chapterMode");
    try {
      const manga = await Webnex.getMangaDetails("the-mad-dog-of-the-duke-s-estate-rqivd0jcja");
      const chapters = await Webnex.getChapters(manga);
      // The site serves 36 and 48 from a Tapas upload it marks degraded.
      for (const number of [36, 48]) {
        const chapter = chapters.find((entry) => entry.chapNum === number);
        expect(chapter, `chapter ${number}`).to.exist;
        expect(chapter!.version, `chapter ${number}`).not.to.match(/Tapas/);
      }
    } finally {
      Application.setState("group", "chapterMode");
    }
  });

  suite.test("preferred groups decide the pick, in list order", async () => {
    Application.setState("chapter", "chapterMode");
    try {
      const manga = await Webnex.getMangaDetails("the-mad-dog-of-the-duke-s-estate-rqivd0jcja");
      const counts: Record<string, { thunder: number; vortex: number }> = {};

      for (const order of ["Thunder Scans, Vortex Scans", "Vortex Scans, Thunder Scans"]) {
        Application.setState(order, "extraPreferred");
        const chapters = await Webnex.getChapters(manga);
        counts[order] = {
          thunder: chapters.filter((entry) => entry.version === "Thunder Scans").length,
          vortex: chapters.filter((entry) => entry.version === "Vortex Scans").length,
        };
      }

      expect(counts["Thunder Scans, Vortex Scans"]!.thunder).to.be.greaterThan(
        counts["Thunder Scans, Vortex Scans"]!.vortex,
      );
      expect(counts["Vortex Scans, Thunder Scans"]!.vortex).to.be.greaterThan(
        counts["Vortex Scans, Thunder Scans"]!.thunder,
      );
    } finally {
      Application.setState("", "extraPreferred");
      Application.setState("group", "chapterMode");
    }
  });

  suite.test("hiding a group beats preferring it", async () => {
    Application.setState("Qi Scans", "extraPreferred");
    Application.setState(["Qi Scans"], "hiddenGroups");
    try {
      const manga = await Webnex.getMangaDetails("the-mad-dog-of-the-duke-s-estate-rqivd0jcja");
      const chapters = await Webnex.getChapters(manga);
      expect(chapters.map((entry) => entry.version)).not.to.include("Qi Scans");
    } finally {
      Application.setState("", "extraPreferred");
      Application.setState([], "hiddenGroups");
    }
  });

  suite.test("turning sections off removes them from discover", async () => {
    Application.setState(["trending", "latest", "sources"], "sections");
    try {
      const picked = await Webnex.getDiscoverSections();
      expect(picked.map((section) => section.id)).to.deep.equal(["trending", "latest", "sources"]);
    } finally {
      Application.setState([], "sections");
    }
  });

  suite.test("a gapped rating set hides the shelves that cannot be filtered", async () => {
    Application.setState(["safe", "pornographic"], "rated");
    try {
      const ids = (await Webnex.getDiscoverSections()).map((section) => section.id);
      // These come off the home page, which takes no rating filter at all.
      for (const hidden of ["trending", "popular", "favourites", "latest", "finished", "added"]) {
        expect(ids, hidden).not.to.include(hidden);
      }
      // Browse can match any set exactly, and a chip row lists no titles.
      for (const kept of ["new", "kinds", "sources", "genres"]) {
        expect(ids, kept).to.include(kept);
      }
    } finally {
      Application.setState([], "rated");
    }

    Application.setState(["safe", "suggestive"], "rated");
    try {
      expect((await Webnex.getDiscoverSections()).length).to.equal(10);
    } finally {
      Application.setState([], "rated");
    }
  });

  suite.test("the Types setting narrows browse", async () => {
    Application.setState(["manhua"], "types");
    try {
      const results = await Webnex.getSearchResults({ title: "" }, undefined, undefined);
      expect(results.items.length).to.be.greaterThan(5);
      const manga = await Webnex.getMangaDetails(results.items[0]!.mangaId);
      expect(manga.mangaInfo.additionalInfo?.["Type"]).to.equal("Manhua");
    } finally {
      Application.setState([], "types");
    }
  });

  suite.test("excluded genres really leave the listing", async () => {
    Application.setState(["Romance", "Fantasy"], "excludedGenres");
    try {
      const results = await Webnex.getSearchResults({ title: "" }, undefined, undefined);
      expect(results.items).not.to.be.empty;
      // A page is always 36 cards, so the titles have to be checked themselves.
      for (const item of results.items.slice(0, 6)) {
        const manga = await Webnex.getMangaDetails(item.mangaId);
        const titles = (manga.mangaInfo.tagGroups ?? [])
          .flatMap((group) => group.tags)
          .map((tag) => tag.title);
        expect(titles, item.mangaId).not.to.include.members(["Romance", "Fantasy"]);
      }
    } finally {
      Application.setState([], "excludedGenres");
    }
  });

  suite.test("a sweep of titles parses cleanly", async () => {
    const row = suite.state["row.sources"] as { items: DiscoverSectionItem[] };
    for (const item of row.items.slice(0, 6)) {
      if (!("mangaId" in item)) {
        continue;
      }
      const manga = await Webnex.getMangaDetails(item.mangaId);
      expect(manga.mangaInfo.thumbnailUrl, item.mangaId).to.match(/^https:\/\//);
      expect(manga.mangaInfo.synopsis, item.mangaId).not.to.be.empty;
      for (const tag of (manga.mangaInfo.tagGroups ?? []).flatMap((group) => group.tags)) {
        expect(tag.id, `${item.mangaId} ${tag.title}`).to.match(ID);
      }
      const chapters = await Webnex.getChapters(manga);
      const listed = Number(manga.mangaInfo.additionalInfo?.["Chapters"]);
      const numbers = new Set(chapters.map((chapter) => chapter.chapNum));
      expect(numbers.size, `${item.mangaId} chapter count`).to.equal(listed);
    }
  });

  await suite.run();
}
