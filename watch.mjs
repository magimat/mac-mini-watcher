#!/usr/bin/env node
/**
 * Mac mini restock watcher (Canada)
 *
 * Checks Apple Certified Refurbished, openbox.ca and Best Buy Canada for
 * Mac mini configurations with a given amount of unified memory (32GB by
 * default), and notifies via ntfy and/or a Discord webhook.
 *
 * State is kept in state.json so each unit is announced only once. A unit
 * that sells out and comes back is announced again.
 *
 * Usage:
 *   node watch.mjs              # normal run
 *   node watch.mjs --dry-run    # print findings, never notify or write state
 *
 * Environment:
 *   MIN_MEMORY_GB=32            memory threshold
 *   NTFY_TOPIC=<topic>          ntfy topic (required for push)
 *   NTFY_SERVER=https://ntfy.sh optional, self-hosted server
 *   DISCORD_WEBHOOK=<url>       optional Discord webhook
 *   DRY_RUN=1                   same as --dry-run
 */

import { readFile, writeFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = process.env.STATE_FILE || join(HERE, "state.json");
const HEARTBEAT_FILE = process.env.HEARTBEAT_FILE || join(HERE, ".heartbeat");

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const DRY = process.argv.includes("--dry-run") || process.env.DRY_RUN === "1";
const MIN_GB = Number(process.env.MIN_MEMORY_GB || 32);
const MEM_RE = new RegExp(`\\b${MIN_GB}\\s?GB\\b`, "i");

const money = (n) =>
  "CA$" + Number(n).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Pull the storage size out of a listing title, ignoring the RAM figure. */
function storageFrom(title) {
  const tokens = String(title).match(/\b\d+\s?(?:GB|TB)\b/gi) || [];
  const storage = tokens.filter((t) => !new RegExp(`^${MIN_GB}\\s?GB$`, "i").test(t.replace(/\s+/g, "")));
  return storage.length ? storage[storage.length - 1].replace(/\s+/g, "") : "";
}

async function get(url, headers = {}) {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "*/*", ...headers },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}

/* ------------------------------------------------------------------ */
/* Sources                                                             */
/* ------------------------------------------------------------------ */

async function appleRefurb() {
  const res = await get(
    `https://www.apple.com/ca/shop/refurbished/mac/mac-mini?ts=${Date.now()}`,
  );
  const html = await res.text();
  const marker = "window.REFURB_GRID_BOOTSTRAP = ";
  const start = html.indexOf(marker);
  if (start < 0) throw new Error("Apple: bootstrap JSON not found");

  // Extract the balanced JSON object that follows the marker.
  let i = start + marker.length;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c.charCodeAt(0) === 92) esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  if (end < 0) throw new Error("Apple: unterminated JSON");

  const json = JSON.parse(html.slice(start + marker.length, end));
  return (json.tiles || [])
    .filter((t) => {
      const d = t?.filters?.dimensions;
      return d?.refurbClearModel === "macmini" && d?.tsMemorySize === `${MIN_GB}gb`;
    })
    .map((t) => {
      const d = t.filters.dimensions;
      const title = (t.title || "").replace(/^Refurbished /, "").trim();
      return {
        source: "Apple",
        id: t.partNumber,
        title,
        config: `${String(d.tsMemorySize).toUpperCase()} / ${String(d.dimensionCapacity).toUpperCase()}`,
        price: Number(t?.price?.currentPrice?.raw_amount || 0),
        url: "https://www.apple.com" + t.productDetailsUrl,
        note: "Apple Certified Refurbished · 1-year warranty",
      };
    });
}

async function openbox() {
  const res = await get("https://openbox.ca/collections/apple-imacs/products.json?limit=250", {
    accept: "application/json",
  });
  const json = await res.json();
  const hits = [];
  for (const p of json.products || []) {
    if (!/mac ?mini/i.test(p.title) || !MEM_RE.test(p.title)) continue;
    const variants = (p.variants || []).filter((v) => v.available);
    if (!variants.length) continue;
    // Use the cheapest available variant for the headline price.
    const v = variants.reduce((a, b) => (Number(a.price) <= Number(b.price) ? a : b));
    hits.push({
      source: "openbox",
      id: `${p.handle}:${v.id}`,
      title: p.title,
      config: [MIN_GB + "GB", storageFrom(p.title)].filter(Boolean).join(" / "),
      price: Number(v.price),
      url: `https://openbox.ca/products/${p.handle}`,
      note: /open ?box/i.test(p.title) ? "Open box · 1-year warranty" : "New · 1-year warranty",
    });
  }
  return hits;
}

async function bestBuy() {
  const res = await get(
    "https://www.bestbuy.ca/api/v2/json/search?query=mac%20mini&pageSize=100",
    { accept: "application/json" },
  );
  const json = await res.json();
  const candidates = (json.products || []).filter(
    (p) => /mac ?mini/i.test(p.name) && MEM_RE.test(p.name),
  );

  const hits = [];
  for (const p of candidates) {
    // Search results carry no availability, so check the product endpoint.
    const detail = await (
      await get(`https://www.bestbuy.ca/api/v2/json/product/${p.sku}?lang=en-CA`, {
        accept: "application/json",
      })
    ).json();
    const a = detail.availability || {};
    // Skip third-party marketplace sellers; only Best Buy's own stock.
    if (detail.isMarketplace === true) continue;
    const inStock =
      a.isAvailableOnline === true ||
      a.onlineAvailability === "InStock" ||
      a.inStoreAvailability === "Available" ||
      detail.isPurchasable === true;
    if (!inStock) continue;

    const price = Number(detail.salePrice ?? p.salePrice ?? p.regularPrice);
    const list = Number(detail.regularPrice ?? p.regularPrice);
    hits.push({
      source: "Best Buy",
      id: String(p.sku),
      title: p.name,
      config: [MIN_GB + "GB", storageFrom(p.name)].filter(Boolean).join(" / "),
      price,
      url: "https://www.bestbuy.ca" + p.productUrl,
      note:
        list > price
          ? `On sale · save ${money(list - price)} (reg. ${money(list)})`
          : "In stock",
    });
  }
  return hits;
}

const SOURCES = [
  ["Apple", appleRefurb],
  ["openbox", openbox],
  ["Best Buy", bestBuy],
];

/* ------------------------------------------------------------------ */
/* Notification                                                        */
/* ------------------------------------------------------------------ */

function formatHits(hits) {
  return hits
    .map(
      (h) =>
        `[${h.source}] ${h.title}\n` +
        `  ${h.config} · ${money(h.price)}\n` +
        `  ${h.note}\n` +
        `  ${h.url}`,
    )
    .join("\n\n");
}

async function sendEmail(hits, body, title) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, EMAIL_TO, EMAIL_FROM } = process.env;
  if (DRY || !SMTP_HOST || !SMTP_USER || !SMTP_PASS || !EMAIL_TO) return;

  const { default: nodemailer } = await import("nodemailer");
  const port = Number(SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });

  const esc = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const html =
    `<h2>${esc(title)}</h2>` +
    hits
      .map(
        (h) =>
          `<p><strong>[${esc(h.source)}] ${esc(h.title)}</strong><br>` +
          `${esc(h.config)} &middot; <strong>${esc(money(h.price))}</strong><br>` +
          `${esc(h.note)}<br>` +
          `<a href="${esc(h.url)}">${esc(h.url)}</a></p>`,
      )
      .join("");

  await transport.sendMail({
    from: EMAIL_FROM || SMTP_USER,
    to: EMAIL_TO,
    subject: title,
    text: body,
    html,
  });
}

async function notify(hits) {
  const body = formatHits(hits);
  const title = `Mac mini ${MIN_GB}GB restock (${hits.length})`;

  if (!DRY && process.env.NTFY_TOPIC) {
    const server = (process.env.NTFY_SERVER || "https://ntfy.sh").replace(/\/+$/, "");
    const res = await fetch(`${server}/${encodeURIComponent(process.env.NTFY_TOPIC)}`, {
      method: "POST",
      headers: {
        Title: title, // ntfy requires an ASCII title
        Priority: "high",
        Tags: "computer",
      },
      body,
    });
    if (!res.ok) console.error(`ntfy failed: HTTP ${res.status}`);
  }

  if (!DRY && process.env.DISCORD_WEBHOOK) {
    const res = await fetch(process.env.DISCORD_WEBHOOK, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: `**${title}**\n${body}`.slice(0, 1900) }),
    });
    if (!res.ok) console.error(`Discord failed: HTTP ${res.status}`);
  }

  // Email is the primary channel when configured. A failure throws so the
  // run fails visibly and the items are not marked as seen.
  if (!DRY && process.env.SMTP_HOST && process.env.SMTP_PASS && process.env.EMAIL_TO) {
    await sendEmail(hits, body, title);
    console.log("Email sent.");
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    await writeFile(process.env.GITHUB_STEP_SUMMARY, `## ${title}\n\n${body}\n`, { flag: "a" });
  }
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function loadState() {
  try {
    return JSON.parse(await readFile(STATE_FILE, "utf8"));
  } catch {
    return { seen: {} };
  }
}

async function touchHeartbeat() {
  if (DRY) return;
  try {
    const s = await stat(HEARTBEAT_FILE);
    if (Date.now() - s.mtimeMs < 7 * 24 * 3600 * 1000) return;
  } catch {
    /* missing */
  }
  await writeFile(HEARTBEAT_FILE, new Date().toISOString() + "\n");
}

async function main() {
  // --test-email: send one sample message and exit, so delivery can be
  // verified without waiting for real stock.
  if (process.argv.includes("--test-email")) {
    if (!process.env.SMTP_HOST || !process.env.SMTP_PASS || !process.env.EMAIL_TO) {
      throw new Error("Test email needs SMTP_HOST, SMTP_PASS and EMAIL_TO");
    }
    const sample = [
      {
        source: "Test",
        id: "test",
        title: "Mac mini watcher test message",
        config: `${MIN_GB}GB / 512GB`,
        price: 1849,
        url: "https://github.com/magimat/mac-mini-watcher",
        note: "Delivery works. Real alerts show the store, condition and live price.",
      },
    ];
    await sendEmail(sample, formatHits(sample), "Mac mini watcher test email");
    console.log("Test email sent.");
    return;
  }

  const state = (await loadState()) || { seen: {} };
  state.seen = state.seen || {};
  const fresh = [];
  let hadError = false;

  for (const [name, fn] of SOURCES) {
    try {
      const hits = await fn();
      const prev = new Set(state.seen[name] || []);
      const newOnes = hits.filter((h) => !prev.has(h.id));
      // A successful check replaces the snapshot: items that disappeared can
      // alert again when they return.
      state.seen[name] = hits.map((h) => h.id);
      console.log(
        `${name}: ${hits.length} match(es)` +
          (hits.length ? `, ${newOnes.length} new` : ""),
      );
      fresh.push(...newOnes);
    } catch (err) {
      hadError = true;
      // Keep the previous snapshot so a transient failure does not re-alert.
      console.error(`${name}: ${err.message}`);
    }
  }

  if (fresh.length) {
    console.log("\n" + formatHits(fresh) + "\n");
    await notify(fresh);
  } else {
    console.log("Nothing new.");
  }

  if (!DRY) {
    await writeFile(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
    await touchHeartbeat();
  }

  // A source failure is not fatal: the next scheduled run retries.
  process.exitCode = 0;
  if (hadError) console.error("One or more sources failed; state kept for those.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
