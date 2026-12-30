/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import type { Cookie } from "@paperback/types";

const STATE_KEY = "madaradex.bypass";
const FRESH_MS = 5 * 60 * 1000;

interface Bypass {
  completedAt: number;
  cookies: Record<string, string>;
  storageKeys: string[];
}

function load(): Bypass | undefined {
  return Application.getState(STATE_KEY) as Bypass | undefined;
}

// The shared cookie store loses cookies that carry no expiry, so what the
// verification page hands back is kept here as well.
export function saveBypass(cookies: Cookie[], localStorage: Record<string, string>): void {
  const kept: Record<string, string> = { ...load()?.cookies };
  for (const cookie of cookies) {
    kept[cookie.name] = cookie.value;
  }
  Application.setState(
    { completedAt: Date.now(), cookies: kept, storageKeys: Object.keys(localStorage ?? {}) },
    STATE_KEY,
  );
}

export function bypassCookies(): Record<string, string> {
  return load()?.cookies ?? {};
}

/** What a just-finished check handed back. Answers once, so the next try can show the banner. */
export function takeFreshBypass(): Bypass | undefined {
  const bypass = load();
  if (!bypass || Date.now() - bypass.completedAt > FRESH_MS) {
    return undefined;
  }
  Application.setState({ ...bypass, completedAt: 0 }, STATE_KEY);
  return bypass;
}
