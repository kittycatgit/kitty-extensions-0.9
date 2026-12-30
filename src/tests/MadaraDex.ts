/* eslint-disable @typescript-eslint/no-unused-expressions */
import { CloudflareError, type Chapter, type TestLogger } from "@paperback/types";
import { expect } from "chai";

import { MadaraDex } from "../MadaraDex/main.js";
import sourceInfo from "../MadaraDex/pbconfig.js";
import { TestSuite, registerDefaultTests } from "./suite.js";

// A post id, which is what libraries carried over from the Inkdex release hold.
const SERIES = "767";

export async function runTests(logger: TestLogger) {
  const suite = new TestSuite("MadaraDex tests", logger);
  registerDefaultTests(suite, MadaraDex, sourceInfo, {
    searchResultsProviding: {
      getSearchResults: [{ title: "secret class" }, undefined, undefined],
    },
    mangaProviding: { getMangaDetails: [SERIES] },
    chapterProviding: false,
  });

  suite.test("every home row fills", async () => {
    for (const section of await MadaraDex.getDiscoverSections()) {
      const result = await MadaraDex.getDiscoverSectionItems(section, undefined);
      expect(result.items.length, section.id).to.be.greaterThan(0);
    }
  });

  suite.test("filters narrow the index and pages do not repeat", async () => {
    const query = { title: "", metadata: { status: "end", genres: { "9": "included" as const } } };
    const first = await MadaraDex.getSearchResults(query, undefined, undefined);
    expect(first.items.length).to.be.greaterThan(0);

    const all = await MadaraDex.getSearchResults({ title: "" }, undefined, undefined);
    const next = await MadaraDex.getSearchResults({ title: "" }, all.metadata as never, undefined);
    const seen = new Set(all.items.map((item) => item.mangaId));
    expect(next.items.length).to.be.greaterThan(0);
    expect(next.items.some((item) => seen.has(item.mangaId))).to.be.false;
  });

  suite.test("the chapter list is complete, dated and unique", async () => {
    const manga = await MadaraDex.getMangaDetails(SERIES);
    const chapters = await MadaraDex.getChapters(manga);
    expect(chapters.length).to.be.greaterThan(160);
    expect(new Set(chapters.map((chapter) => chapter.chapterId)).size).to.equal(chapters.length);
    expect(chapters.every((chapter) => chapter.publishDate)).to.be.true;
    suite.state["chapter"] = chapters[0];
  });

  // The reader has to pass the site's check, so without one only the banner is right.
  suite.test("a chapter opens or asks for the check", async () => {
    try {
      const details = await MadaraDex.getChapterDetails(suite.state["chapter"] as Chapter);
      expect("pages" in details && details.pages.length).to.be.greaterThan(0);
    } catch (error) {
      expect(error).to.be.instanceOf(CloudflareError);
    }
  });

  await suite.run();
}
