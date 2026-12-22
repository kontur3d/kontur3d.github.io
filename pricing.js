/**
 * Единая формула расчёта стоимости 3D-печати (перенесена из вашей Google-таблицы, ячейки G19:G22).
 * Используется и на витрине (app.js), и в админ-панели (admin.js).
 *
 * Формула для позиции:
 *   Себестоимость = (вес_г × кол-во × materialRate) + (время_ч × кол-во × hourRate) + setupFee
 *   Итог          = Себестоимость × markup + extra_markup × кол-во
 *
 * Примечание: в строках G23:G191 вашей таблицы были более высокие ставки за час
 * (28 ₽/ч для PLA/PETG и 33 ₽/ч для TPU). При необходимости их легко поменять ниже.
 */
(function () {
  const DEFAULT_MARKUP = 1.35;
  const BASE_MATERIAL_KEY = "pla";

  // Демократичные коэффициенты по материалам (по фактическим закупкам из таблицы: 570–1300 ₽/кг)
  const PROFILES = {
    pla: {
      key: "pla",
      label: "PLA",
      materialRate: 1.5, // ₽ за грамм
      hourRate: 18,      // ₽ за час печати
      setupFee: 40,      // фиксированная подготовка (₽ за позицию)
      markup: DEFAULT_MARKUP
    },
    petg: {
      key: "petg",
      label: "PETG",
      materialRate: 1.6,
      hourRate: 18,
      setupFee: 50,
      markup: DEFAULT_MARKUP
    },
    abs: {
      key: "abs",
      label: "ABS",
      materialRate: 2.0,
      hourRate: 20,
      setupFee: 80,
      markup: DEFAULT_MARKUP
    },
    asa: {
      key: "asa",
      label: "ASA",
      materialRate: 2.2,
      hourRate: 20,
      setupFee: 80,
      markup: DEFAULT_MARKUP
    },
    tpu: {
      key: "tpu",
      label: "TPU",
      materialRate: 2.5,
      hourRate: 22,
      setupFee: 100,
      markup: DEFAULT_MARKUP
    },
    // PETG-CF / PLA-CF не было в таблице — взята промежуточная ставка между ASA и PC
    cf: {
      key: "cf",
      label: "PETG-CF / PLA-CF",
      materialRate: 2.8,
      hourRate: 20,
      setupFee: 90,
      markup: DEFAULT_MARKUP
    },
    pc: {
      key: "pc",
      label: "PC / PA-CF",
      materialRate: 3.5,
      hourRate: 20,
      setupFee: 100,
      markup: DEFAULT_MARKUP
    }
  };

  function resolveProfile(materialName) {
    const s = String(materialName || "").trim().toLowerCase();
    if (!s || s.includes("не знаю") || s.includes("помогите")) {
      return PROFILES[BASE_MATERIAL_KEY];
    }
    if (s.includes("pa-cf") || s === "pc" || s.includes("/ pc") || s.includes("polycarbonate")) {
      return PROFILES.pc;
    }
    if (s.includes("petg-cf") || s.includes("pla-cf") || s.includes("карбон")) {
      return PROFILES.cf;
    }
    if (s.includes("tpu") || s.includes("тпу")) {
      return PROFILES.tpu;
    }
    if (s.includes("asa")) {
      return PROFILES.asa;
    }
    if (s.includes("abs")) {
      return PROFILES.abs;
    }
    if (s.includes("petg") || s.includes("петг")) {
      return PROFILES.petg;
    }
    if (s.includes("pla") || s.includes("пла")) {
      return PROFILES.pla;
    }
    return PROFILES[BASE_MATERIAL_KEY];
  }

  function hasFormulaInputs(product) {
    const w = Number(product && product.weight_g) || 0;
    const h = Number(product && product.print_time_h) || 0;
    return w > 0 && h > 0;
  }

  /**
   * Рассчитывает стоимость позиции по формуле таблицы.
   * Возвращает null, если у товара не заданы вес или время печати.
   */
  function calculateFormulaLine(product, materialName, quantity = 1) {
    if (!hasFormulaInputs(product)) return null;
    const w = Number(product.weight_g) || 0;
    const h = Number(product.print_time_h) || 0;
    const qty = Math.max(1, Number(quantity) || 1);
    const extraUnit = Math.max(0, Number(product.extra_markup) || 0);
    const profile = resolveProfile(materialName);

    const materialCost = w * qty * profile.materialRate;
    const timeCost = h * qty * profile.hourRate;
    const cost = materialCost + timeCost + profile.setupFee;
    const formulaPrice = cost * profile.markup;
    const extraTotal = extraUnit * qty;
    const rawTotal = Math.round(formulaPrice + extraTotal);
    const total = Math.max(150 * qty, rawTotal);
    const baseProfit = formulaPrice - cost;

    return {
      profile,
      weightG: w,
      printTimeH: h,
      quantity: qty,
      materialCost: Math.round(materialCost),
      timeCost: Math.round(timeCost),
      setupFee: profile.setupFee,
      cost: Math.round(cost),
      markup: profile.markup,
      formulaPrice: Math.round(formulaPrice),
      extraUnit,
      extraTotal: Math.round(extraTotal),
      profit: Math.round(baseProfit + extraTotal),
      total,
      unitApprox: Math.round(total / qty)
    };
  }

  /**
   * Базовая цена 1 шт. для витрины (по PLA + доп. наценка).
   * Если вес или время не указаны — возвращает сохранённую фиксированную цену товара.
   */
  function getBaseUnitPrice(product) {
    const calc = calculateFormulaLine(product, "PLA", 1);
    if (calc) return calc.total;
    return Math.round(Number(product && product.price) || 0);
  }

  /**
   * Сводный расчёт для одной позиции с fallback на фиксированную цену
   * (если у старого товара в каталоге ещё не заполнено время печати).
   */
  function calculateItemPrice(product, materialName, quantity = 1) {
    const qty = Math.max(1, Number(quantity) || 1);
    const formula = calculateFormulaLine(product, materialName, qty);
    const baseFormula = calculateFormulaLine(product, "PLA", qty);

    if (formula && baseFormula) {
      return {
        mode: "formula",
        profile: formula.profile,
        baseTotal: baseFormula.total,
        total: formula.total,
        diff: formula.total - baseFormula.total,
        cost: formula.cost,
        profit: formula.profit,
        extraTotal: formula.extraTotal,
        unitPrice: formula.unitApprox,
        details: formula
      };
    }

    const baseUnit = Math.round(Number(product && product.price) || 0);
    const baseTotal = baseUnit * qty;
    return {
      mode: "fixed",
      profile: resolveProfile(materialName),
      baseTotal,
      total: baseTotal,
      diff: 0,
      cost: Math.round(baseTotal / DEFAULT_MARKUP),
      profit: Math.round(baseTotal - baseTotal / DEFAULT_MARKUP),
      extraTotal: 0,
      unitPrice: baseUnit,
      details: null
    };
  }

  window.PRICING_CONFIG = {
    DEFAULT_MARKUP,
    BASE_MATERIAL_KEY,
    PROFILES,
    resolveProfile,
    hasFormulaInputs,
    calculateFormulaLine,
    getBaseUnitPrice,
    calculateItemPrice
  };
})();
