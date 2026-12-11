// What a decoded payload is: the finding's label.

// Rust's char::is_whitespace: the Unicode White_Space property. (JavaScript's
// \s also matches U+FEFF and misses U+0085, so it is not used.)
function isWhitespace(c) {
  return (
    (c >= 0x09 && c <= 0x0d) ||
    c === 0x20 ||
    c === 0x85 ||
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}

const ALPHABETIC = /^\p{Alphabetic}$/u;
const ALPHANUMERIC = /^[\p{Alphabetic}\p{N}]$/u;
const isAlphabetic = (ch) => ALPHABETIC.test(ch);
const isAlphanumeric = (ch) => ALPHANUMERIC.test(ch);
const isAsciiAlpha = (c) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const isAsciiDigit = (c) => c >= 0x30 && c <= 0x39;

function trimStart(text) {
  let i = 0;
  while (i < text.length && isWhitespace(text.charCodeAt(i))) i++;
  return text.slice(i);
}

function trimEnd(text) {
  let i = text.length;
  while (i > 0 && isWhitespace(text.charCodeAt(i - 1))) i--;
  return text.slice(0, i);
}

// ASCII-only case folding, as Rust's eq_ignore_ascii_case.
function asciiLower(text) {
  return text.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

function startsWithIgnoreAsciiCase(text, prefix) {
  return text.length >= prefix.length && asciiLower(text.slice(0, prefix.length)) === prefix;
}

/**
 * The label for a payload: "link", "email", "phone", "wifi", "contact_card"
 * or "text".
 */
export function label(input) {
  const text = trimStart(String(input));
  const starts = (prefix) => startsWithIgnoreAsciiCase(text, prefix);
  if (["mailto:", "matmsg:", "smtp:"].some(starts)) return "email";
  if (["tel:", "sms:", "smsto:", "mms:", "mmsto:"].some(starts)) return "phone";
  if (starts("wifi:")) return "wifi";
  if (["begin:vcard", "mecard:", "bizcard:"].some(starts)) return "contact_card";
  const token = trimEnd(text);
  if (token.length === 0) return "text";
  for (let i = 0; i < token.length; i++) if (isWhitespace(token.charCodeAt(i))) return "text";
  if (hasScheme(token) || isBareLink(token)) return "link";
  if (isBareEmail(token)) return "email";
  return "text";
}

const OPAQUE = ["bitcoin", "ethereum", "litecoin", "tron", "ton", "upi", "geo", "magnet", "market", "tg", "whatsapp", "skype"];

// `scheme://...` for any scheme, or one of the schemes that are written
// without the slashes.
function hasScheme(token) {
  const at = token.indexOf(":");
  if (at < 0) return false;
  const scheme = token.slice(0, at);
  const rest = token.slice(at + 1);
  if (scheme.length === 0 || !isAsciiAlpha(scheme.charCodeAt(0))) return false;
  for (let i = 0; i < scheme.length; i++) {
    const c = scheme.charCodeAt(i);
    if (!(isAsciiAlpha(c) || isAsciiDigit(c) || c === 0x2b || c === 0x2d || c === 0x2e)) return false;
  }
  return rest.length > 0 && (rest.startsWith("//") || OPAQUE.includes(asciiLower(scheme)));
}

// A link written without a scheme: `www.example.com` or `t.me/+abc`. A bare
// `name.ext` with no path is left as text, since it is as likely a file name.
function isBareLink(token) {
  const match = /[/?#]/.exec(token);
  const host = match ? token.slice(0, match.index) : token;
  const path = match !== null;
  const www = utf8Length(host) > 4 && asciiLower(host.slice(0, 4)) === "www.";
  return (path || www) && isDomain(host);
}

function utf8Length(text) {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

function isDomain(input) {
  let host = input;
  const colon = input.lastIndexOf(":");
  if (colon >= 0) {
    const port = input.slice(colon + 1);
    if (port.length > 0 && /^[0-9]+$/.test(port)) host = input.slice(0, colon);
  }
  let labels = 0;
  let last = "";
  for (const part of host.split(".")) {
    if (part.length === 0 || part.startsWith("-") || part.endsWith("-")) return false;
    for (const ch of part) if (!(ch === "-" || isAlphanumeric(ch))) return false;
    labels++;
    last = part;
  }
  if (labels < 2) return false;
  const chars = Array.from(last);
  return chars.length >= 2 && chars.every(isAlphabetic);
}

function isBareEmail(token) {
  const at = token.indexOf("@");
  if (at < 0) return false;
  const name = token.slice(0, at);
  const host = token.slice(at + 1);
  if (name.length === 0 || host.includes("@")) return false;
  for (const ch of name) if (!(isAlphanumeric(ch) || "._%+-".includes(ch))) return false;
  return isDomain(host);
}
