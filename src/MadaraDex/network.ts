/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { PaperbackInterceptor, type Request, type Response } from "@paperback/types";

import { bypassCookies, checkRequired, noteProbeRequest, noteSent, userAgent } from "./bypass";
import { DOMAIN, parsePageHandle } from "./models";
import { CIPHER_PREFIX, type ChapterAccess } from "./reader";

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
    // Does a visible web view's own traffic come through here at all?
    if (request.url.includes("mdxprobe")) {
      noteProbeRequest(request.url);
    }
    if (request.url.includes("/mdx-reader-access/")) {
      noteSent(Object.keys(request.cookies ?? {}), request.headers["user-agent"] ?? "");
    }

    // A page the reader asked for: send it to the encrypted image instead.
    const handle = parsePageHandle(request.url);
    if (handle) {
      const target = await this.access.cipherTarget(handle.chapterUrl, handle.index);
      request.url = target.url;
      request.method = "GET";
      request.headers = { ...request.headers, ...target.headers };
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

    if (request.url.startsWith(DOMAIN + CIPHER_PREFIX)) {
      return await this.access.decrypt(request.url, response, data);
    }

    return data;
  }
}
