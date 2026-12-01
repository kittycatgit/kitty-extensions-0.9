/* eslint-disable @typescript-eslint/no-unused-expressions */
import { DiscoverSectionType, type Chapter, type TestLogger } from "@paperback/types";
import { expect } from "chai";

import { KeroScans } from "../KeroScans/main.js";
import sourceInfo from "../KeroScans/pbconfig.js";
import { TestSuite, registerDefaultTests } from "./suite.js";

const SERIES = "become-an-adventurer-defeating-dungeons-with-a-skillboard";

// One long list with decimal chapter numbers, so paging and the "Ch. 91.3"
// form are both covered.
const LONG = "chiyu-mahou-no-machigatta-tsukaikata-senjou-o-kakeru-kaifuku-youin";

// The only series that credits an author and an artist in its page record.
const CREDITED =
  "sono-akuyaku-kizoku-mama-heroine-ga-sukisugiru-shinshi-na-doryoku-de-saikyou-to-nari-fuguu-na";

export async function runTests(logger: TestLogger) {
  const suite = new TestSuite("KeroScans tests", logger);
  registerDefaultTests(suite, KeroScans, sourceInfo, {
    searchResultsProviding: {
      getSearchResults: [{ title: "adventurer" }, undefined, undefined],
    },
    mangaProviding: {
      getMangaDetails: [SERIES],
    },
    // The newest chapters are coin-locked, so the reader is checked against an
    // older one below instead.
    chapterProviding: {
      getChapters: false,
      getChapterDetails: false,
    },
  });

  suite.test("the site's own sections are the discover rows, in its order", async () => {
    const sections = await KeroScans.getDiscoverSections();
    expect(sections.map((section) => section.id)).to.deep.equal([
      "featured",
      "popular",
      "latest",
      "added",
      "completed",
      "types",
    ]);
    // What the site promotes goes in the hero; new chapters go under it.
    expect(sections[0]!.type).to.equal(DiscoverSectionType.featured);
    expect(sections[2]!.type).to.equal(DiscoverSectionType.chapterUpdates);
  });

  suite.test("every discover row yields items with covers", async () => {
    for (const section of await KeroScans.getDiscoverSections()) {
      const result = await KeroScans.getDiscoverSectionItems(section, undefined);
      expect(result.items.length, section.id).to.be.greaterThan(0);
      for (const item of result.items) {
        if (item.type !== "genresCarouselItem") {
          expect(item.imageUrl, section.id).to.match(/^https:\/\/keroscans\.net\/media\//);
        }
      }
    }
  });

  suite.test("the featured carousel says it below the title, two genres at most", async () => {
    const sections = await KeroScans.getDiscoverSections();
    const featured = await KeroScans.getDiscoverSectionItems(sections[0]!, undefined);
    expect(featured.items.length).to.be.greaterThan(3);

    for (const item of featured.items) {
      expect(item.type).to.equal("featuredCarouselItem");
      if (item.type !== "featuredCarouselItem") {
        continue;
      }
      expect(item.infoItems, item.title).to.not.be.undefined;
      expect(item.infoItems!.length, item.title).to.be.at.most(2);
      const genres = item.infoItems!.find((info) => info.symbol === "tag");
      if (genres) {
        expect(genres.text.split(",").length, genres.text).to.be.at.most(2);
      }
    }
  });

  suite.test("latest updates is one dated row per new chapter", async () => {
    const sections = await KeroScans.getDiscoverSections();
    const latest = await KeroScans.getDiscoverSectionItems(sections[2]!, undefined);
    expect(latest.items.length).to.be.greaterThan(10);
    // The feed links the page after it, which is what keeps the rail scrolling.
    expect(latest.metadata).to.deep.equal({ page: 2 });

    for (const item of latest.items) {
      expect(item.type).to.equal("chapterUpdatesCarouselItem");
      if (item.type !== "chapterUpdatesCarouselItem") {
        continue;
      }
      expect(item.chapterId, item.title).to.not.be.empty;
      expect(item.publishDate, item.title).to.be.a("date");
      expect(item.subtitle, item.title).to.match(/^Ch\. [\d.]+ • (Manga|Manhwa|Manhua)$/);
    }
  });

  suite.test("the type chips are searches the site can answer", async () => {
    const sections = await KeroScans.getDiscoverSections();
    const chips = await KeroScans.getDiscoverSectionItems(sections[5]!, undefined);
    expect(chips.items.map((item) => ("name" in item ? item.name : ""))).to.deep.equal([
      "Manga",
      "Manhwa",
      "Manhua",
    ]);

    const manhwa = await KeroScans.getSearchResults(
      { title: "", metadata: { type: "manhwa" } },
      undefined,
      undefined,
    );
    expect(manhwa.items.length).to.be.greaterThan(0);
  });

  suite.test("a genre narrows the listing and two narrow it further", async () => {
    const form = await KeroScans.getAdvancedSearchForm({ title: "" });
    expect(form.getSections().length).to.be.greaterThan(1);

    const all = await KeroScans.getSearchResults({ title: "" }, undefined, undefined);
    const one = await KeroScans.getSearchResults(
      { title: "", metadata: { genre: ["ecchi"] } },
      undefined,
      undefined,
    );
    const two = await KeroScans.getSearchResults(
      { title: "", metadata: { genre: ["ecchi", "comedy"] } },
      undefined,
      undefined,
    );

    expect(one.items.length, "ecchi").to.be.greaterThan(0);
    expect(one.items.length, "ecchi is not the whole catalog").to.be.lessThan(all.items.length);
    // Repeated `genre[]` keys mean AND, so the pair is a subset of the single.
    expect(two.items.length, "ecchi + comedy").to.be.greaterThan(0);
    expect(two.items.length).to.be.at.most(one.items.length);
    const singles = new Set(one.items.map((item) => item.mangaId));
    for (const item of two.items) {
      expect(singles.has(item.mangaId), item.title).to.be.true;
    }
  });

  suite.test("the year filter narrows and the tag filter works", async () => {
    const year = await KeroScans.getSearchResults(
      { title: "", metadata: { year: "2026" } },
      undefined,
      undefined,
    );
    expect(year.items.length).to.be.greaterThan(0);
    expect(year.items.length).to.be.lessThan(24);

    const tagged = await KeroScans.getSearchResults(
      { title: "", metadata: { tag: ["isekai"] } },
      undefined,
      undefined,
    );
    expect(tagged.items.length).to.be.greaterThan(0);
  });

  suite.test("a title search runs through /search and pages", async () => {
    const found = await KeroScans.getSearchResults({ title: "adventurer" }, undefined, undefined);
    expect(found.items.map((item) => item.mangaId)).to.include(SERIES);

    const wide = await KeroScans.getSearchResults({ title: "the" }, undefined, undefined);
    expect(wide.metadata).to.not.be.undefined;
    const next = await KeroScans.getSearchResults(
      { title: "the" },
      wide.metadata as never,
      undefined,
    );
    const first = new Set(wide.items.map((item) => item.mangaId));
    expect(next.items.length).to.be.greaterThan(0);
    for (const item of next.items) {
      expect(first.has(item.mangaId), item.title).to.be.false;
    }
  });

  suite.test("details and the chapter list are real", async () => {
    const manga = await KeroScans.getMangaDetails(SERIES);
    expect(manga.mangaInfo.primaryTitle).to.not.be.empty;
    expect(manga.mangaInfo.thumbnailUrl).to.match(/^https:\/\/keroscans\.net\/media\//);
    expect(manga.mangaInfo.synopsis.length).to.be.greaterThan(40);
    expect(manga.mangaInfo.synopsis).to.not.match(/<[a-z]/i);
    expect(manga.mangaInfo.status).to.match(/ongoing|completed|hiatus|cancelled/i);
    expect(manga.mangaInfo.tagGroups?.[0]?.tags.length).to.be.greaterThan(0);

    const chapters = await KeroScans.getChapters(manga);
    expect(chapters.length).to.be.greaterThan(5);
    expect(new Set(chapters.map((chapter) => chapter.chapterId)).size).to.equal(chapters.length);
    expect(chapters[0]!.chapNum).to.be.greaterThan(chapters[chapters.length - 1]!.chapNum);
    expect(chapters.filter((chapter) => chapter.publishDate).length).to.equal(chapters.length);
    // The reader is addressed by number, so the id has to be exactly that.
    for (const chapter of chapters) {
      expect(chapter.chapterId).to.equal(chapter.chapNum.toString());
    }
    suite.state["chapters"] = chapters;
  });

  suite.test("the author and artist are read where the site lists them", async () => {
    const manga = await KeroScans.getMangaDetails(CREDITED);
    expect(manga.mangaInfo.author).to.equal("NOZOMI Kota");
    expect(manga.mangaInfo.artist).to.equal("Oomine");
    expect(manga.mangaInfo.secondaryTitles.length).to.be.greaterThan(3);
  });

  suite.test("a long list is walked past its first page, decimals intact", async () => {
    const chapters = await KeroScans.getChapters(await KeroScans.getMangaDetails(LONG));
    // The series page embeds ten rows; the rest come off `partial=chapters`.
    expect(chapters.length).to.be.greaterThan(100);
    expect(new Set(chapters.map((chapter) => chapter.chapNum)).size).to.equal(chapters.length);

    const decimals = chapters.filter((chapter) => !Number.isInteger(chapter.chapNum));
    expect(decimals.length).to.be.greaterThan(0);
    for (const chapter of decimals) {
      expect(chapter.chapterId).to.match(/^\d+\.\d+$/);
    }

    const free = decimals.find((chapter) => !chapter.additionalInfo);
    if (free) {
      const details = await KeroScans.getChapterDetails(free);
      expect("pages" in details && details.pages.length > 0, `ch.${free.chapNum}`).to.be.true;
    }
  });

  suite.test("a coin-locked chapter says so instead of opening empty", async () => {
    const chapters = suite.state["chapters"] as Chapter[];
    const paid = chapters.find((chapter) => chapter.additionalInfo?.["Access"]);

    if (!paid) {
      return;
    }

    expect(paid.additionalInfo?.["Access"]).to.match(/coins|Paid/);
    let message = "";
    try {
      await KeroScans.getChapterDetails(paid);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).to.match(/paid/i);
  });

  suite.test("an older chapter serves pages in order", async () => {
    const chapters = suite.state["chapters"] as Chapter[];
    const details = await KeroScans.getChapterDetails(chapters[chapters.length - 1]!);
    expect("pages" in details).to.be.true;
    if ("pages" in details) {
      expect(details.pages.length).to.be.greaterThan(3);
      expect(new Set(details.pages).size).to.equal(details.pages.length);
      for (const page of details.pages) {
        expect(page).to.match(/^https:\/\/keroscans\.net\/media\/pages\//);
      }
      const [response, buffer] = await Application.scheduleRequest({
        url: details.pages[0]!,
        method: "GET",
      });
      expect(response.status).to.equal(200);
      const head = Array.from(new Uint8Array(buffer.slice(0, 16)))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      expect(head).to.match(/(89504e47|ffd8ff|57454250|474946|6674797061766966)/);
    }
  });

  await suite.run();
}
