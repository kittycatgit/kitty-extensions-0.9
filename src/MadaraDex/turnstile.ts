/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { mergeCookies, userAgent } from "./bypass";
import type { Protection } from "./reader";

// The check scores the page it sits on, so the page is a real one: a language,
// a title, a viewport and a box with a size, not an empty body.
// The widget is rendered inside a real load of the chapter itself, not on a
// page the app hands the view out of nowhere: same origin, so the frame is
// ours to write into, but with the chapter's own navigation behind it.
const HOST_HTML =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  "<title>Verify chapter access</title>" +
  "<style>html,body{margin:0;height:100%}iframe{display:block;width:100%;" +
  "height:100%;border:0}</style></head>" +
  '<body><iframe id="mdx-frame"></iframe></body></html>';

const TIMEOUT_MS = 8_000;

interface CheckResult {
  token?: string;
  error?: string;
  /** Whether the check asked for a tap nobody can give here. */
  asked?: boolean;
  /** What the check saw of the web view, for when it refuses. */
  saw?: string;
}

const BY_HAND =
  "MadaraDex wants a security check done by hand, and the app's web view has " +
  "no screen to show it on (it measures 0x0). Open the chapter in a browser.";

// Once the check has asked for a tap, every chapter does the same: say so at
// once rather than making each one wait the check out.
let askedAt = 0;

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
  if (askedAt && Date.now() - askedAt < 10 * 60 * 1000) {
    throw new Error(BY_HAND);
  }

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

  const { token, error, asked, saw } = (result ?? {}) as CheckResult;
  if (!token) {
    if (asked) {
      askedAt = Date.now();
      throw new Error(`${BY_HAND} [${saw ?? "saw nothing"}]`);
    }
    throw new Error(`${error || "the security check gave no answer"} [${saw ?? "saw nothing"}]`);
  }
  askedAt = 0;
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
  // The widget goes in the chapter's own document, with the options the site
  // renders it with. Both documents are madaradex.org, so the frame is ours.
  return `return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let asked = false;
    let loaded = false;
    const saw = () => [
      "vis=" + document.visibilityState,
      "focus=" + document.hasFocus(),
      "size=" + window.innerWidth + "x" + window.innerHeight,
      "dpr=" + (window.devicePixelRatio || 0),
      "chapter=" + (loaded ? "loaded" : "no"),
      "asked=" + asked,
      "ms=" + (Date.now() - started),
    ].join(" ");
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ saw: saw(), asked, ...value });
    };
    const timer = setTimeout(() => finish({ error: "the security check did not settle on its own" }), ${TIMEOUT_MS});

    const frame = document.getElementById("mdx-frame");
    frame.addEventListener("load", () => {
      loaded = true;
      let doc;
      try {
        doc = frame.contentDocument;
      } catch (error) {
        finish({ error: "the chapter would not open inside the check" });
        return;
      }
      if (!doc?.body) {
        finish({ error: "the chapter opened with nothing in it" });
        return;
      }
      const holder = doc.createElement("div");
      holder.id = "mdx-check";
      holder.style.cssText = "position:fixed;left:16px;bottom:16px;z-index:2147483647;min-width:300px;min-height:65px";
      doc.body.appendChild(holder);

      const run = () => {
        const api = frame.contentWindow.turnstile;
        if (typeof api?.render !== "function") {
          finish({ error: "the security check could not be started" });
          return;
        }
        try {
          const id = api.render(holder, {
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

      // The chapter loads the same script for its own check; wait for whichever
      // copy arrives first rather than racing it with a second one.
      if (frame.contentWindow.turnstile) {
        run();
        return;
      }
      const script = doc.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onerror = () => finish({ error: "the security check could not be loaded" });
      script.onload = run;
      (doc.head ?? doc.body).appendChild(script);
    }, { once: true });

    frame.addEventListener("error", () => finish({ error: "the chapter would not load inside the check" }), { once: true });
    frame.src = location.href;
  });`;
}
