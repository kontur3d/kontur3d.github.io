/**
 * Главный файл настроек магазина.
 * Работает полностью на GitHub Pages + Telegram (без Supabase, работает в РФ без VPN).
 */
window.SHOP_CONFIG = {
  // Название мастерской / магазина
  SHOP_NAME: "KONTUR 3D",
  SHOP_CITY: "Доставка по всей РФ",

  // Ссылка на Telegram-аккаунт или канал друга (необязательно, отображается в футере)
  TELEGRAM_CONTACT: "@your_friend_telegram",

  // Репозиторий GitHub, где хранятся products.json и папка images/
  GITHUB_OWNER: "kontur3d",
  GITHUB_REPO: "kontur3d.github.io",
  GITHUB_BRANCH: "main",

  // Адрес Cloudflare Worker для отправки заказов в Telegram-бота
  TELEGRAM_WORKER_URL: "https://layer3d-orders.sizgaming1.workers.dev",

  // Валюта
  CURRENCY: "₽",

  // Палитра доступных цветов пластика (можно менять под ваши катушки)
  FILAMENT_COLORS: [
    { name: "Рубиновый красный", hex: "#b5122b" },
    { name: "Бордовый", hex: "#6b0f1a" },
    { name: "Хвойный зелёный", hex: "#14532d" },
    { name: "Белый снег", hex: "#f4f4f5" },
    { name: "Золото (шёлк)", hex: "#d4a017" },
    { name: "Серебро (шёлк)", hex: "#bfc3cc" },
    { name: "Розовое золото", hex: "#d99a8f" },
    { name: "Синий иней", hex: "#2563eb" },
    { name: "Серый графит", hex: "#52525b" },
    { name: "Чёрный матовый", hex: "#18181b" }
  ]
};
