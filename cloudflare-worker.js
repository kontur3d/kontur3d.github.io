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

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405, headers: CORS_HEADERS });
    }

    try {
      const rawText = await request.text();
      if (rawText.length > 8000) {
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

      if (detailsText) {
        lines.push(``);
        lines.push(`<b>Детали:</b>`);
        detailsText.split("\n").forEach((row) => {
          const trimmed = row.trim();
          if (trimmed) lines.push(`• ${escapeHtml(trimmed)}`);
        });
      }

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

      for (const target of targets) {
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
