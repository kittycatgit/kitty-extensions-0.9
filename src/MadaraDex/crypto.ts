/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 kittycatgit */

import { gcm } from "@noble/ciphers/aes.js";
import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// DER header of an uncompressed P-256 public key.
const SPKI_HEADER = [
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

export function base64url(bytes: Uint8Array): string {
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

// The app has no atob, and base64Decode answers with a string when the bytes
// happen to read as text.
export function fromBase64(text: string): Uint8Array {
  const out: number[] = [];
  let chunk = 0;
  let bits = 0;
  for (const character of text) {
    const value = BASE64.indexOf(character);
    if (value < 0) {
      continue;
    }
    chunk = (chunk << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((chunk >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

export function sha256Base64url(text: string): string {
  return base64url(sha256(new TextEncoder().encode(text)));
}

export function aesGcmDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  return gcm(key, iv).decrypt(data);
}

/** The reader's own key pair: the app's crypto.subtle has no ECDSA. */
export class ReaderKeys {
  private keys?: { publicKey: string; secretKey: Uint8Array };

  /** The public key as the site takes it, DER encoded. */
  get publicKey(): string {
    return this.pair().publicKey;
  }

  sign(message: string): string {
    const { secretKey } = this.pair();
    return base64url(p256.sign(new TextEncoder().encode(message), secretKey, { format: "der" }));
  }

  private pair(): { publicKey: string; secretKey: Uint8Array } {
    if (!this.keys) {
      const { secretKey } = p256.keygen();
      const point = p256.getPublicKey(secretKey, false);
      this.keys = { publicKey: base64url(new Uint8Array([...SPKI_HEADER, ...point])), secretKey };
    }
    return this.keys;
  }
}
