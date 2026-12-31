/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { mergeCookies, userAgent } from "./bypass";
import type { Protection } from "./reader";

// The check scores the page it sits on, so the page is a real one: a language,
// a title, a viewport and a box with a size, not an empty body.
const HOST_HTML =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  "<title>Verify chapter access</title>" +
  "<style>html,body{margin:0;min-height:100vh;background:#13131a;color:#eee;" +
  "font:16px/1.5 -apple-system,system-ui,sans-serif}main{padding:24px}" +
  "#mdx-check{min-width:300px;min-height:65px;margin-top:16px}</style></head>" +
  "<body><main><h1>Verify chapter access</h1><p>Checking this device.</p>" +
  '<div id="mdx-check"></div></main></body></html>';

const TIMEOUT_MS = 45_000;

interface CheckResult {
  token?: string;
  error?: string;
  asked?: boolean;
}

/**
 * The site's own check, run in the app's web view. The widget is given the
 * options the site itself uses, and a tap is waited for rather than refused:
 * the view is on screen in some builds of the app.
 */
export async function turnstileToken(
  chapterUrl: string,
  config: Protection,
  context: string,
): Promise<string> {
  let answer;
  try {
    answer = await Application.executeInWebView({
      source: {
        html: HOST_HTML,
        baseUrl: chapterUrl,
        // The widget draws itself and loads its own art; a page that renders
        // nothing is one of the things the check marks down.
        loadCSS: true,
        loadImages: true,
        userAgent: await browserAgent(),
      },
      inject: inject(config, context),
      // Nothing is handed in: the view carries the site's own cookies, and one
      // rebuilt from a name, value and domain alone makes it refuse the call.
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

  const { token, error, asked } = (result ?? {}) as CheckResult;
  if (!token) {
    throw new Error(
      asked
        ? "the security check wanted a tap and the app's web view never showed one"
        : error || "the security check gave no answer",
    );
  }
  return token;
}

/**
 * The web view names no browser, which marks it as an automated client. The
 * tail is the one Safari sends from the same engine, so the rest of what the
 * check reads about the device still agrees with it.
 */
async function browserAgent(): Promise<string> {
  const agent = await userAgent();
  if (/Safari\//.test(agent)) {
    return agent;
  }
  const mobile = /iPhone|iPad|iPod/.test(agent);
  return `${agent} Version/18.5 ${mobile ? "Mobile/15E148 " : ""}Safari/604.1`;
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
  // These are the options the site's own reader renders the widget with.
  return `return new Promise((resolve) => {
    let settled = false;
    let asked = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ asked, ...value });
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
          theme: "dark",
          size: window.innerWidth < 400 ? "compact" : "normal",
          retry: "never",
          "refresh-expired": "never",
          "refresh-timeout": "never",
          callback: (token) => finish({ token }),
          // A tap is waited for, not refused: the view may be on screen.
          "before-interactive-callback": () => { asked = true; },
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
