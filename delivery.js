/**
 * Модуль расчёта доставки из г. Новосибирск (индекс 630000) во все 1 117 городов РФ.
 * - Почта России: прямой запрос к официальному публичному тарификатору
 *   https://tariff.pochta.ru/v2/calculate/tariff/delivery (object=4030, CORS разрешён),
 *   с резервным расчётом по точному расстоянию при недоступности сети.
 * - СДЭК: калиброванный расчёт по точному расстоянию от Новосибирска (км) и весу.
 *   Для точного расчёта СДЭК до рубля требуется договор и ключи API v2.
 *
 * База городов загружается из cities-ru.js (источник: hflabs/city — DaData).
 */
window.DELIVERY_CONFIG = {
  originCity: "г. Новосибирск",
  originPostal: "630000",

  // Вес упаковки (коробка + пупырка), г, и вес по умолчанию, если у товара не указан weight_g
  packagingWeightG: 120,
  defaultItemWeightG: 150,
  maxParcelWeightG: 30000,

  // Коэффициент тарифа СДЭК: 1.0 — розница (без договора), ~0.6 — договор ИМ/B2B
  cdekPriceScale: 1.0,

  // Кэш ответов Почты России в памяти страницы
  _pochtaCache: new Map(),

  methods: [
    { id: "pickup", label: "Самовывоз", fullLabel: "Самовывоз (г. Новосибирск)", needsAddress: false, defaultDays: "1–3 дня" },
    { id: "cdek", label: "СДЭК", fullLabel: "СДЭК (склад–склад / ПВЗ)", needsAddress: true },
    { id: "pochta", label: "Почта России", fullLabel: "Почта России (обыкновенная посылка)", needsAddress: true }
  ],

  normalize(str) {
    return String(str || "")
      .trim()
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/^г\.\s*/, "")
      .replace(/\s+/g, " ");
  },

  /**
   * Поиск по всем 1 117 городам РФ (возвращает до limit совпадений).
   * Элемент массива: { name, region, postal, distKm }
   */
  searchCities(query, limit = 8) {
    const list = window.RUSSIAN_CITIES || [];
    const q = this.normalize(query);
    if (!q) {
      return list.slice(0, limit).map((r) => ({ name: r[0], region: r[1], postal: r[2], distKm: r[3] }));
    }

    const prefixMatches = [];
    const innerMatches = [];
    for (let i = 0; i < list.length; i++) {
      const row = list[i];
      const normName = this.normalize(row[0]);
      if (normName.startsWith(q)) {
        prefixMatches.push({ name: row[0], region: row[1], postal: row[2], distKm: row[3] });
      } else if (normName.includes(q)) {
        innerMatches.push({ name: row[0], region: row[1], postal: row[2], distKm: row[3] });
      }
      if (prefixMatches.length >= limit) break;
    }

    return [...prefixMatches, ...innerMatches].slice(0, limit);
  },

  findExactCity(query) {
    const list = window.RUSSIAN_CITIES || [];
    const q = this.normalize(query);
    if (!q) return null;
    const row = list.find((r) => this.normalize(r[0]) === q);
    return row ? { name: row[0], region: row[1], postal: row[2], distKm: row[3] } : null;
  },

  estimateWeightG(quantity, product) {
    const qty = Math.max(1, Number(quantity) || 1);
    const unitWeight = (product && Number(product.weight_g) > 0)
      ? Number(product.weight_g)
      : this.defaultItemWeightG;
    const actualWeightG = Math.max(50, Math.round(this.packagingWeightG + qty * unitWeight));
    return Math.min(20000, actualWeightG);
  },

  estimateVolumetricWeightG(quantity, product) {
    if (!product) return 0;
    const x = Number(product.dim_x) || 0;
    const y = Number(product.dim_y) || 0;
    const z = Number(product.dim_z) || 0;
    if (x <= 0 || y <= 0 || z <= 0) return 0;
    const qty = Math.max(1, Number(quantity) || 1);
    // Объёмный вес в граммах: (Д × Ш × В см) / 5000 × 1000 = (мм³) / 5000, с запасом 1.35 на упаковку
    return Math.round(((x * y * z * qty) * 1.35) / 5000);
  },

  estimateParcelWeights(items) {
    if (!Array.isArray(items) || !items.length) {
      return { actualWeightG: this.packagingWeightG, volWeightG: 0, hasCustomWeight: false };
    }
    let itemsWeight = 0;
    let totalVol = 0;
    let hasCustomWeight = false;
    items.forEach((entry) => {
      const qty = Math.max(1, Number(entry.quantity) || 1);
      const p = entry.product;
      const unitW = (p && Number(p.weight_g) > 0) ? Number(p.weight_g) : this.defaultItemWeightG;
      if (p && Number(p.weight_g) > 0) hasCustomWeight = true;
      itemsWeight += qty * unitW;
      totalVol += this.estimateVolumetricWeightG(qty, p);
    });
    const actualWeightG = Math.min(20000, Math.max(50, Math.round(this.packagingWeightG + itemsWeight)));
    return { actualWeightG, volWeightG: totalVol, hasCustomWeight };
  },

  formatWeight(grams) {
    const g = Math.max(0, Math.round(Number(grams) || 0));
    return g >= 1000
      ? `${(g / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} кг`
      : `${g} г`;
  },

  /**
   * Резервный расчёт Почты России по расстоянию (откалиброван по живому тарификатору 2026 г.)
   */
  estimatePochtaFallback(distKm, weightG) {
    const d = Number(distKm) || 0;
    const extraHalfKg = Math.max(0, Math.ceil((weightG - 500) / 500));
    let base = 442;
    let days = "5–6 дн.";

    if (d <= 60) {
      base = 235; days = "1–2 дн.";
    } else if (d <= 1500) {
      base = 390; days = d <= 400 ? "2–3 дн." : "3–5 дн.";
    } else if (d <= 2900) {
      base = 442; days = "5–6 дн.";
    } else if (d <= 3250) {
      base = 448; days = "6–7 дн.";
    } else if (d <= 3550) {
      base = 471; days = "7–9 дн.";
    } else {
      base = 537; days = "8–12 дн.";
    }

    return {
      cost: Math.round(base + extraHalfKg * 55),
      days,
      isLive: false,
      isEstimate: true,
      note: "Ориентировочный расчёт по расстоянию (тарификатор Почты временно недоступен)."
    };
  },

  /**
   * Расчёт СДЭК (склад–склад / ПВЗ) по точному расстоянию от Новосибирска и весу.
   */
  estimateCdek(distKm, weightG) {
    const d = Number(distKm) || 0;
    const extraHalfKg = Math.max(0, Math.ceil((weightG - 500) / 500));
    let base = 850;
    let step = 65;
    let days = "4–6 дн.";

    if (d <= 100) {
      base = 290; step = 30; days = "1 дн.";
    } else if (d <= 450) {
      base = 380; step = 40; days = "1–2 дн.";
    } else if (d <= 1050) {
      base = 520; step = 50; days = "2–3 дн.";
    } else if (d <= 1850) {
      base = 690; step = 60; days = "3–4 дн.";
    } else if (d <= 2650) {
      base = 840; step = 70; days = "4–5 дн.";
    } else if (d <= 3450) {
      base = 990; step = 80; days = "4–6 дн.";
    } else {
      base = 1320; step = 110; days = "6–9 дн.";
    }

    const rawCost = (base + extraHalfKg * step) * (this.cdekPriceScale || 1.0);
    return {
      cost: Math.round(rawCost / 10) * 10,
      days,
      isLive: false,
      isEstimate: true,
      note: `Расчёт СДЭК по расстоянию (${d.toLocaleString("ru-RU")} км от Новосибирска); точный тариф до рубля требует договор и API СДЭК.`
    };
  },

  /**
   * Прямой запрос к официальному тарификатору Почты России (без ключа, с CORS *).
   */
  async fetchPochtaLive(postalCode, weightG) {
    const key = `${postalCode}:${weightG}`;
    if (this._pochtaCache.has(key)) return this._pochtaCache.get(key);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3800);
    try {
      const url = `https://tariff.pochta.ru/v2/calculate/tariff/delivery?object=4030&weight=${weightG}&from=${this.originPostal}&to=${encodeURIComponent(postalCode)}&json=1`;
      const resp = await fetch(url, { signal: ctrl.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (!data.paynds) throw new Error("No paynds");

      const cost = Math.round(Number(data.paynds) / 100);
      const minD = data.delivery && data.delivery.min;
      const maxD = data.delivery && data.delivery.max;
      const days = (minD && maxD)
        ? (minD === maxD ? `${minD} дн.` : `${minD}–${maxD} дн.`)
        : "уточняется";

      const result = {
        cost,
        days,
        isLive: true,
        isEstimate: true,
        note: "Цена доставки примерная. Точная цена доставки будет известна, когда мы с вами свяжемся."
      };
      this._pochtaCache.set(key, result);
      return result;
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Синхронный мгновенный расчёт (поддерживает как один товар, так и массив позиций корзины `items`).
   */
  calculateSync({ methodId, city, quantity, product, items }) {
    const method = this.methods.find((m) => m.id === methodId) || this.methods[0];
    const parcelItems = Array.isArray(items) && items.length
      ? items
      : (product ? [{ product, quantity }] : []);
    const { actualWeightG: weightG, volWeightG, hasCustomWeight } = this.estimateParcelWeights(parcelItems);

    if (!method.needsAddress) {
      return {
        method,
        city: null,
        weightG,
        chargeableWeightG: weightG,
        isVolumetric: false,
        hasCustomWeight,
        cost: 0,
        days: method.defaultDays || "1–3 дня",
        isLive: false,
        isEstimate: false,
        note: ""
      };
    }

    if (!city) {
      return {
        method,
        city: null,
        weightG,
        chargeableWeightG: weightG,
        isVolumetric: false,
        hasCustomWeight,
        cost: null,
        days: "",
        isLive: false,
        isEstimate: true,
        note: "Начните вводить город РФ и выберите его из списка. Цена доставки примерная — точная будет известна, когда мы обработаем ваш заказ."
      };
    }

    if (method.id === "pochta") {
      const cached = this._pochtaCache.get(`${city.postal}:${weightG}`);
      const info = cached || this.estimatePochtaFallback(city.distKm, weightG);
      return {
        method,
        city,
        weightG,
        chargeableWeightG: weightG,
        isVolumetric: false,
        hasCustomWeight,
        ...info,
        note: "Цена доставки примерная. Точная цена доставки будет известна, когда мы с вами свяжемся."
      };
    }

    // СДЭК считает по большему из фактического и объёмного веса
    const isVolumetric = volWeightG > weightG;
    const rawChargeableWeightG = isVolumetric ? volWeightG : weightG;
    const maxW = this.maxParcelWeightG || 30000;
    if (rawChargeableWeightG > maxW) {
      const info = this.estimateCdek(city.distKm, weightG);
      return {
        method,
        city,
        weightG,
        chargeableWeightG: rawChargeableWeightG,
        isVolumetric,
        isOversized: true,
        hasCustomWeight,
        cost: null,
        days: info.days,
        isLive: false,
        isEstimate: true,
        note: `Нестандартный габарит (расчётный объёмный вес ~${this.formatWeight(rawChargeableWeightG)} — проверьте габариты товара в мм). Точную доставку рассчитаем после обработки заявки.`
      };
    }

    const chargeableWeightG = rawChargeableWeightG;
    const info = this.estimateCdek(city.distKm, chargeableWeightG);
    return {
      method,
      city,
      weightG,
      chargeableWeightG,
      isVolumetric,
      isOversized: false,
      hasCustomWeight,
      ...info,
      note: "Цена доставки примерная. Точная цена доставки будет известна, когда мы с вами свяжемся."
    };
  },

  /**
   * Асинхронный расчёт (для Почты России подтягивает официальный живой тариф).
   */
  async calculateAsync({ methodId, city, quantity, product, items }) {
    const syncRes = this.calculateSync({ methodId, city, quantity, product, items });
    if (methodId === "pochta" && city && city.postal && !syncRes.isLive) {
      try {
        const live = await this.fetchPochtaLive(city.postal, syncRes.weightG);
        return {
          method: syncRes.method,
          city,
          weightG: syncRes.weightG,
          chargeableWeightG: syncRes.weightG,
          isVolumetric: false,
          hasCustomWeight: syncRes.hasCustomWeight,
          ...live
        };
      } catch (_) {
        return syncRes;
      }
    }
    return syncRes;
  }
};
