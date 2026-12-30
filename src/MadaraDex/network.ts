/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import {
  CloudflareError,
  PaperbackInterceptor,
  type Request,
  type Response,
} from "@paperback/types";

import { bypassCookies } from "./bypass";
import { DOMAIN } from "./models";
import type { ChapterAccess } from "./reader";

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
      "user-agent": await Application.getDefaultUserAgent(),
      ...this.access.imageHeaders(request.url),
    };
    if (request.url.startsWith(`${DOMAIN}/`)) {
      request.cookies = { ...bypassCookies(), ...request.cookies };
    }
    return request;
  }

  override async interceptResponse(
    _request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    if (response.headers?.["cf-mitigated"] === "challenge") {
      throw new CloudflareError(
        {
          url: DOMAIN,
          method: "GET",
          headers: {
            referer: `${DOMAIN}/`,
            "user-agent": await Application.getDefaultUserAgent(),
          },
        },
        "Bot verification detected, bypass it to continue!",
      );
    }
    return data;
  }
}
