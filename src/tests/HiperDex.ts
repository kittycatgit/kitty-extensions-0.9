/* eslint-disable @typescript-eslint/no-unused-expressions */
import { DiscoverSectionType, type TestLogger } from "@paperback/types";
import { expect } from "chai";

import { HiperDex } from "../HiperDex/main.js";
import sourceInfo from "../HiperDex/pbconfig.js";
import { TestSuite, registerDefaultTests } from "./suite.js";

const SERIES = "someone-stop-her-7de80a82";

// Covers and pages come off a storage host of their own, so a cover that still
// points at the site is a sign the API changed shape.
const MEDIA = /^https:\/\/[a-z0-9-]+\.r2d2storage\.com\//;

export async function runTests(logger: TestLogger) {
  const suite = new TestSuite("HiperDex tests", logger);
  registerDefaultTests(suite, HiperDex, sourceInfo, {
    searchResultsProviding: {
      getSearchResults: [{ title: "adventurer" }, undefined, undefined],
    },
    mangaProviding: {
      getMangaDetails: [SERIES],
    },
  });

  suite.test("the discover rows are the site's listings, hero first", async () => {
    const sections = await HiperDex.getDiscoverSections();
    expect(sections.map((section) => section.id)).to.deep.equal([
      "trending-day",
      "latest-chapters",
      "trending-week",
      "trending-month",
      "latest-manga",
      "latest-manhwa",
      "latest-manhua",
      "genres",
    ]);
    expect(sections[0]!.type).to.equal(DiscoverSectionType.featured);
    expect(sections[1]!.type).to.equal(DiscoverSectionType.chapterUpdates);
    expect(sections[7]!.type).to.equal(DiscoverSectionType.genres);
  });

  suite.test("every row fills with items the storage host serves", async () => {
    for (const section of await HiperDex.getDiscoverSections()) {
      const result = await HiperDex.getDiscoverSectionItems(section, undefined);
      expect(result.items.length, section.id).to.be.greaterThan(0);

      for (const item of result.items) {
        if (item.type === "genresCarouselItem") {
          expect(item.name, section.id).to.not.be.empty;
          continue;
        }

        expect(item.mangaId, section.id).to.not.be.empty;
        expect(item.title, section.id).to.not.be.empty;
        expect(item.imageUrl, `${section.id} / ${item.title}`).to.match(MEDIA);
      }
    }
  });

  suite.test("recent updates carries the chapter it is announcing", async () => {
    const sections = await HiperDex.getDiscoverSections();
    const latest = await HiperDex.getDiscoverSectionItems(sections[1]!, undefined);
    expect(latest.items.length).to.be.greaterThan(10);
    expect(latest.metadata).to.deep.equal({ page: 2 });

    for (const item of latest.items) {
      expect(item.type).to.equal("chapterUpdatesCarouselItem");
      if (item.type !== "chapterUpdatesCarouselItem") {
        continue;
      }
      expect(item.chapterId, item.title).to.not.be.empty;
      expect(item.subtitle, item.title).to.match(/^Chapter [\d.]+$/);
    }
  });

  suite.test("the genre chips are searches the API answers", async () => {
    const sections = await HiperDex.getDiscoverSections();
    const chips = await HiperDex.getDiscoverSectionItems(sections[7]!, undefined);
    expect(chips.items.length).to.be.greaterThan(20);

    const first = chips.items[0]!;
    expect(first.type).to.equal("genresCarouselItem");
    if (first.type !== "genresCarouselItem") {
      return;
    }

    const found = await HiperDex.getSearchResults(first.searchQuery, undefined, undefined);
    expect(found.items.length, first.name).to.be.greaterThan(0);
  });

  suite.test("a filter narrows the catalogue and pages disjointly", async () => {
    const form = await HiperDex.getAdvancedSearchForm({ title: "" });
    expect(form.getSections().length).to.be.greaterThan(1);

    const all = await HiperDex.getSearchResults({ title: "" }, undefined, undefined);
    expect(all.items.length).to.be.greaterThan(0);

    const next = await HiperDex.getSearchResults({ title: "" }, all.metadata as never, undefined);
    const seen = new Set(all.items.map((item) => item.mangaId));
    expect(next.items.length).to.be.greaterThan(0);
    for (const item of next.items) {
      expect(seen.has(item.mangaId), item.title).to.be.false;
    }

    const completed = await HiperDex.getSearchResults(
      { title: "", metadata: { status: "completed" } },
      undefined,
      undefined,
    );
    expect(completed.items.length).to.be.greaterThan(0);
    expect(completed.items.length).to.be.at.most(all.items.length);
  });

  suite.test("details read the whole record the API publishes", async () => {
    const manga = await HiperDex.getMangaDetails(SERIES);
    const info = manga.mangaInfo;

    expect(info.primaryTitle).to.not.be.empty;
    expect(info.thumbnailUrl).to.match(MEDIA);
    expect(info.synopsis.length).to.be.greaterThan(40);
    expect(info.synopsis).to.not.match(/<[a-z]/i);
    expect(info.status).to.match(/ongoing|completed|hiatus|cancelled/i);
    expect(info.tagGroups?.[0]?.tags.length).to.be.greaterThan(0);
    // Ids reach search as they are, so a display name with a space would fail.
    for (const tag of info.tagGroups?.[0]?.tags ?? []) {
      expect(tag.id, tag.title).to.match(/^[a-z0-9-]+$/);
    }
    expect(info.additionalInfo?.["Type"]).to.match(/Manga|Manhwa|Manhua/);
    expect(Number(info.additionalInfo?.["Chapters"])).to.be.greaterThan(0);
  });

  suite.test("the chapter list is numbered, dated and unique", async () => {
    const manga = await HiperDex.getMangaDetails(SERIES);
    const chapters = await HiperDex.getChapters(manga);

    expect(chapters.length).to.be.greaterThan(50);
    expect(new Set(chapters.map((chapter) => chapter.chapterId)).size).to.equal(chapters.length);
    expect(chapters[0]!.chapNum).to.be.greaterThan(chapters[chapters.length - 1]!.chapNum);
    expect(chapters.filter((chapter) => chapter.publishDate).length).to.equal(chapters.length);
    // The reader route is addressed by number, so the id has to be exactly that.
    for (const chapter of chapters) {
      expect(chapter.chapterId).to.equal(chapter.chapNum.toString());
    }

    suite.state["chapter"] = chapters[chapters.length - 1];
  });

  suite.test("a chapter lists its pages in order", async () => {
    const chapter = suite.state["chapter"] as Awaited<
      ReturnType<typeof HiperDex.getChapters>
    >[number];
    const details = await HiperDex.getChapterDetails(chapter);

    expect("pages" in details).to.be.true;
    if (!("pages" in details)) {
      return;
    }

    expect(details.pages.length).to.be.greaterThan(3);
    expect(new Set(details.pages).size).to.equal(details.pages.length);
    for (const page of details.pages) {
      expect(page).to.match(MEDIA);
    }

    suite.state["page"] = details.pages[0];
  });

  suite.test("a page url serves real image bytes", async () => {
    const page = suite.state["page"] as string;
    const [response, buffer] = await Application.scheduleRequest({ url: page, method: "GET" });

    expect(
      response.status,
      // Both halves of the reader hang off this host, so when it refuses the
      // source can list a chapter and still show nothing.
      `${page} answered ${response.status}; if that is a Cloudflare block the storage host is refusing everyone, not just us`,
    ).to.equal(200);

    const head = Array.from(new Uint8Array(buffer.slice(0, 16)))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    expect(head).to.match(/(89504e47|ffd8ff|57454250|474946|6674797061766966)/);
  });

  await suite.run();
}
