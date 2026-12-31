/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { mergeCookies } from "./bypass";
import type { Protection } from "./reader";

const HOST_HTML =
  '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
  '<body><div id="mdx-check"></div></body></html>';

const TIMEOUT_MS = 30_000;

interface CheckResult {
  token?: string;
  error?: string;
}

/**
 * The site's own check, run in the app's web view: the widget is asked to settle
 * on its own, and anything that wants a tap is reported instead of waited on.
 */
export async function turnstileToken(
  chapterUrl: string,
  config: Protection,
  context: string,
): Promise<string> {
  // No cookies are handed in: the web view already carries the site's own, and
  // its __Host- ones cannot be rebuilt from a name, value and domain.
  let answer;
  try {
    answer = await Application.executeInWebView({
      source: { html: HOST_HTML, baseUrl: chapterUrl, loadCSS: false, loadImages: false },
      inject: inject(config, context),
      storage: { cookies: [] },
    });
  } catch (error) {
    // Say whether the web view itself is unusable here or only this check is.
    throw new Error(
      `the app's web view refused the check: ${describe(error)} (a bare page ${await probe(chapterUrl)})`,
    );
  }
  const { result, storage } = answer;
  mergeCookies(storage?.cookies ?? []);

  const { token, error } = (result ?? {}) as CheckResult;
  if (!token) {
    throw new Error(error || "the security check gave no answer");
  }
  return token;
}

/** Whether the web view runs at all on this page, for the failure message. */
async function probe(chapterUrl: string): Promise<string> {
  try {
    const { result } = await Application.executeInWebView({
      source: { html: HOST_HTML, baseUrl: chapterUrl, loadCSS: false, loadImages: false },
      inject: "return String(location.origin);",
      storage: { cookies: [] },
    });
    return `loaded as ${String(result)}`;
  } catch (error) {
    return `failed too: ${describe(error)}`;
  }
}

/** A native error says nothing through String(); dig out what it carries. */
function describe(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  const native = error as {
    localizedDescription?: string;
    description?: string;
    message?: string;
    domain?: string;
    code?: number;
  } | null;
  return (
    native?.localizedDescription ||
    native?.message ||
    native?.description ||
    (native?.domain ? `${native.domain} ${native.code ?? ""}`.trim() : "") ||
    String(error)
  );
}

function inject(config: Protection, context: string): string {
  return `return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish({ error: "the security check did not finish in time" }), ${TIMEOUT_MS});
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onerror = () => finish({ error: "the security check could not be loaded" });
    script.onload = () => {
      const api = window.turnstile;
      if (typeof api?.render !== "function") {
        finish({ error: "the security check could not be started" });
        return;
      }
      try {
        const id = api.render("#mdx-check", {
          sitekey: ${JSON.stringify(config.siteKey)},
          action: ${JSON.stringify(config.action)},
          cData: ${JSON.stringify(context)},
          execution: "execute",
          appearance: "interaction-only",
          retry: "never",
          "refresh-expired": "never",
          "refresh-timeout": "never",
          callback: (token) => finish({ token }),
          "before-interactive-callback": () =>
            finish({ error: "the security check has to be done by hand" }),
          "error-callback": () => {
            finish({ error: "the security check was refused" });
            return true;
          },
          "expired-callback": () => finish({ error: "the security check expired" }),
          "timeout-callback": () => finish({ error: "the security check timed out" }),
        });
        api.execute(id);
      } catch (error) {
        finish({ error: String(error?.message ?? error) });
      }
    };
    document.head.appendChild(script);
  });`;
}
