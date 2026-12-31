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

// The app kills an injected script of its own accord, so the check gives up
// well before that: a silent pass takes a couple of seconds.
const TIMEOUT_MS = 12_000;

interface CheckResult {
  token?: string;
  error?: string;
  /** What the check saw of the web view, for when it refuses. */
  saw?: string;
}

/**
 * The site's own check, run in the app's web view. A tap cannot be waited for
 * - the app ends the injected script long before anyone could give one - so
 * the widget has to settle by itself, and what it saw is reported when it
 * does not.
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

  const { token, error, saw } = (result ?? {}) as CheckResult;
  if (!token) {
    throw new Error(`${error || "the security check gave no answer"} [${saw ?? "saw nothing"}]`);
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
    const started = Date.now();
    let settled = false;
    let asked = false;
    const saw = () => [
      "vis=" + document.visibilityState,
      "focus=" + document.hasFocus(),
      "size=" + window.innerWidth + "x" + window.innerHeight,
      "dpr=" + (window.devicePixelRatio || 0),
      "frame=" + (document.querySelector("#mdx-check iframe") ? "yes" : "no"),
      "asked=" + asked,
      "ms=" + (Date.now() - started),
    ].join(" ");
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ saw: saw(), ...value });
    };
    const timer = setTimeout(() => finish({ error: "the security check did not settle on its own" }), ${TIMEOUT_MS});

    // An off-screen view reports itself hidden, and the check never passes a
    // hidden page on its own. The widget reads the page it is put on.
    try {
      if (document.hidden) {
        Object.defineProperty(document, "hidden", { get: () => false, configurable: true });
        Object.defineProperty(document, "visibilityState", { get: () => "visible", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      }
    } catch (_) {}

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
          size: "normal",
          retry: "never",
          "refresh-expired": "never",
          "refresh-timeout": "never",
          callback: (token) => finish({ token }),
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
