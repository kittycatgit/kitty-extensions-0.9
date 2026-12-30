/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { CloudflareError, type Cookie } from "@paperback/types";

import { DOMAIN } from "./models";

const BYPASS_KEY = "madaradex.bypass";
const REFUSAL_KEY = "madaradex.refusal";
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

function loadBypass(): Bypass | undefined {
  return Application.getState(BYPASS_KEY) as Bypass | undefined;
}

function list(names: string[]): string {
  return names.join(", ") || "none";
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
    { completedAt: Date.now(), reported: false, cookies: kept, storageKeys },
    BYPASS_KEY,
  );
}

export function bypassCookies(): Record<string, string> {
  return loadBypass()?.cookies ?? {};
}

/** The banner, or a plain error when the reader finished a check moments ago. */
export async function checkRequired(url: string, reason: string): Promise<Error> {
  Application.setState({ at: Date.now(), reason }, REFUSAL_KEY);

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
        "user-agent": await Application.getDefaultUserAgent(),
      },
    },
    `Bot verification detected, bypass it to continue! (${reason})`,
  );
}

export function describeLastCheck(): string {
  const bypass = loadBypass();
  const refusal = Application.getState(REFUSAL_KEY) as Refusal | undefined;
  const time = (at: number) => new Date(at).toISOString().slice(0, 19).replace("T", " ");

  return [
    `Check finished: ${bypass ? time(bypass.completedAt) : "never reported by the app"}`,
    `Cookies received: ${list(Object.keys(bypass?.cookies ?? {}))}`,
    `Storage received: ${list(bypass?.storageKeys ?? [])}`,
    `Last refusal: ${refusal ? `${time(refusal.at)} - ${refusal.reason}` : "none"}`,
  ].join("\n");
}
