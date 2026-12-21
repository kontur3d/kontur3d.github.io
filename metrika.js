/**
 * KONTUR 3D — Общий модуль Яндекс.Метрики (счётчик 115259363).
 * Отправляет цели (reachGoal) и события Электронной коммерции (dataLayer):
 * просмотр товара (detail), добавление в корзину (add) и заказ (purchase).
 */
(function () {
  const COUNTER_ID = 115259363;
  window.dataLayer = window.dataLayer || [];

  function isLocalHost() {
    const h = window.location.hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "";
  }

  function reachGoal(goalName, params) {
    if (!goalName || isLocalHost()) return;
    try {
      if (typeof window.ym === "function") {
        if (params && typeof params === "object") {
          window.ym(COUNTER_ID, "reachGoal", goalName, params);
        } else {
          window.ym(COUNTER_ID, "reachGoal", goalName);
        }
      }
    } catch (_) {}
  }

  function ecomPush(actionKey, payload) {
    if (isLocalHost()) return;
    try {
      window.dataLayer.push({
        ecommerce: {
          currencyCode: "RUB",
          [actionKey]: payload
        }
      });
    } catch (_) {}
  }

  function normalizeProduct(p, qty) {
    return {
      id: String(p?.id || p?.title || "item"),
      name: String(p?.title || p?.product_title || "Товар"),
      category: String(p?.category || p?.order_type || "3D-печать"),
      price: Math.max(0, Math.round(Number(p?.price) || 0)),
      quantity: Math.max(1, Number(qty) || 1)
    };
  }

  window.K3D_METRIKA = {
    COUNTER_ID,
    reachGoal,
    viewProduct(product, price) {
      if (!product) return;
      const item = normalizeProduct({ ...product, price: price ?? product.price }, 1);
      ecomPush("detail", { products: [item] });
      reachGoal("view_product", { product_id: item.id, product_name: item.name, price: item.price });
    },
    addToCart(product, price) {
      if (!product) return;
      const item = normalizeProduct({ ...product, price: price ?? product.price }, 1);
      ecomPush("add", { products: [item] });
      reachGoal("add_to_cart", { product_id: item.id, product_name: item.name, price: item.price });
    },
    openCart() {
      reachGoal("open_cart");
    },
    purchase(orderId, products, revenue, goalName) {
      const list = Array.isArray(products) && products.length
        ? products.map((p) => normalizeProduct(p, p.quantity))
        : [{ id: orderId, name: goalName || "Заказ", category: "3D-печать", price: Math.round(Number(revenue) || 0), quantity: 1 }];
      ecomPush("purchase", {
        actionField: {
          id: String(orderId || `k3d-${Date.now()}`),
          revenue: Math.round(Number(revenue) || 0)
        },
        products: list
      });
      reachGoal(goalName || "order_submit", { order_id: orderId, revenue: Math.round(Number(revenue) || 0) });
    }
  };
})();
