// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// Encryption of the profiles before they are written to disk. The key comes
// from a passphrase that is never stored, so what is on disk cannot be read
// without it:
//
//   passphrase -- PBKDF2-HMAC-SHA-256, 600 000 rounds, 16 random bytes of salt --> 256-bit key
//   profiles   -- AES-256-GCM, 12 fresh random bytes of nonce for every write  --> ciphertext
//
// Both algorithms are the browser's (Web Crypto); nothing cryptographic is
// implemented here. This is the only file that uses crypto.subtle, and it
// uses no chrome.* API.

import { isObject } from './model.js';

/**
 * What is written to disk: everything needed to decrypt except the passphrase.
 *
 * @typedef {object} Vault
 * @property {1} version
 * @property {number} iterations  PBKDF2 rounds the key was derived with.
 * @property {string} salt  Base64 of the 16 random bytes the key was derived with.
 * @property {string} iv  Base64 of the 12-byte nonce of this ciphertext.
 * @property {string} data  Base64 of the ciphertext and its authentication tag.
 */

/**
 * The key, while the profiles are unlocked. Only ever kept in memory.
 *
 * @typedef {object} Unlocked
 * @property {string} key  Base64 of the 32-byte AES key.
 * @property {number} iterations  PBKDF2 rounds it was derived with.
 * @property {string} salt  Base64 of the salt it was derived with.
 */

export const VAULT_VERSION = 1;
/** Rounds for a new key: the OWASP Password Storage Cheat Sheet's figure for PBKDF2-HMAC-SHA256. */
export const KDF_ITERATIONS = 600_000;
// A stored vault that claims fewer rounds than any version ever used, or an
// absurd number of them, is refused: a file cannot talk us into a weak key
// or into deriving one forever.
const MIN_KDF_ITERATIONS = 600_000;
const MAX_KDF_ITERATIONS = 10_000_000;
export const MIN_PASSPHRASE = 8;
export const MAX_PASSPHRASE = 1000;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;
/** Longest ciphertext accepted, in base64 characters. chrome.storage.local holds 10 MB. */
const MAX_DATA_CHARS = 14_000_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
// Authenticated together with every ciphertext (not secret): data sealed
// under another format version does not open.
const CONTEXT = new TextEncoder().encode('LibreHeaders vault v1');

/**
 * @param {Uint8Array<ArrayBuffer>} bytes
 * @returns {string}
 */
function toBase64(bytes) {
  let binary = '';
  // In pieces: one call with millions of arguments would overflow the stack.
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

/**
 * @param {unknown} value
 * @param {number} [length]  The exact number of bytes expected.
 * @returns {Uint8Array<ArrayBuffer> | null}  Null when `value` is not base64 of that length.
 */
function fromBase64(value, length) {
  if (typeof value !== 'string' || !BASE64.test(value)) return null;
  /** @type {string} */
  let binary;
  try {
    binary = atob(value);
  } catch {
    return null;
  }
  if (length !== undefined && binary.length !== length) return null;
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function validIterations(value) {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_KDF_ITERATIONS &&
    value <= MAX_KDF_ITERATIONS
  );
}

/**
 * Checks what chrome.storage.local holds under `vault` before it is used.
 *
 * @param {unknown} raw
 * @returns {Vault | null}  Null when there is no vault or it is malformed.
 */
export function normalizeVault(raw) {
  if (!isObject(raw) || raw.version !== VAULT_VERSION) return null;
  const { iterations, data } = raw;
  const salt = fromBase64(raw.salt, SALT_BYTES);
  const iv = fromBase64(raw.iv, IV_BYTES);
  if (!salt || !iv || !validIterations(iterations)) return null;
  if (typeof data !== 'string' || data.length > MAX_DATA_CHARS || !BASE64.test(data)) return null;
  return { version: VAULT_VERSION, iterations, salt: toBase64(salt), iv: toBase64(iv), data };
}

/**
 * Checks what chrome.storage.session holds under `unlocked` before it is used.
 *
 * @param {unknown} raw
 * @returns {Unlocked | null}  Null when the profiles are locked.
 */
export function normalizeUnlocked(raw) {
  if (!isObject(raw)) return null;
  const { iterations } = raw;
  const key = fromBase64(raw.key, KEY_BYTES);
  const salt = fromBase64(raw.salt, SALT_BYTES);
  if (!key || !salt || !validIterations(iterations)) return null;
  return { key: toBase64(key), iterations, salt: toBase64(salt) };
}

/**
 * @param {string} passphrase
 * @param {Uint8Array<ArrayBuffer>} salt
 * @param {number} iterations
 * @returns {Promise<Unlocked>}
 */
async function derive(passphrase, salt, iterations) {
  // NFKC: a passphrase typed on another keyboard or system gives the same bytes.
  const typed = new TextEncoder().encode(passphrase.normalize('NFKC'));
  const material = await crypto.subtle.importKey('raw', typed, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    KEY_BYTES * 8,
  );
  return { key: toBase64(new Uint8Array(bits)), iterations, salt: toBase64(salt) };
}

/**
 * A key for a new passphrase, with a salt of its own.
 *
 * @param {string} passphrase
 * @returns {Promise<Unlocked>}
 */
export function createKey(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  return derive(passphrase, salt, KDF_ITERATIONS);
}

/**
 * The key `passphrase` gives with the salt and rounds of an existing vault or
 * key. It is the right key only if the passphrase is the right one.
 *
 * @param {string} passphrase
 * @param {{ salt: string, iterations: number }} like
 * @returns {Promise<Unlocked>}
 */
export function deriveKey(passphrase, like) {
  const salt = fromBase64(like.salt, SALT_BYTES);
  if (!salt) throw new Error('Malformed salt.');
  return derive(passphrase, salt, like.iterations);
}

/**
 * @param {Unlocked} unlocked
 * @returns {Promise<CryptoKey>}
 */
function aesKey(unlocked) {
  const raw = fromBase64(unlocked.key, KEY_BYTES);
  if (!raw) throw new Error('Malformed key.');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/**
 * Encrypts `plaintext` for the disk.
 *
 * @param {Unlocked} unlocked
 * @param {string} plaintext
 * @returns {Promise<Vault>}
 */
export async function seal(unlocked, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: CONTEXT },
    await aesKey(unlocked),
    new TextEncoder().encode(plaintext),
  );
  return {
    version: VAULT_VERSION,
    iterations: unlocked.iterations,
    salt: unlocked.salt,
    iv: toBase64(iv),
    data: toBase64(new Uint8Array(sealed)),
  };
}

/**
 * Decrypts a vault.
 *
 * @param {Unlocked} unlocked
 * @param {Vault} vault
 * @returns {Promise<string | null>}  Null when the key is not the one the
 *   vault was sealed with, or when the vault was altered: AES-GCM
 *   authenticates the data, so either way nothing comes out.
 */
export async function unseal(unlocked, vault) {
  const iv = fromBase64(vault.iv, IV_BYTES);
  const data = fromBase64(vault.data);
  if (!iv || !data) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: CONTEXT },
      await aesKey(unlocked),
      data,
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    return null;
  }
}
