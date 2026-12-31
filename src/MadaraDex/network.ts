/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  type CookieStorageInterceptor,
  PaperbackInterceptor,
  type Request,
  type Response,
} from "@paperback/types";

import { bypassCookies, checkRequired, noteSent, pruneCookies, userAgent } from "./bypass";
import { DOMAIN, parsePageHandle } from "./models";
import type { ChapterAccess } from "./reader";

const CHAPTER_URL = /\/title\/[^/?#]+\/[^/?#]+/;

export class MadaraDexInterceptor extends PaperbackInterceptor {
  private readonly access: ChapterAccess;
  private readonly jar: CookieStorageInterceptor;

  constructor(id: string, access: ChapterAccess, jar: CookieStorageInterceptor) {
    super(id);
    this.access = access;
    this.jar = jar;
  }

  override async interceptRequest(request: Request): Promise<Request> {
    request.headers = {
      referer: `${DOMAIN}/`,
      ...request.headers,
      "user-agent": await userAgent(),
    };
    if (request.url.startsWith(`${DOMAIN}/`)) {
      request.cookies = pruneCookies({ ...bypassCookies(), ...request.cookies });
      this.trimJar(request.cookies);
    }
    if (request.url.includes("/mdx-reader-access/")) {
      noteSent(Object.keys(request.cookies ?? {}), request.headers["user-agent"] ?? "");
    }

    return request;
  }

  // The app's own jar keeps every chapter cookie the site ever set, and they
  // all ride on the next request.
  private trimJar(sending: Record<string, string>): void {
    const jar = this.jar.cookies;
    if (jar.length <= Object.keys(sending).length) {
      return;
    }
    this.jar.cookies = jar.filter(
      (cookie) =>
        cookie.domain?.includes("madaradex") !== true || sending[cookie.name] !== undefined,
    );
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
