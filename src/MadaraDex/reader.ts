/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import type { Cookie, Response } from "@paperback/types";
import type { CheerioAPI } from "cheerio";

import { checkRequired, hasClearance, noteRefusal } from "./bypass";
import { ReaderKeys, aesGcmDecrypt, fromBase64, sha256Base64url } from "./crypto";
import { DOMAIN, pageHandle } from "./models";
import { parseChapterClaim, parseProtection } from "./parsers";
import { turnstileToken } from "./turnstile";

export const CIPHER_PREFIX = "/mdx-reader-cipher/v1/";

const ACCESS_LABEL = "reader-document-challenge-v1";
const PROOF_LABEL = "reader-cipher-key-v1";
const IV_SIZE = 12;
// Pages kept addressable at once; a long chapter is well under this.
const TARGET_LIMIT = 400;
// By the first byte of the decrypted image.
const IMAGE_TYPES = ["", "avif", "gif", "jpeg", "png", "webp"];

export interface Protection {
  refreshUrl: string;
  imagePrefix: string;
  siteKey: string;
  action: string;
  scheme: number;
  configured: boolean;
}

interface AccessData {
  code?: string;
  challenge?: string;
  turnstileRequired?: boolean;
  retryChallenge?: boolean;
  grant?: string;
  scheme?: number | string;
  serverTime?: number;
  expiresAt?: number;
  pages?: [path: string, ticket: string][];
  cipher?: { revision: string; revisionProof: string; tickets: string[] };
}

interface AccessReply {
  status: number;
  success: boolean;
  data?: AccessData;
}

interface GrantPage {
  path: string;
  ticket: string;
  asset: string;
}

/** One chapter's signed access: a page list, a cache revision and a deadline. */
class Grant {
  readonly token: string;
  readonly id: string;
  readonly pages: GrantPage[];
  readonly revisionProof: string;
  private readonly serverTime: number;
  private readonly expiresAt: number;
  private readonly received = Date.now();

  constructor(config: Protection, data: AccessData) {
    const { grant, serverTime, expiresAt, pages, cipher } = data;
    if (!grant || !serverTime || !expiresAt || !pages?.length || !cipher) {
      throw new Error("MadaraDex granted no images for this chapter");
    }
    if (cipher.tickets?.length !== pages.length) {
      throw new Error("MadaraDex sent a page list its image keys do not cover");
    }

    this.token = grant;
    this.id = grant.split(".")[1] ?? "";
    this.revisionProof = cipher.revisionProof;
    this.serverTime = serverTime;
    this.expiresAt = expiresAt;
    this.pages = pages.map(([path, ticket], index) => {
      if (!path?.startsWith(config.imagePrefix) || !ticket) {
        throw new Error("MadaraDex sent a page list the extension does not understand");
      }
      return { path, ticket, asset: `${cipher.revision}.${cipher.tickets[index]}` };
    });
  }

  /** The site's clock, which every proof is timed against. */
  get now(): number {
    return this.serverTime + (Date.now() - this.received) / 1000;
  }

  get expired(): boolean {
    return this.now >= this.expiresAt - 10;
  }

  page(index: number): GrantPage {
    const page = this.pages[index];
    if (!page) {
      throw new Error(`MadaraDex did not grant page ${index + 1} of this chapter`);
    }
    return page;
  }
}

/**
 * Asks the site for a chapter's images: one signed grant for the chapter, then
 * an encrypted image and its own key for every page.
 */
export class ChapterAccess {
  private readonly keys = new ReaderKeys();
  private readonly loadPage: (url: string) => Promise<CheerioAPI>;
  private readonly cookiesFor: (url: string) => Cookie[];
  private readonly grants = new Map<string, Grant>();
  private readonly renewals = new Map<string, Promise<Grant>>();
  private readonly targets = new Map<string, { chapterUrl: string; index: number; grant: Grant }>();

  constructor(
    loadPage: (url: string) => Promise<CheerioAPI>,
    cookiesFor: (url: string) => Cookie[],
  ) {
    this.loadPage = loadPage;
    this.cookiesFor = cookiesFor;
  }

  /** Opens a chapter, running the site's check when it asks for one. */
  async open(chapterUrl: string, config: Protection, claim: string): Promise<string[]> {
    const grant = await this.authorize(chapterUrl, config, claim, true);
    return grant.pages.map((_, index) => pageHandle(chapterUrl, index));
  }

  /** Where the app fetches a page from: the encrypted image for the live grant. */
  async cipherTarget(
    chapterUrl: string,
    index: number,
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const grant = await this.grantFor(chapterUrl);
    const url = cipherUrl(grant.page(index));
    // Kept after use: the app asks for a page more than once - retries, the
    // next chapters it reads ahead - and every one of those arrives here.
    this.targets.delete(url);
    this.targets.set(url, { chapterUrl, index, grant });
    while (this.targets.size > TARGET_LIMIT) {
      const oldest = this.targets.keys().next();
      if (oldest.done) {
        break;
      }
      this.targets.delete(oldest.value);
    }
    return { url, headers: readerHeaders(chapterUrl) };
  }

  /** Turns an encrypted page into the image itself. */
  async decrypt(url: string, response: Response, data: ArrayBuffer): Promise<ArrayBuffer> {
    const target = this.targets.get(url);
    if (!target) {
      throw new Error("MadaraDex page arrived without a grant to open it with");
    }
    const { chapterUrl, index, grant } = target;

    // The key has to come from the grant the encrypted page was fetched for.
    const key = await this.imageKey(grant, chapterUrl, index);
    if (key) {
      return decryptImage(encrypted(response, data), key, response);
    }

    // A refused proof means the grant is spent: take a new one and fetch again.
    const renewed = await this.renew(chapterUrl, grant);
    const page = renewed.page(index);
    const [cipherResponse, cipherData] = await Application.scheduleRequest({
      url: cipherUrl(page),
      method: "GET",
      headers: readerHeaders(chapterUrl),
    });
    const renewedKey = await this.imageKey(renewed, chapterUrl, index);
    if (!renewedKey) {
      throw new Error("MadaraDex refused the key for this page twice");
    }
    return decryptImage(encrypted(cipherResponse, cipherData), renewedKey, response);
  }

  private async grantFor(chapterUrl: string): Promise<Grant> {
    const grant = this.grants.get(chapterUrl);
    if (grant && !grant.expired) {
      return grant;
    }
    return await this.renew(chapterUrl, grant);
  }

  /** One renewal at a time per chapter, however many pages are waiting on it. */
  private async renew(chapterUrl: string, rejected: Grant | undefined): Promise<Grant> {
    const current = this.grants.get(chapterUrl);
    if (current && current !== rejected && !current.expired) {
      return current;
    }

    const running = this.renewals.get(chapterUrl);
    if (running) {
      return await running;
    }

    const renewal = (async () => {
      const $ = await this.loadPage(chapterUrl);
      const config = parseProtection($);
      const claim = parseChapterClaim($);
      if (!config || !claim) {
        throw new Error("MadaraDex no longer offers this chapter's images");
      }
      // The web view cannot be opened from an interceptor, so a check here has
      // to be run by opening the chapter again.
      return await this.authorize(chapterUrl, config, claim, false);
    })().finally(() => this.renewals.delete(chapterUrl));

    this.renewals.set(chapterUrl, renewal);
    return await renewal;
  }

  private async authorize(
    chapterUrl: string,
    config: Protection,
    claim: string,
    allowCheck: boolean,
  ): Promise<Grant> {
    if (!config.configured) {
      throw new Error("MadaraDex has chapter images turned off right now");
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const begin = await this.request(config, claim, chapterUrl, {
        reader_step: "challenge",
        manual_verification: attempt > 0 ? "1" : "0",
      });
      const challenge = begin.data?.challenge;
      const turnstileRequired = begin.data?.turnstileRequired;
      if (!begin.success || !challenge || typeof turnstileRequired !== "boolean") {
        throw await checkRequired(chapterUrl, `the challenge step answered ${begin.status}`);
      }

      const signature = this.keys.sign([ACCESS_LABEL, DOMAIN, claim, challenge].join("|"));
      let token = "";
      if (turnstileRequired) {
        if (!allowCheck) {
          throw new Error("MadaraDex wants a new security check: open this chapter again");
        }
        token = await this.check(chapterUrl, config, signature);
      }

      const reply = await this.request(config, claim, chapterUrl, {
        reader_step: "grant",
        chapter_challenge: challenge,
        reader_signature: signature,
        "cf-turnstile-response": token,
      });
      if (attempt === 0 && reply.status === 403 && reply.data?.retryChallenge) {
        continue;
      }
      if (!reply.success) {
        throw await checkRequired(chapterUrl, `the grant step answered ${reply.status}`);
      }
      if (Number(reply.data?.scheme) !== config.scheme) {
        throw new Error(
          `MadaraDex serves its images as scheme ${reply.data?.scheme} now, the extension reads ${config.scheme}`,
        );
      }

      const grant = new Grant(config, reply.data ?? {});
      this.grants.set(chapterUrl, grant);
      return grant;
    }

    throw await checkRequired(chapterUrl, "the site asked for a new challenge twice");
  }

  private async check(chapterUrl: string, config: Protection, signature: string): Promise<string> {
    const context = sha256Base64url(signature);
    try {
      return await turnstileToken(chapterUrl, config, context, this.cookiesFor(chapterUrl));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      noteRefusal(reason);
      // The check passes by itself only for a device the site has cleared. The
      // banner cannot mint this chapter's token - that is bound to our own key
      // - but it is how the device earns the clearance that lets it.
      if (!hasClearance()) {
        throw await checkRequired(DOMAIN, `${reason} - no clearance yet`);
      }
      throw new Error(`MadaraDex could not verify this chapter: ${reason}`);
    }
  }

  /** The key for one page, or nothing when the site refuses the proof. */
  private async imageKey(
    grant: Grant,
    chapterUrl: string,
    index: number,
  ): Promise<Uint8Array | undefined> {
    const page = grant.page(index);
    const timestamp = String(Math.floor(grant.now));
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const proof = [
      timestamp,
      nonce,
      page.ticket,
      this.keys.sign([PROOF_LABEL, grant.id, timestamp, nonce, page.path, page.asset].join("|")),
    ].join(".");

    const [response, data] = await Application.scheduleRequest({
      url: DOMAIN + page.path,
      method: "POST",
      headers: {
        ...readerHeaders(chapterUrl),
        "x-mdx-reader-grant": grant.token,
        "x-mdx-reader-proof": proof,
        "x-mdx-cipher-asset": page.asset,
        "x-mdx-cipher-revision": grant.revisionProof,
      },
      body: "",
    });

    if (response.status === 403) {
      return undefined;
    }
    if (response.status === 429) {
      throw new Error("MadaraDex is limiting page requests. Wait a minute and try again.");
    }
    if (response.status !== 200 || header(response, "x-mdx-cipher-key") !== "1") {
      throw new Error(`MadaraDex answered ${response.status} for page ${index + 1}'s key`);
    }

    const key = fromBase64(Application.arrayBufferToUTF8String(data).trim());
    if (key.length !== 32) {
      throw new Error(`MadaraDex sent a ${key.length} byte key for page ${index + 1}`);
    }
    return key;
  }

  private async request(
    config: Protection,
    claim: string,
    chapterUrl: string,
    fields: Record<string, string>,
  ): Promise<AccessReply> {
    const form = {
      chapter_claim: claim,
      reader_public_key: this.keys.publicKey,
      ...fields,
    };
    const [response, buffer] = await Application.scheduleRequest({
      url: config.refreshUrl,
      method: "POST",
      headers: {
        ...readerHeaders(chapterUrl),
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        origin: DOMAIN,
      },
      body: Object.entries(form)
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join("&"),
    });

    if (response.status === 429) {
      throw new Error("MadaraDex is limiting chapter requests. Wait a minute and try again.");
    }

    const body = Application.arrayBufferToUTF8String(buffer);
    let reply: { success?: boolean; data?: AccessData } | undefined;
    try {
      reply = JSON.parse(body) as { success?: boolean; data?: AccessData };
    } catch {
      // A refusal comes back as an HTML page.
    }

    if (reply?.data?.code === "browser_required" || reply?.data?.code === "restricted") {
      throw new Error("MadaraDex does not allow chapter images on this connection or app.");
    }
    if (!reply) {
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
        `${fields["reader_step"]} answered ${response.status}, ${kind}: ${said || "empty body"}`,
      );
    }

    return { status: response.status, success: reply.success === true, data: reply.data };
  }
}

function cipherUrl(page: GrantPage): string {
  // The prefix is the site's own, the rest of the path names the cached image.
  return `${DOMAIN}${CIPHER_PREFIX}${page.path.replace(/^\/mdx-reader-image\//, "")}?mdx_asset=${page.asset}`;
}

/** The reader's own fetches; the site refuses them in cors mode. */
function readerHeaders(chapterUrl: string): Record<string, string> {
  return {
    accept: "*/*",
    "accept-language": "en-US,en;q=0.9",
    referer: chapterUrl,
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "same-origin",
    "sec-fetch-site": "same-origin",
  };
}

function encrypted(response: Response, data: ArrayBuffer): Uint8Array {
  if (response.status !== 200 || header(response, "x-mdx-cipher-image") !== "1") {
    throw new Error(`MadaraDex answered ${response.status} for an encrypted page`);
  }
  const bytes = new Uint8Array(data);
  if (bytes.length <= IV_SIZE + 17) {
    throw new Error("MadaraDex sent an encrypted page with nothing in it");
  }
  return bytes;
}

function decryptImage(bytes: Uint8Array, key: Uint8Array, response: Response): ArrayBuffer {
  const plain = aesGcmDecrypt(key, bytes.subarray(0, IV_SIZE), bytes.subarray(IV_SIZE));
  const type = IMAGE_TYPES[plain[0] ?? 0];
  if (!type) {
    throw new Error("MadaraDex sent a page in a format the extension does not know");
  }
  // It arrived as a stream of bytes; the app only draws it if it is told that
  // what came out of them is a picture.
  if (response.headers) {
    for (const name of Object.keys(response.headers)) {
      if (name.toLowerCase() === "content-type") {
        delete response.headers[name];
      }
    }
    response.headers["Content-Type"] = `image/${type}`;
  }
  return plain.slice(1).buffer as ArrayBuffer;
}

function header(response: Response, name: string): string {
  const headers = response.headers ?? {};
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
  return key ? headers[key]!.trim() : "";
}
