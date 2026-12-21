/**
 * Cloudflare Worker — безопасный посредник между сайтом и Telegram-ботом
 * со встроенной защитой от спама (honeypot, проверка скорости заполнения, лимит длины).
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function safeHttpUrl(value) {
  const url = String(value || "").trim().slice(0, 500);
  return /^https?:\/\/\S+$/i.test(url) ? url : "";
}

function parseValidBbox(raw) {
  const parts = String(raw || "").trim().split(",").map((n) => Number(n.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [minLon, minLat, maxLon, maxLat] = parts;
  if (minLat < -85 || maxLat > 85 || minLon < -180 || maxLon > 180) return null;
  if (maxLat <= minLat || maxLon <= minLon) return null;
  // Sanity limit: keep area reasonably sized (<= 0.1 deg per side)
  if ((maxLat - minLat) > 0.1 || (maxLon - minLon) > 0.15) return null;
  return {
    minLon,
    minLat,
    maxLon,
    maxLat,
    str: `${minLon.toFixed(6)},${minLat.toFixed(6)},${maxLon.toFixed(6)},${maxLat.toFixed(6)}`
  };
}

async function fetchOsmMapBytes(bboxStr) {
  const MAX_BYTES = 5 * 1024 * 1024; // 5 MB limit for fast Telegram attachment
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(`https://api.openstreetmap.org/api/0.6/map?bbox=${bboxStr}`, {
      signal: ctrl.signal,
      headers: { "User-Agent": "KONTUR3D-OrderBot/1.0 (https://kontur3d.github.io)" }
    });
    if (!resp.ok) return null;
    const contentLen = Number(resp.headers.get("content-length")) || 0;
    if (contentLen > MAX_BYTES) return null;
    const buf = await resp.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > MAX_BYTES) return null;
    return buf;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseValidOrderJson(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  try {
    const s = JSON.stringify(raw, null, 2);
    if (!s || s.length > 16000) return "";
    return s;
  } catch (_) {
    return "";
  }
}

function parseValidQrSvg(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 24000) return "";
  if (!s.startsWith("<svg") || !s.endsWith("</svg>")) return "";
  // Reject script tags or inline event handlers for safety
  if (/<script|\bon\w+\s*=/i.test(s)) return "";
  return s;
}

function parseValidCoverDataUrl(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m || m[2].length > 320000) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ext = m[1] === "jpeg" ? "jpg" : m[1];
  return { bytes, mime: `image/${m[1]}`, filename: `cover.${ext}` };
}

function isAllowedSpotifyUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return u.protocol === "https:" && u.hostname === "open.spotify.com";
  } catch (_) {
    return false;
  }
}

function escapeHtmlAttr(value) {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

function clip(value, maxLen) {
  return String(value || "").trim().slice(0, maxLen);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // Read-only proxy for official Spotify oEmbed (avoids browser CORS; strictly open.spotify.com)
    if (request.method === "GET") {
      const reqUrl = new URL(request.url);
      const spUrl = reqUrl.searchParams.get("spotify_oembed");
      if (!spUrl || !isAllowedSpotifyUrl(spUrl)) {
        return new Response(JSON.stringify({ error: "Invalid Spotify URL" }), {
          status: 400,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
        });
      }
      try {
        const resp = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(spUrl)}`, {
          headers: { "User-Agent": "KONTUR3D-OrderBot/1.0" }
        });
        if (!resp.ok) {
          return new Response(JSON.stringify({ error: "Spotify oEmbed unavailable" }), {
            status: 502,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
          });
        }
        const info = await resp.json();
        return new Response(JSON.stringify({
          title: clip(info.title, 180),
          thumbnail_url: safeHttpUrl(info.thumbnail_url),
          provider_name: clip(info.provider_name, 60)
        }), {
          status: 200,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
        });
      } catch (_) {
        return new Response(JSON.stringify({ error: "Spotify fetch failed" }), {
          status: 502,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
        });
      }
    }

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405, headers: CORS_HEADERS });
    }

    try {
      const rawText = await request.text();
      if (rawText.length > 380000) {
        return new Response(JSON.stringify({ error: "Payload too large" }), {
          status: 413,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
        });
      }

      const data = JSON.parse(rawText);

      // 1. Anti-spam: honeypot field filled OR submitted inhumanly fast (< 1.2s)
      if (data.website && String(data.website).trim() !== "") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
        });
      }
      if (typeof data.submitted_ms === "number" && data.submitted_ms < 1200) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
        });
      }

      const name = clip(data.customer_name, 120);
      const contact = clip(data.customer_contact, 120);

      if (!name || !contact) {
        return new Response(JSON.stringify({ error: "Missing required fields" }), {
          status: 400,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
        });
      }

      const orderType = clip(data.order_type || "Сайт", 60);
      const isCart = orderType.toLowerCase() === "корзина";
      const itemsArr = Array.isArray(data.items) ? data.items.slice(0, 30) : [];
      const detailsText = clip(data.details, 1800);
      const customerComment = clip(
        data.customer_comment !== undefined ? data.customer_comment : (detailsText ? "" : data.comment),
        1000
      );

      const lines = [
        `<b>Новый заказ · ${escapeHtml(orderType)}</b>`,
        ``
      ];

      if (itemsArr.length > 0) {
        lines.push(`<b>Товар:</b>`);
        itemsArr.forEach((it) => {
          const title = escapeHtml(clip(it && it.title, 140) || "Позиция");
          const modelUrl = safeHttpUrl(it && it.model_url);
          const linkedTitle = modelUrl
            ? `<a href="${escapeHtmlAttr(modelUrl)}">${title}</a>`
            : title;
          const qty = Math.max(1, Number(it && it.quantity) || 1);
          const lineTotal = Number(it && it.line_total);
          const dims = clip(it && it.dims, 60);
          const titlePart = dims ? `${linkedTitle} (${escapeHtml(dims)})` : linkedTitle;
          const pricePart = Number.isFinite(lineTotal) && lineTotal > 0
            ? ` — ${lineTotal.toLocaleString("ru-RU")} ₽`
            : "";
          lines.push(`• ${titlePart} × ${qty}${pricePart}`);
        });
        lines.push(``);
        if (data.price) {
          lines.push(`<b>${isCart ? "Стоимость корзины" : "Стоимость"}:</b> ${Number(data.price).toLocaleString("ru-RU")} ₽`);
        }
      } else {
        const singleTitle = escapeHtml(clip(data.product_title || "—", 200));
        const singleModelUrl = safeHttpUrl(data.model_url);
        lines.push(`<b>Товар:</b> ${singleModelUrl ? `<a href="${escapeHtmlAttr(singleModelUrl)}">${singleTitle}</a>` : singleTitle}`);
        if (data.price) {
          lines.push(`<b>${isCart ? "Стоимость корзины" : "Цена"}:</b> ${Number(data.price).toLocaleString("ru-RU")} ₽`);
        }
        if (data.quantity && !isCart) {
          lines.push(`<b>Количество:</b> ${escapeHtml(clip(data.quantity, 10))} шт.`);
        }
      }

      if (data.material) lines.push(`<b>Материал:</b> ${escapeHtml(clip(data.material, 120))}`);
      if (data.color) lines.push(`<b>Цвет:</b> ${escapeHtml(clip(data.color, 120))}`);

      const mapBbox = parseValidBbox(data.map_bbox);
      const mapOsmDownloadUrl = mapBbox ? `https://api.openstreetmap.org/api/0.6/map?bbox=${mapBbox.str}` : "";
      const mapOsmViewUrl = safeHttpUrl(data.map_osm_url);

      if (detailsText || mapBbox) {
        lines.push(``);
        lines.push(`<b>Детали:</b>`);
        if (detailsText) {
          detailsText.split("\n").forEach((row) => {
            const trimmed = row.trim();
            if (!trimmed) return;
            // Render URL lines cleanly as clickable links below instead of duplicating raw URLs
            if (/^(Ссылка на карту|Скачать map\.osm):/i.test(trimmed)) return;
            lines.push(`• ${escapeHtml(trimmed)}`);
          });
        }
        if (mapOsmViewUrl) {
          lines.push(`• Карта: <a href="${escapeHtmlAttr(mapOsmViewUrl)}">Открыть участок на OpenStreetMap ↗</a>`);
        }
        if (mapOsmDownloadUrl) {
          lines.push(`• Файл для 3D: <a href="${escapeHtmlAttr(mapOsmDownloadUrl)}">Скачать map.osm ↗</a>`);
        }
      }

      const trackLink = safeHttpUrl(data.track_url);
      const remoteCoverUrl = safeHttpUrl(data.cover_url);
      if (trackLink) lines.push(`• Трек: <a href="${escapeHtmlAttr(trackLink)}">Открыть ссылку ↗</a>`);
      if (remoteCoverUrl) lines.push(`• Обложка: <a href="${escapeHtmlAttr(remoteCoverUrl)}">Открыть оригинал ↗</a>`);

      lines.push(``);
      lines.push(`<b>Клиент:</b> ${escapeHtml(name)}`);
      lines.push(`<b>Контакт:</b> ${escapeHtml(contact)}`);
      if (customerComment) {
        lines.push(``);
        lines.push(`<b>Комментарий покупателя:</b>`);
        lines.push(escapeHtml(customerComment));
      }

      const text = lines.join("\n");
      const defaultThreadId = String(env.TELEGRAM_THREAD_ID || "").trim();
      // Supports "chat_id" or "chat_id:thread_id" entries separated by commas
      // Example: "-1001234567890:42" or "-1001234567890:42,123456789"
      const targets = String(env.TELEGRAM_CHAT_ID || "")
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
          const [rawChat, rawThread] = entry.split(":");
          const chatId = (rawChat || "").trim();
          const threadStr = (rawThread !== undefined ? rawThread : defaultThreadId).trim();
          const threadId = /^\d+$/.test(threadStr) ? Number(threadStr) : null;
          return { chatId, threadId };
        })
        .filter((t) => Boolean(t.chatId));

      if (!env.TELEGRAM_BOT_TOKEN || !targets.length) {
        return new Response(JSON.stringify({ error: "Worker secrets not configured" }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
        });
      }

      // Try fetching map.osm once (<= 5 MB, 8s timeout) if this is a 3D-map order
      const osmBytes = mapBbox ? await fetchOsmMapBytes(mapBbox.str) : null;
      const qrSvg = parseValidQrSvg(data.qr_svg);
      const qrOrderJson = parseValidOrderJson(data.qr_order_json);
      const trackSvg = parseValidQrSvg(data.track_svg);
      const trackOrderJson = parseValidOrderJson(data.track_order_json);
      const coverFile = parseValidCoverDataUrl(data.cover_data_url);

      // Collect all order attachments to send in a single Telegram message/album
      const attachments = [];
      if (osmBytes) attachments.push({ filename: "map.osm", mime: "application/xml", data: osmBytes });
      if (qrSvg) attachments.push({ filename: "qr-code.svg", mime: "image/svg+xml", data: qrSvg });
      if (qrOrderJson) attachments.push({ filename: "qr-order.json", mime: "application/json", data: qrOrderJson });
      if (trackSvg) attachments.push({ filename: "track-card.svg", mime: "image/svg+xml", data: trackSvg });
      if (trackOrderJson) attachments.push({ filename: "track-order.json", mime: "application/json", data: trackOrderJson });
      if (coverFile) attachments.push({ filename: coverFile.filename, mime: coverFile.mime, data: coverFile.bytes });

      // Telegram caption limit is 1024 visible chars (HTML tags excluded)
      const plainLen = text
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').length;
      const fitsCaption = plainLen <= 1020;

      const sendDocAlbum = async (target, files, captionHtml, replyToMsgId) => {
        const apiBase = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}`;
        if (files.length === 1) {
          const fd = new FormData();
          fd.append("chat_id", target.chatId);
          if (target.threadId) fd.append("message_thread_id", String(target.threadId));
          if (replyToMsgId) fd.append("reply_to_message_id", String(replyToMsgId));
          if (captionHtml) {
            fd.append("caption", captionHtml);
            fd.append("parse_mode", "HTML");
          }
          fd.append("disable_content_type_detection", "true");
          fd.append("document", new Blob([files[0].data], { type: files[0].mime }), files[0].filename);
          return fetch(`${apiBase}/sendDocument`, { method: "POST", body: fd });
        }

        const group = files.slice(0, 10);
        const fd = new FormData();
        fd.append("chat_id", target.chatId);
        if (target.threadId) fd.append("message_thread_id", String(target.threadId));
        if (replyToMsgId) fd.append("reply_to_message_id", String(replyToMsgId));

        const media = group.map((f, i) => {
          const field = `file${i}`;
          fd.append(field, new Blob([f.data], { type: f.mime }), f.filename);
          const item = {
            type: "document",
            media: `attach://${field}`,
            disable_content_type_detection: true
          };
          // In Telegram document albums, caption on the last item displays as the unified text below all files
          if (captionHtml && i === group.length - 1) {
            item.caption = captionHtml;
            item.parse_mode = "HTML";
          }
          return item;
        });

        fd.append("media", JSON.stringify(media));
        return fetch(`${apiBase}/sendMediaGroup`, { method: "POST", body: fd });
      };

      for (const target of targets) {
        // Fast single-message path: order text + ALL files together in ONE Telegram message/album
        if (attachments.length > 0 && fitsCaption) {
          const singleResp = await sendDocAlbum(target, attachments, text, null);
          if (singleResp.ok) continue;
        }

        // Fallback (no files, or order text > 1020 chars, or album caption rejected):
        // 1) send full order text, 2) send ALL files together as ONE grouped album reply
        const tgPayload = {
          chat_id: target.chatId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true
        };
        if (target.threadId) {
          tgPayload.message_thread_id = target.threadId;
        }

        const tgResp = await fetch(
          `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(tgPayload)
          }
        );

        if (!tgResp.ok) {
          const errText = await tgResp.text();
          return new Response(JSON.stringify({ error: "Telegram API error", details: errText }), {
            status: 502,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
          });
        }

        if (attachments.length > 0) {
          const sentData = await tgResp.json().catch(() => null);
          const sentMsgId = sentData && sentData.result && sentData.result.message_id;
          try {
            await sendDocAlbum(target, attachments, "", sentMsgId);
          } catch (_) {
            // Non-fatal: order text (with links) is already delivered
          }
        }
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: 400,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
      });
    }
  }
};
