/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import type { Cookie } from "@paperback/types";

import { mergeCookies, userAgent } from "./bypass";
import type { Protection } from "./reader";

// The app's view has no size at all, so the frame holding the chapter is given
// one in pixels rather than a share of nothing: the check runs in the frame's
// window, and that window then has a viewport, a layout and a real load of the
// chapter behind it.
const FRAME_WIDTH = 412;
const FRAME_HEIGHT = 915;

const HOST_HTML =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  "<title>Verify chapter access</title>" +
  `<style>html,body{margin:0;width:${FRAME_WIDTH}px;height:${FRAME_HEIGHT}px}` +
  `iframe{display:block;width:${FRAME_WIDTH}px;height:${FRAME_HEIGHT}px;border:0}` +
  "</style></head>" +
  '<body><iframe id="mdx-frame" width="' +
  FRAME_WIDTH +
  '" height="' +
  FRAME_HEIGHT +
  '"></iframe></body></html>';

// Inkdex's own web view helpers run injected scripts for 25-30 s, so the app's
// limit is well above this; 45 s was over it.
const TIMEOUT_MS = 22_000;

interface CheckResult {
  token?: string;
  error?: string;
  /** Whether the check asked for a tap nobody can give here. */
  asked?: boolean;
  /** What the check saw of the web view, for when it refuses. */
  saw?: string;
}

const BY_HAND =
  "MadaraDex wants this security check done by hand, and the app's web view " +
  "has no screen to show it on. Open the chapter in a browser.";

// Once the check has asked for a tap, the next chapters ask too: say so at
// once rather than making each one wait the check out first.
let askedAt = 0;
const QUIET_MS = 60_000;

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
  cookies: Cookie[],
): Promise<string> {
  if (askedAt && Date.now() - askedAt < QUIET_MS) {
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
      // The app's own cookie store, so the check meets a visitor that has been
      // here before: the clearance and the reader session travel with it.
      storage: { cookies },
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
    const frameSize = () => {
      try {
        const w = document.getElementById("mdx-frame").contentWindow;
        return w.innerWidth + "x" + w.innerHeight + (w.document.hasFocus() ? "+focus" : "");
      } catch (error) {
        return "unreadable";
      }
    };
    let settled = false;
    let asked = false;
    let loaded = false;
    const saw = () => [
      "vis=" + document.visibilityState,
      "focus=" + document.hasFocus(),
      "size=" + window.innerWidth + "x" + window.innerHeight,
      "frame=" + frameSize(),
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
      // The view never takes focus and nothing is ever tapped in it, and the
      // check reads both off the window it runs in before it decides.
      const win = frame.contentWindow;
      try {
        doc.hasFocus = () => true;
        Object.defineProperty(doc, "visibilityState", { get: () => "visible", configurable: true });
        Object.defineProperty(doc, "hidden", { get: () => false, configurable: true });
        Object.defineProperty(win.navigator, "userActivation", {
          get: () => ({ isActive: true, hasBeenActive: true }),
          configurable: true,
        });
        win.dispatchEvent(new win.Event("focus"));
        doc.dispatchEvent(new win.Event("visibilitychange"));
      } catch (_) {}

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
