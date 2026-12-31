/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { CloudflareError, type Cookie } from "@paperback/types";

import { DOMAIN } from "./models";

const BYPASS_KEY = "madaradex.bypass";
const REFUSAL_KEY = "madaradex.refusal";
const AGENT_KEY = "madaradex.agent";
const SENT_KEY = "madaradex.sent";
const FRESH_MS = 5 * 60 * 1000;
interface Bypass {
  completedAt: number;
  reported: boolean;
  cookies: Record<string, string>;
  storageKeys: string[];
}

interface Refusal {
  at: number;
  reason: string;
}

// The site mints one of these per chapter and never drops them; both carry the
// time they were issued in front of the value.
const VOLATILE: { prefix: string; keep: number }[] = [
  { prefix: "__Host-mdx_challenge_", keep: 3 },
  { prefix: "__Host-mdx_document_", keep: 4 },
];
const COOKIE_BUDGET = 6000;

function cookieSize(cookies: Record<string, string>): number {
  return Object.entries(cookies).reduce(
    (size, [name, value]) => size + name.length + value.length + 2,
    0,
  );
}

/**
 * Keeps the cookie header short. Past 8 KB the site's edge answers every
 * request with "400 Request Header Or Cookie Too Large", and a reader who
 * opens enough chapters gets there.
 */
export function pruneCookies(cookies: Record<string, string>): Record<string, string> {
  const issued = (name: string) => Number((cookies[name] ?? "").split(".")[0]) || 0;
  const isVolatile = (name: string) => VOLATILE.some((group) => name.startsWith(group.prefix));
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(cookies)) {
    if (!isVolatile(name)) {
      kept[name] = value;
    }
  }

  const order: string[] = [];
  for (const group of VOLATILE) {
    const names = Object.keys(cookies).filter((name) => name.startsWith(group.prefix));
    names.sort((a, b) => issued(b) - issued(a));
    order.push(...names.slice(0, group.keep));
  }
  order.sort((a, b) => issued(b) - issued(a));

  let size = cookieSize(kept);
  for (const name of order) {
    const value = cookies[name] ?? "";
    if (size + name.length + value.length + 2 > COOKIE_BUDGET) {
      break;
    }
    kept[name] = value;
    size += name.length + value.length + 2;
  }

  return kept;
}

function loadBypass(): Bypass | undefined {
  return Application.getState(BYPASS_KEY) as Bypass | undefined;
}

function list(names: string[]): string {
  return names.join(", ") || "none";
}

/** The app's web view agent once known; the pass is only good for the agent that earned it. */
export async function userAgent(): Promise<string> {
  const stored = Application.getState(AGENT_KEY);
  return typeof stored === "string" && stored ? stored : await Application.getDefaultUserAgent();
}

// Never call this from an interceptor: the web view hangs there.
export async function learnUserAgent(): Promise<void> {
  if (Application.getState(AGENT_KEY)) {
    return;
  }

  const { result } = await Application.executeInWebView({
    source: { html: "<html></html>", baseUrl: DOMAIN, loadCSS: false, loadImages: false },
    inject: "return navigator.userAgent;",
    storage: { cookies: [] },
  });
  if (typeof result !== "string" || !result) {
    throw new Error("Could not read the app's web view user agent");
  }

  Application.setState(result, AGENT_KEY);
  // Anything kept so far was earned under another agent.
  Application.setState(
    { completedAt: 0, reported: true, cookies: {}, storageKeys: [] },
    BYPASS_KEY,
  );
}

// The shared cookie store loses cookies that carry no expiry, so what the
// verification page hands back is kept here as well.
export function saveBypass(cookies: Cookie[], storageKeys: string[]): void {
  const previous = loadBypass();
  const kept: Record<string, string> = { ...previous?.cookies };
  for (const cookie of cookies ?? []) {
    kept[cookie.name] = cookie.value ?? "";
  }
  Application.setState(
    { completedAt: Date.now(), reported: false, cookies: pruneCookies(kept), storageKeys },
    BYPASS_KEY,
  );
}

/** What actually left the app on the last chapter access request. */
export function noteSent(cookieNames: string[], agent: string): void {
  Application.setState({ cookieNames, agent }, SENT_KEY);
}

export function bypassCookies(): Record<string, string> {
  // The age gate hides chapter images until it is answered.
  return { mdxr_age_v1: "1", ...loadBypass()?.cookies };
}

/** Whether the extension holds a clearance for the site at all. */
export function hasClearance(): boolean {
  return Boolean(bypassCookies()["cf_clearance"]);
}

/** Keeps what a web view handed back without claiming a check was finished. */
export function mergeCookies(cookies: Cookie[]): void {
  if (!cookies?.length) {
    return;
  }
  const previous = loadBypass();
  const kept: Record<string, string> = { ...previous?.cookies };
  for (const cookie of cookies) {
    kept[cookie.name] = cookie.value ?? "";
  }
  Application.setState(
    {
      completedAt: previous?.completedAt ?? 0,
      reported: previous?.reported ?? true,
      cookies: pruneCookies(kept),
      storageKeys: previous?.storageKeys ?? [],
    },
    BYPASS_KEY,
  );
}

/**
 * Every cookie the extension holds for the site, as the web view takes them:
 * the store only keeps what carried an expiry, and the clearance and reader
 * session are exactly the ones that do not.
 */
export function webViewCookies(stored: Cookie[]): Cookie[] {
  const host = DOMAIN.replace(/^https?:\/\//, "");
  const expires = new Date(Date.now() + 60 * 60 * 1000);
  const byName = new Map<string, Cookie>();
  for (const [name, value] of Object.entries(bypassCookies())) {
    byName.set(name, { name, value, domain: host, path: "/", expires });
  }
  for (const cookie of stored ?? []) {
    byName.set(cookie.name, cookie);
  }
  return [...byName.values()];
}

/** Throws away every cookie and check the extension has kept for the site. */
export function forgetBypass(): void {
  Application.setState(undefined, BYPASS_KEY);
  Application.setState(undefined, REFUSAL_KEY);
  Application.setState(undefined, SENT_KEY);
  Application.setState(undefined, AGENT_KEY);
}

/** Keeps why the last chapter was refused, for the settings page. */
export function noteRefusal(reason: string): void {
  Application.setState({ at: Date.now(), reason }, REFUSAL_KEY);
}

/** The banner, or a plain error when the reader finished a check moments ago. */
export async function checkRequired(url: string, reason: string): Promise<Error> {
  noteRefusal(reason);

  const bypass = loadBypass();
  if (bypass && !bypass.reported && Date.now() - bypass.completedAt < FRESH_MS) {
    Application.setState({ ...bypass, reported: true }, BYPASS_KEY);
    return new Error(
      `MadaraDex refused this right after the check (${reason}). ` +
        `Cookies received: ${list(Object.keys(bypass.cookies))}. ` +
        `Storage received: ${list(bypass.storageKeys)}.`,
    );
  }

  return new CloudflareError(
    {
      url,
      method: "GET",
      headers: {
        referer: `${DOMAIN}/`,
        "user-agent": await userAgent(),
      },
    },
    `Bot verification detected, bypass it to continue! (${reason})`,
  );
}

export function describeLastCheck(): string {
  const agent = Application.getState(AGENT_KEY) as string | undefined;
  const bypass = loadBypass();
  const refusal = Application.getState(REFUSAL_KEY) as Refusal | undefined;
  const sent = Application.getState(SENT_KEY) as
    | { cookieNames: string[]; agent: string }
    | undefined;
  const time = (at: number) => new Date(at).toISOString().slice(0, 19).replace("T", " ");

  return [
    `Check finished: ${bypass?.completedAt ? time(bypass.completedAt) : "never reported by the app"}`,
    `Cookies received: ${list(Object.keys(bypass?.cookies ?? {}))}`,
    `Storage received: ${list(bypass?.storageKeys ?? [])}`,
    `Last refusal: ${refusal ? `${time(refusal.at)} - ${refusal.reason}` : "none"}`,
    `Sent cookies: ${sent ? list(sent.cookieNames) : "nothing sent yet"}`,
    `Sent user agent: ${sent?.agent ?? agent ?? "app default"}`,
  ].join("\n");
}
