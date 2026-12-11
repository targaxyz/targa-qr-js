import assert from "node:assert/strict";
import { test } from "node:test";
import { LABELS, payloadLabel } from "targa-qr";

// The table from the Rust crate's src/classify.rs.
test("labels", () => {
  for (const [text, expected] of [
    ["https://example.com/a?b=c", "link"],
    ["HTTP://EXAMPLE.COM", "link"],
    ["tg://resolve?domain=someone", "link"],
    ["bitcoin:bc1qxyz?amount=1", "link"],
    ["upi://pay?pa=a@b", "link"],
    ["www.example.com", "link"],
    ["t.me/+AbCd", "link"],
    ["example.com:8080/x", "link"],
    ["пример.рф/путь", "link"],
    ["mailto:a@example.com", "email"],
    ["MATMSG:TO:a@example.com;SUB:Hi;BODY:Yo;;", "email"],
    ["someone@example.com", "email"],
    ["tel:+15550100", "phone"],
    ["SMSTO:+15550100:hello", "phone"],
    ["sms:+15550100?body=hi", "phone"],
    ["WIFI:T:WPA;S:Net;P:pass;;", "wifi"],
    ["BEGIN:VCARD\nVERSION:3.0\nFN:A\nEND:VCARD", "contact_card"],
    ["MECARD:N:Doe,John;TEL:5550100;;", "contact_card"],
    ["  https://example.com\n", "link"],
    ["hello world", "text"],
    ["Note: call me", "text"],
    ["note:later", "text"],
    ["report.pdf", "text"],
    ["example.com", "text"],
    ["3.14/2", "text"],
    ["a@b", "text"],
    ["see https://example.com now", "text"],
    ["BEGIN:VEVENT\nEND:VEVENT", "text"],
    ["://x", "text"],
    ["", "text"],
    ["@", "text"],
    ["/", "text"],
    [":", "text"],
    ["www.", "text"],
  ]) {
    assert.equal(payloadLabel(text), expected, JSON.stringify(text));
    assert.ok(LABELS.includes(expected));
  }
});

test("whitespace is Rust's White_Space, not JavaScript's", () => {
  // U+0085 is white space to Rust and not to \s; U+FEFF the other way round.
  assert.equal(payloadLabel("\u0085https://example.com"), "link");
  assert.equal(payloadLabel("﻿https://example.com"), "text");
  assert.equal(payloadLabel("https://example.com　now"), "text");
  assert.equal(payloadLabel("ＷＷＷ.example.com"), "text");
});

test("long and odd payloads stay quick", () => {
  const start = performance.now();
  for (const text of ["a".repeat(100_000), "a.".repeat(50_000) + "com/", ":".repeat(100_000), "@".repeat(100_000), "\uD800".repeat(10_000) + "x.com/", "🙂".repeat(50_000)]) {
    assert.ok(LABELS.includes(payloadLabel(text)));
  }
  assert.ok(performance.now() - start < 2000);
});
