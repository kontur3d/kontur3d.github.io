/**
 * Библиотека материалов для интерактивных карточек в блоке «Материалы» и форм заказа.
 * Содержит реальные катушки в наличии (inStock: true) и материалы под заказ (inStock: false).
 */
window.MATERIALS_LIBRARY = {
  meta: {
    currency: "₽",
    source: "materials-library.js"
  },
  sections: [
    {
      id: "base",
      title: "Базовые пластики",
      subtitle: "Для декора, подарков и бытовых изделий",
      defaultItemId: "pla-matte",
      featured: true,
      items: [
        {
          id: "pla-matte",
          code: "PLA Matte",
          inStock: true,
          stockLabel: "В наличии",
          finish: "matte",
          textureLabel: "Бархатисто-матовая",
          pricePerG: 15,
          heat: "до 55 °C",
          summary: "Матовая фактура без бликов, визуально скрывает слои печати и выглядит как заводское литьё.",
          uses: "Интерьерный декор, шадоубоксы, статуэтки, подставки, подарки.",
          colors: [
            { name: "Глубокий чёрный", hex: "#18181b" },
            { name: "Мятный", hex: "#98d8b8" }
          ]
        },
        {
          id: "pla",
          code: "PLA Basic / Lite",
          inStock: true,
          stockLabel: "В наличии",
          finish: "satin",
          textureLabel: "Гладкая полуглянцевая",
          pricePerG: 12,
          heat: "до 55 °C",
          summary: "Жёсткий пластик с высокой детализацией и чёткими гранями. Подходит для изделий без нагрева и сильных ударов.",
          uses: "Фигурки, светильники (LED), декор, органайзеры, прототипы, игрушки.",
          colors: [
            { name: "Белый (16103)", hex: "#f5f5f2" },
            { name: "Бежевый (10201)", hex: "#d8c6a8" }
          ]
        },
        {
          id: "pla-silk",
          code: "PLA Silk",
          inStock: true,
          stockLabel: "В наличии",
          finish: "silk",
          textureLabel: "Шёлковый металлик",
          pricePerG: 16,
          heat: "до 55 °C",
          summary: "Эффектный шёлковый блеск без покраски. Для декоративных изделий без высокой механической нагрузки.",
          uses: "Подарочные фигурки, брелоки, вазы, логотипы, декор.",
          colors: [
            { name: "Синий светлый (шёлк)", hex: "#6cb4ee" }
          ]
        },
        {
          id: "pla-glow",
          code: "PLA Glow",
          inStock: true,
          stockLabel: "В наличии",
          finish: "matte",
          textureLabel: "Светящийся в темноте",
          pricePerG: 18,
          heat: "до 55 °C",
          summary: "Фосфоресцентный пластик: накапливает свет днём и мягко светится в темноте без батареек.",
          uses: "Ночной декор, брелоки, таблички, игровые фигурки и подарки.",
          colors: [
            { name: "Фиолетовый (светится)", hex: "#9b72e6" }
          ]
        },
        {
          id: "petg",
          code: "PETG Basic",
          inStock: true,
          stockLabel: "В наличии",
          finish: "glossy",
          textureLabel: "Гладкая глянцевая",
          pricePerG: 15,
          heat: "до 80 °C",
          summary: "Универсальный и упругий пластик: не боится воды, бытовой химии и тёплого нагрева, держит удары лучше PLA.",
          uses: "Корпуса электроники, бытовые крепления, кронштейны, уличный декор, светильники.",
          colors: [
            { name: "Белый", hex: "#f1f1ee" },
            { name: "Серый", hex: "#8a8f98" },
            { name: "Чёрный", hex: "#1d1f23" }
          ]
        }
      ]
    },
    {
      id: "flex",
      title: "Гибкие (TPU)",
      subtitle: "Эластичные ударопрочные детали",
      defaultItemId: "tpu-95a",
      featured: false,
      items: [
        {
          id: "tpu-95a",
          code: "TPU 95A",
          inStock: true,
          stockLabel: "В наличии",
          finish: "rubber",
          textureLabel: "Плотная прорезиненная",
          pricePerG: 25,
          heat: "до 80 °C",
          summary: "Самый универсальный гибкий пластик: стойкий к истиранию, ударам, маслам и бензину.",
          uses: "Прокладки, чехлы, бамперы, ножки, втулки, защитные колпачки.",
          colors: [
            { name: "Чёрный", hex: "#1f2124" }
          ]
        },
        {
          id: "tpu-85a",
          code: "TPU 85A",
          inStock: false,
          stockLabel: "Под заказ",
          finish: "rubber",
          textureLabel: "Упругая прорезиненная",
          pricePerG: 26,
          heat: "до 80 °C",
          summary: "Упругий и износостойкий материал, держит форму и легко переносит многократные изгибы. Привозим под заказ.",
          uses: "Чехлы, ножки, ремешки, защитные накладки, пыльники.",
          colors: [
            { name: "Чёрный (под заказ)", hex: "#242629" },
            { name: "Серый (под заказ)", hex: "#686c73" },
            { name: "Белый (под заказ)", hex: "#e6e3db" }
          ]
        },
        {
          id: "tpu-75a",
          code: "TPU 75A",
          inStock: false,
          stockLabel: "Под заказ",
          finish: "rubber",
          textureLabel: "Мягкая прорезиненная",
          pricePerG: 28,
          heat: "до 80 °C",
          summary: "Самый мягкий и эластичный TPU: гасит вибрации и удары, не рвётся и не боится масел. Привозим под заказ.",
          uses: "Виброгасители, мягкие прокладки, уплотнители, амортизаторы.",
          colors: [
            { name: "Чёрный (под заказ)", hex: "#242629" },
            { name: "Серый (под заказ)", hex: "#686c73" },
            { name: "Белый (под заказ)", hex: "#e6e3db" }
          ]
        }
      ]
    },
    {
      id: "eng",
      title: "Инженерные",
      subtitle: "Для нагрузки, улицы и высокой температуры",
      defaultItemId: "abs",
      featured: false,
      items: [
        {
          id: "abs",
          code: "ABS",
          inStock: true,
          stockLabel: "В наличии",
          finish: "industrial",
          textureLabel: "Ровная полуматовая",
          pricePerG: 18,
          heat: "до 100 °C",
          summary: "Лёгкий, жёсткий и ударопрочный пластик «как заводской корпус», держит нагрев, легко шлифуется и клеится.",
          uses: "Насадки на технику, детали в салон авто, корпуса инструмента, ремкомплекты.",
          colors: [
            { name: "Белый (40100)", hex: "#f4f4f0" }
          ]
        },
        {
          id: "asa",
          code: "ASA",
          inStock: false,
          stockLabel: "Под заказ",
          finish: "matte",
          textureLabel: "Благородная матовая",
          pricePerG: 22,
          heat: "до 100 °C",
          summary: "Улучшенный аналог ABS: не боится солнца (УФ), дождя, снега и мороза, сохраняет цвет на улице. Под заказ.",
          uses: "Наружные детали авто, крепления камер и датчиков, уличные таблички, заглушки.",
          colors: [
            { name: "Чёрный (под заказ)", hex: "#1f2124" },
            { name: "Графит (под заказ)", hex: "#3d4045" },
            { name: "Белый (под заказ)", hex: "#e9e7e0" }
          ]
        },
        {
          id: "petg-cf",
          code: "PETG-CF / PLA-CF",
          inStock: false,
          stockLabel: "Под заказ",
          finish: "carbon",
          textureLabel: "Карбон, глубокий мат",
          pricePerG: 28,
          heat: "до 85 °C",
          summary: "Композит с углеволокном: повышенная жёсткость, минимальная усадка, слои почти не заметны. Под заказ.",
          uses: "Премиум-корпуса гаджетов, крепления камер и вело, авто-аксессуары, рамы.",
          colors: [
            { name: "Чёрный карбон (под заказ)", hex: "#232529" },
            { name: "Графит карбон (под заказ)", hex: "#43464c" }
          ]
        },
        {
          id: "pa-cf",
          code: "PA-CF / PC",
          inStock: false,
          stockLabel: "Под заказ",
          finish: "carbon",
          textureLabel: "Технический карбон",
          pricePerG: 48,
          heat: "до 135 °C",
          summary: "Максимальная прочность, износостойкость на трение и высокая термостойкость — замена металлу. Под заказ.",
          uses: "Шестерни, подкапотные детали авто, силовые кронштейны, промышленная оснастка.",
          colors: [
            { name: "Чёрный (под заказ)", hex: "#1c1e22" },
            { name: "Антрацит (под заказ)", hex: "#36383d" }
          ]
        }
      ]
    }
  ]
};
