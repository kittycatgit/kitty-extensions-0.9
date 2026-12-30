/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { p256 } from "@noble/curves/nist.js";

import { checkRequired } from "./bypass";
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

// DER header of an uncompressed P-256 public key.
const SPKI_HEADER = [
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/**
 * Asks the site for a chapter's images. The site decides whether a check is
 * needed; when it is, the reader completes it from the app's own banner.
 */
export class ChapterAccess {
  private keys?: { publicKey: string; secretKey: Uint8Array };
  private readonly images = new Map<string, ImageAccess>();

  async open(claim: string, chapterUrl: string): Promise<string[]> {
    const begin = await this.request(claim, chapterUrl, {
      reader_step: "challenge",
      manual_verification: "0",
    });
    const { challenge, turnstileRequired } = begin.data ?? {};
    if (!challenge || turnstileRequired !== false) {
      throw await checkRequired(chapterUrl, "a new check is required");
    }

    const result = await this.request(claim, chapterUrl, {
      reader_step: "grant",
      chapter_challenge: challenge,
      reader_signature: this.sign(
        ["reader-document-challenge-v1", DOMAIN, claim, challenge].join("|"),
      ),
      "cf-turnstile-response": "",
    });
    const { grant, serverTime, pages } = result.data ?? {};
    if (!grant || !serverTime || !pages?.length) {
      throw await checkRequired(chapterUrl, "no images were granted");
    }

    const clockOffset = serverTime - Date.now() / 1000;
    return pages.map(([path, ticket]) => {
      this.images.set(path, { grant, ticket, clockOffset });
      return DOMAIN + path;
    });
  }

  /** Headers for one page image, or nothing when the URL is not one of ours. */
  imageHeaders(url: string): Record<string, string> {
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
    const signature = this.sign(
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
    const { publicKey } = this.readerKeys();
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

    const body = Application.arrayBufferToUTF8String(buffer);
    let reply: AccessReply | undefined;
    try {
      reply = JSON.parse(body) as AccessReply;
    } catch {
      // A refusal comes back as an HTML page.
    }

    if (reply?.data?.code === "browser_required" || reply?.data?.code === "restricted") {
      throw new Error("MadaraDex does not allow chapter images on this connection or app.");
    }
    if (!reply?.success) {
      const step = fields["reader_step"];
      // Say what the answer was, so a firewall page and the site's own refusal read apart.
      const said = body
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 140);
      const kind = response.headers?.["content-type"] ?? "no content type";
      throw await checkRequired(
        chapterUrl,
        `${step} answered ${response.status}, ${kind}: ${said || "empty body"}`,
      );
    }
    return reply;
  }

  // The app's own crypto.subtle has no ECDSA.
  private readerKeys(): { publicKey: string; secretKey: Uint8Array } {
    if (!this.keys) {
      const { secretKey } = p256.keygen();
      const point = p256.getPublicKey(secretKey, false);
      this.keys = { publicKey: base64url(new Uint8Array([...SPKI_HEADER, ...point])), secretKey };
    }
    return this.keys;
  }

  private sign(message: string): string {
    const { secretKey } = this.readerKeys();
    return base64url(p256.sign(new TextEncoder().encode(message), secretKey, { format: "der" }));
  }
}
