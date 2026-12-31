/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { PaperbackInterceptor, type Request, type Response } from "@paperback/types";

import { bypassCookies, checkRequired, noteSent, userAgent } from "./bypass";
import { DOMAIN, parsePageHandle } from "./models";
import type { ChapterAccess } from "./reader";

const CHAPTER_URL = /\/title\/[^/?#]+\/[^/?#]+/;

export class MadaraDexInterceptor extends PaperbackInterceptor {
  private readonly access: ChapterAccess;

  constructor(id: string, access: ChapterAccess) {
    super(id);
    this.access = access;
  }

  override async interceptRequest(request: Request): Promise<Request> {
    request.headers = {
      referer: `${DOMAIN}/`,
      ...request.headers,
      "user-agent": await userAgent(),
    };
    if (request.url.startsWith(`${DOMAIN}/`)) {
      request.cookies = { ...bypassCookies(), ...request.cookies };
    }
    if (request.url.includes("/mdx-reader-access/")) {
      noteSent(Object.keys(request.cookies ?? {}), request.headers["user-agent"] ?? "");
    }

    return request;
  }

  override async interceptResponse(
    request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    if (response.headers?.["cf-mitigated"] === "challenge") {
      // A check met on a chapter has to be finished on that chapter's page.
      const referer = request.headers?.["referer"] ?? "";
      const chapter = [request.url, referer].find((url) => CHAPTER_URL.test(url));
      const path = request.url.slice(DOMAIN.length).split("?")[0];
      throw await checkRequired(chapter ?? DOMAIN, `Cloudflare challenge on ${path}`);
    }

    // The app asked for one of the site's pictures; it gets the chapter page
    // the handle stands for, which is why it is willing to draw it.
    const handle = parsePageHandle(request.url);
    if (handle) {
      return await this.access.page(handle.chapterUrl, handle.index);
    }

    return data;
  }
}
