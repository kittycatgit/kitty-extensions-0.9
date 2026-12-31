/* eslint-disable @typescript-eslint/no-unused-expressions */
import { type TestLogger } from "@paperback/types";
import { expect } from "chai";
import * as cheerio from "cheerio";

import { MadaraDex } from "../MadaraDex/main.js";
import { DOMAIN } from "../MadaraDex/models.js";
import { parseChapterClaim, parseProtection } from "../MadaraDex/parsers.js";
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
  });

  suite.test("the reader still protects its images the way the extension reads them", async () => {
    const manga = await MadaraDex.getMangaDetails(SERIES);
    const chapters = await MadaraDex.getChapters(manga);
    const slug = Application.getState(SERIES) as string;
    const url = `${DOMAIN}/title/${slug}/${chapters[0]!.chapterId}/`;

    const [response, buffer] = await Application.scheduleRequest({ url, method: "GET" });
    expect(response.status, url).to.equal(200);
    const $ = cheerio.load(Application.arrayBufferToUTF8String(buffer));

    const config = parseProtection($);
    expect(config, "protection config").to.not.be.undefined;
    expect(config!.scheme, "image scheme").to.equal(8);
    expect(config!.configured, "images turned on").to.be.true;
    expect(config!.siteKey, "check site key").to.match(/^0x[A-Za-z0-9_-]+$/);
    expect(config!.imagePrefix).to.equal("/mdx-reader-image/");
    expect(parseChapterClaim($), "chapter claim").to.not.equal("");
  });

  // Opening a chapter needs the app's web view, which this harness does not have.

  await suite.run();
}
