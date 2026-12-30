/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { CloudflareError } from "@paperback/types";

import { DOMAIN } from "./models";

const ACCESS_URL = `${DOMAIN}/mdx-reader-access/`;
const IMAGE_PREFIX = "/mdx-reader-image/";

interface AccessReply {
  success?: boolean;
  data?: {
    code?: string;
    challenge?: string;
    turnstileRequired?: boolean;
    grant?: string;
    serverTime?: number;
    pages?: [path: string, ticket: string][];
  };
}

interface ImageAccess {
  grant: string;
  ticket: string;
  clockOffset: number;
}

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function base64url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const chunk = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const digits = Math.min(bytes.length - i, 3) + 1;
    for (let d = 0; d < digits; d++) {
      out += BASE64URL[(chunk >> (18 - 6 * d)) & 63];
    }
  }
  return out;
}

/** WebCrypto signs as raw r|s, the site reads DER. */
function toDer(raw: Uint8Array): Uint8Array {
  const integer = (value: Uint8Array): number[] => {
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) {
      start++;
    }
    const part = Array.from(value.subarray(start));
    if (part[0]! & 0x80) {
      part.unshift(0);
    }
    return [2, part.length, ...part];
  };
  const pair = [...integer(raw.subarray(0, 32)), ...integer(raw.subarray(32))];
  return new Uint8Array([0x30, pair.length, ...pair]);
}

function utf8(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(text));
}

/**
 * Asks the site for a chapter's images. The site decides whether a check is
 * needed; when it is, the reader completes it from the app's own banner.
 */
export class ChapterAccess {
  private keys?: Promise<{ publicKey: string; signKey: CryptoKey }>;
  private readonly images = new Map<string, ImageAccess>();

  async open(claim: string, chapterUrl: string): Promise<string[]> {
    const begin = await this.request(claim, chapterUrl, {
      reader_step: "challenge",
      manual_verification: "0",
    });
    const { challenge, turnstileRequired } = begin.data ?? {};
    if (!challenge || turnstileRequired !== false) {
      throw await this.checkRequired(chapterUrl);
    }

    const result = await this.request(claim, chapterUrl, {
      reader_step: "grant",
      chapter_challenge: challenge,
      reader_signature: await this.sign(
        ["reader-document-challenge-v1", DOMAIN, claim, challenge].join("|"),
      ),
      "cf-turnstile-response": "",
    });
    const { grant, serverTime, pages } = result.data ?? {};
    if (!grant || !serverTime || !pages?.length) {
      throw await this.checkRequired(chapterUrl);
    }

    const clockOffset = serverTime - Date.now() / 1000;
    return pages.map(([path, ticket]) => {
      this.images.set(path, { grant, ticket, clockOffset });
      return DOMAIN + path;
    });
  }

  /** Headers for one page image, or nothing when the URL is not one of ours. */
  async imageHeaders(url: string): Promise<Record<string, string>> {
    const path = url.startsWith(DOMAIN + IMAGE_PREFIX) ? url.slice(DOMAIN.length) : "";
    const image = this.images.get(path);
    if (!image) {
      return {};
    }

    const { grant, ticket, clockOffset } = image;
    const timestamp = String(Math.floor(Date.now() / 1000 + clockOffset));
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const signature = await this.sign(
      ["reader-image-v1", grant.split(".")[1], timestamp, nonce, path].join("|"),
    );

    return {
      "x-mdx-reader-grant": grant,
      "x-mdx-reader-proof": [timestamp, nonce, ticket, signature].join("."),
    };
  }

  private async request(
    claim: string,
    chapterUrl: string,
    fields: Record<string, string>,
  ): Promise<AccessReply> {
    const { publicKey } = await this.readerKeys();
    const form = { chapter_claim: claim, reader_public_key: publicKey, ...fields };
    const [response, buffer] = await Application.scheduleRequest({
      url: ACCESS_URL,
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        origin: DOMAIN,
        referer: chapterUrl,
      },
      body: Object.entries(form)
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join("&"),
    });

    if (response.status === 429) {
      throw new Error("MadaraDex is limiting chapter requests. Wait a minute and try again.");
    }

    let reply: AccessReply | undefined;
    try {
      reply = JSON.parse(Application.arrayBufferToUTF8String(buffer)) as AccessReply;
    } catch {
      // A refusal comes back as an HTML page.
    }

    if (reply?.data?.code === "browser_required" || reply?.data?.code === "restricted") {
      throw new Error("MadaraDex does not allow chapter images on this connection or app.");
    }
    if (!reply?.success) {
      throw await this.checkRequired(chapterUrl);
    }
    return reply;
  }

  // The check only exists on chapter pages, so the banner has to open one.
  private async checkRequired(chapterUrl: string): Promise<CloudflareError> {
    return new CloudflareError(
      {
        url: chapterUrl,
        method: "GET",
        headers: {
          referer: `${DOMAIN}/`,
          "user-agent": await Application.getDefaultUserAgent(),
        },
      },
      "Bot verification detected, bypass it to continue!",
    );
  }

  private readerKeys(): Promise<{ publicKey: string; signKey: CryptoKey }> {
    this.keys ??= (async () => {
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
        "sign",
        "verify",
      ]);
      const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
      return { publicKey: base64url(new Uint8Array(spki)), signKey: pair.privateKey };
    })();
    return this.keys;
  }

  private async sign(message: string): Promise<string> {
    const { signKey } = await this.readerKeys();
    const raw = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signKey,
      utf8(message),
    );
    return base64url(toDer(new Uint8Array(raw)));
  }
}
