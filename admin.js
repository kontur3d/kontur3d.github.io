(function () {
  const cfg = window.SHOP_CONFIG || {};
  const OWNER = cfg.GITHUB_OWNER || "";
  const REPO = cfg.GITHUB_REPO || "";
  const BRANCH = cfg.GITHUB_BRANCH || "main";
  const STORAGE_KEY = "kontur3d_github_token";
  const LEGACY_STORAGE_KEY = "layer3d_github_token";
  const DEFAULT_CATEGORIES = ["Шары", "Подвески", "Фигурки", "Наборы", "Декор"];

  if (cfg.SHOP_NAME) {
    document.title = `Админ-панель — ${cfg.SHOP_NAME}`;
    document.querySelectorAll("[data-shop-name]").forEach((el) => {
      el.textContent = cfg.SHOP_NAME;
    });
  }
  const repoLabel = document.getElementById("repoNameLabel");
  if (repoLabel && OWNER && REPO) repoLabel.textContent = `${OWNER}/${REPO}`;

  const authSection = document.getElementById("authSection");
  const dashboardSection = document.getElementById("dashboardSection");
  const logoutBtn = document.getElementById("logoutBtn");

  let githubToken = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY) || "";
  if (githubToken && !localStorage.getItem(STORAGE_KEY)) {
    localStorage.setItem(STORAGE_KEY, githubToken);
  }
  let productsCache = [];
  let productsFileSha = null;
  let categoriesCache = [...DEFAULT_CATEGORIES];
  let categoriesFileSha = null;
  let colorsCache = [];
  let colorsFileSha = null;
  let adminCatFilter = "Все";

  // Unified ordered gallery state in product form
  // Each item: { type: "existing", url } | { type: "pending", file, previewUrl }
  let galleryItems = [];
  let dragFromIdx = null;
  let pendingDeleteId = null;
  let pendingDeleteCatIdx = null;
  let pendingDeleteColorIdx = null;
  let previewMode = "card";
  let previewPhotoIdx = 0;

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showAlert(el, type, text) {
    if (!el) return;
    el.className = `alert show alert-${type}`;
    el.textContent = text;
  }

  function hideAlert(el) {
    if (!el) return;
    el.className = "alert";
    el.textContent = "";
  }

  function resolveRawImage(url) {
    if (!url) return "";
    return url.startsWith("./")
      ? `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${url.slice(2)}`
      : url;
  }

  function formatDimensions(p) {
    const x = Number(p.dim_x);
    const y = Number(p.dim_y);
    const z = Number(p.dim_z);
    if (x > 0 && y > 0 && z > 0) return `${x} × ${y} × ${z} мм`;
    return p.dimensions || "";
  }

  function sanitizeModelUrl(raw) {
    const url = String(raw || "").trim();
    if (!url) return "";
    return /^https?:\/\/\S+$/i.test(url) ? url : "";
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function base64ToUtf8(b64) {
    const clean = String(b64 || "").replace(/\n/g, "");
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  async function ghRequest(path, options = {}) {
    const resp = await fetch(`https://api.github.com${path}`, {
      cache: "no-store",
      ...options,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${githubToken}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.headers || {})
      }
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.message || `GitHub API HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  async function fetchRepoJson(filePath) {
    const file = await ghRequest(`/repos/${OWNER}/${REPO}/contents/${filePath}?ref=${encodeURIComponent(BRANCH)}&t=${Date.now()}`);
    return {
      sha: file.sha,
      data: JSON.parse(base64ToUtf8(file.content))
    };
  }

  function isShaConflictError(err) {
    const msg = String(err?.message || "");
    return err?.status === 409 || (err?.status === 422 && /sha|does not match/i.test(msg));
  }

  async function verifyToken(token) {
    githubToken = token;
    const repo = await ghRequest(`/repos/${OWNER}/${REPO}`);
    if (repo.permissions && repo.permissions.push === false) {
      throw new Error("У этого токена нет прав на запись (нужно Contents: Read and write).");
    }
    return repo;
  }

  // =========================================================
  // TAB NAVIGATION (Stats / Products / Categories / Colors)
  // =========================================================
  function switchTab(tabName) {
    const valid = ["stats", "products", "categories", "colors"];
    const titles = {
      stats: "Статистика",
      products: "Товары",
      categories: "Категории",
      colors: "Цвета пластика"
    };
    const target = valid.includes(tabName) ? tabName : "stats";

    document.querySelectorAll("[data-admin-tab]").forEach((btn) => {
      const active = btn.dataset.adminTab === target;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });

    valid.forEach((name) => {
      const el = document.getElementById(`view-${name}`);
      if (el) el.classList.toggle("active", name === target);
    });

    const topbarTitle = document.getElementById("topbarTitle");
    if (topbarTitle) topbarTitle.textContent = titles[target] || "Админ-панель";

    try {
      window.history.replaceState({}, "", `#${target}`);
    } catch (_) {}
  }

  document.querySelectorAll("[data-admin-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.adminTab));
  });

  document.querySelectorAll("[data-jump-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchTab(btn.dataset.jumpTab);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  // =========================================================
  // STATS / OVERVIEW RENDERING
  // =========================================================
  function updateCountersAndStats() {
    const total = productsCache.length;
    const noPhoto = productsCache.filter((p) => {
      const hasArr = Array.isArray(p.images) && p.images.length > 0;
      return !hasArr && !p.image_url;
    }).length;

    const prices = productsCache.map((p) => Number(p.price) || 0).filter((n) => n > 0);
    const avgPrice = prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : 0;
    const minPrice = prices.length ? Math.min(...prices) : 0;
    const maxPrice = prices.length ? Math.max(...prices) : 0;
    const cur = cfg.CURRENCY || "₽";

    document.getElementById("tabCountProducts").textContent = total;
    document.getElementById("tabCountCategories").textContent = categoriesCache.length;
    document.getElementById("tabCountColors").textContent = colorsCache.length;

    document.getElementById("statTotalProducts").textContent = total;
    document.getElementById("statAvgPrice").textContent = `${avgPrice.toLocaleString("ru-RU")} ${cur}`;
    document.getElementById("statPriceRange").textContent = prices.length
      ? `От ${minPrice.toLocaleString("ru-RU")} до ${maxPrice.toLocaleString("ru-RU")} ${cur}`
      : "Нет цен";
    document.getElementById("statCatsColors").textContent = `${categoriesCache.length} / ${colorsCache.length}`;
    document.getElementById("statNoPhoto").textContent = noPhoto;
    document.getElementById("statNoPhotoSub").textContent = noPhoto === 0
      ? "У всех товаров загружены фото"
      : "Загрузите фото в разделе «Товары»";

    // Category bars (single accent on the leading category)
    const barsEl = document.getElementById("statCategoryBars");
    if (!barsEl) return;

    const counts = new Map();
    categoriesCache.forEach((c) => counts.set(c, 0));
    productsCache.forEach((p) => {
      const c = p.category || "Без категории";
      counts.set(c, (counts.get(c) || 0) + 1);
    });

    const entries = Array.from(counts.entries());
    const maxCount = Math.max(1, ...entries.map(([, n]) => n));
    let topMarked = false;

    barsEl.innerHTML = entries
      .map(([cat, count]) => {
        const pct = Math.round((count / maxCount) * 100);
        const isTop = !topMarked && count > 0 && count === maxCount;
        if (isTop) topMarked = true;
        return `
          <div class="cat-bar-row">
            <div class="cat-bar-head">
              <span>${escapeHtml(cat)}</span>
              <span class="cat-bar-count">${count} шт.</span>
            </div>
            <div class="cat-bar-track">
              <div class="cat-bar-fill ${isTop ? "is-top" : ""}" style="width: ${pct}%;"></div>
            </div>
          </div>
        `;
      })
      .join("");
  }


  // =========================================================
  // CATEGORIES MANAGEMENT (categories.json)
  // =========================================================
  async function loadCategories() {
    try {
      const { sha, data } = await fetchRepoJson("categories.json");
      categoriesFileSha = sha;
      categoriesCache = Array.isArray(data) && data.length
        ? data.map((c) => String(c || "").trim()).filter(Boolean)
        : [...DEFAULT_CATEGORIES];
    } catch (err) {
      if (err.status === 404 || String(err.message).includes("Not Found") || String(err.message).includes("404")) {
        categoriesFileSha = null;
        categoriesCache = [...DEFAULT_CATEGORIES];
      }
    }
    syncCategorySelects();
    renderCategoriesList();
    updateCountersAndStats();
  }

  async function saveCategoriesToGitHub(nextCats, commitMsg, transformOnRetry = null) {
    const putCats = async (list, sha) => {
      const body = {
        message: commitMsg,
        content: utf8ToBase64(JSON.stringify(list, null, 2) + "\n"),
        branch: BRANCH
      };
      if (sha) body.sha = sha;
      return ghRequest(`/repos/${OWNER}/${REPO}/contents/categories.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
    };

    let targetList = nextCats;
    let result;
    try {
      result = await putCats(targetList, categoriesFileSha);
    } catch (err) {
      if (!isShaConflictError(err)) throw err;
      const fresh = await fetchRepoJson("categories.json");
      categoriesFileSha = fresh.sha;
      const freshList = Array.isArray(fresh.data) ? fresh.data.map((c) => String(c || "").trim()).filter(Boolean) : [];
      targetList = typeof transformOnRetry === "function" ? transformOnRetry(freshList) : nextCats;
      result = await putCats(targetList, categoriesFileSha);
    }

    categoriesFileSha = result.content?.sha || categoriesFileSha;
    categoriesCache = targetList;
    pendingDeleteCatIdx = null;
    syncCategorySelects();
    renderCategoriesList();
    renderTable();
    updateCountersAndStats();
  }

  function syncCategorySelects() {
    const prodSelect = document.getElementById("prodCategory");
    if (prodSelect) {
      const prev = prodSelect.value;
      prodSelect.innerHTML = categoriesCache
        .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
        .join("");
      if (categoriesCache.includes(prev)) prodSelect.value = prev;
    }

    const filterSelect = document.getElementById("adminCatFilter");
    if (filterSelect) {
      filterSelect.innerHTML = `<option value="Все">Все категории</option>` +
        categoriesCache.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
      filterSelect.value = categoriesCache.includes(adminCatFilter) ? adminCatFilter : "Все";
      adminCatFilter = filterSelect.value;
    }
  }

  function renderCategoriesList() {
    const listEl = document.getElementById("categoriesList");
    if (!listEl) return;

    if (!categoriesCache.length) {
      listEl.innerHTML = `<div style="font-size: 13px; color: var(--admin-text-muted);">Категорий пока нет. Добавьте первую выше.</div>`;
      return;
    }

    const upIcon = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`;
    const downIcon = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;

    listEl.innerHTML = categoriesCache
      .map((cat, idx) => {
        const count = productsCache.filter((p) => p.category === cat).length;
        return `
          <div class="category-row">
            <div class="category-row-left">
              <span class="category-name">${escapeHtml(cat)}</span>
              <span class="tag tag-admin tabular">${count} шт.</span>
            </div>
            <div class="category-row-actions">
              ${pendingDeleteCatIdx === idx
                ? `
                  <button type="button" class="btn btn-danger btn-xs" data-cat-confirm-del="${idx}">Точно?</button>
                  <button type="button" class="btn btn-admin-secondary btn-xs" data-cat-cancel-del="1">Нет</button>
                `
                : `
                  <button type="button" class="btn btn-admin-secondary btn-icon" data-cat-up="${idx}" ${idx === 0 ? "disabled" : ""} aria-label="Выше" title="Выше">${upIcon}</button>
                  <button type="button" class="btn btn-admin-secondary btn-icon" data-cat-down="${idx}" ${idx === categoriesCache.length - 1 ? "disabled" : ""} aria-label="Ниже" title="Ниже">${downIcon}</button>
                  <button type="button" class="btn btn-danger btn-xs" data-cat-del="${idx}">Удалить</button>
                `
              }
            </div>
          </div>
        `;
      })
      .join("");
  }


  document.getElementById("categoryForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("newCategoryName");
    const alertEl = document.getElementById("categoryFormAlert");
    const btn = document.getElementById("addCategoryBtn");
    const name = input.value.trim();
    if (!name) return;

    hideAlert(alertEl);
    if (categoriesCache.some((c) => c.toLowerCase() === name.toLowerCase())) {
      showAlert(alertEl, "error", `Категория «${name}» уже существует.`);
      return;
    }

    btn.disabled = true;
    btn.textContent = "Сохраняем...";
    try {
      const addCat = (list) => (list.some((c) => c.toLowerCase() === name.toLowerCase()) ? list : [...list, name]);
      await saveCategoriesToGitHub(addCat(categoriesCache), `Add category: ${name}`, addCat);
      input.value = "";
      showAlert(alertEl, "success", `Категория «${name}» добавлена. Появится на сайте через минуту.`);
    } catch (err) {
      showAlert(alertEl, "error", "Ошибка: " + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "Добавить";
    }
  });

  document.getElementById("categoriesList")?.addEventListener("click", async (e) => {
    const alertEl = document.getElementById("categoryFormAlert");
    hideAlert(alertEl);

    const upBtn = e.target.closest("[data-cat-up]");
    if (upBtn) {
      const idx = Number(upBtn.dataset.catUp);
      if (idx <= 0) return;
      const next = [...categoriesCache];
      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
      try {
        await saveCategoriesToGitHub(next, "Reorder categories");
      } catch (err) {
        showAlert(alertEl, "error", "Ошибка: " + err.message);
      }
      return;
    }

    const downBtn = e.target.closest("[data-cat-down]");
    if (downBtn) {
      const idx = Number(downBtn.dataset.catDown);
      if (idx >= categoriesCache.length - 1) return;
      const next = [...categoriesCache];
      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
      try {
        await saveCategoriesToGitHub(next, "Reorder categories");
      } catch (err) {
        showAlert(alertEl, "error", "Ошибка: " + err.message);
      }
      return;
    }

    const cancelDelBtn = e.target.closest("[data-cat-cancel-del]");
    if (cancelDelBtn) {
      pendingDeleteCatIdx = null;
      renderCategoriesList();
      return;
    }

    const delBtn = e.target.closest("[data-cat-del]");
    if (delBtn) {
      const idx = Number(delBtn.dataset.catDel);
      const name = categoriesCache[idx];
      if (!name) return;
      pendingDeleteCatIdx = idx;
      renderCategoriesList();
      const usedCount = productsCache.filter((p) => p.category === name).length;
      if (usedCount > 0) {
        showAlert(alertEl, "error", `В категории «${name}» сейчас ${usedCount} шт. — товары останутся в каталоге. Нажмите «Точно?», чтобы удалить.`);
      }
      return;
    }

    const confirmDelBtn = e.target.closest("[data-cat-confirm-del]");
    if (confirmDelBtn) {
      const idx = Number(confirmDelBtn.dataset.catConfirmDel);
      const name = categoriesCache[idx];
      if (!name) {
        pendingDeleteCatIdx = null;
        renderCategoriesList();
        return;
      }

      confirmDelBtn.disabled = true;
      confirmDelBtn.textContent = "Удаляем...";
      try {
        const removeCat = (list) => list.filter((c) => c !== name);
        await saveCategoriesToGitHub(removeCat(categoriesCache), `Remove category: ${name}`, removeCat);
        showAlert(alertEl, "success", `Категория «${name}» удалена.`);
      } catch (err) {
        console.error(err);
        pendingDeleteCatIdx = null;
        renderCategoriesList();
        showAlert(alertEl, "error", "Ошибка удаления: " + (err.message || err));
      }
    }
  });

  // =========================================================
  // PRODUCTS MANAGEMENT (products.json + images/)
  // =========================================================
  function compressImageToBase64(file, maxSide = 1400, quality = 0.85) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Не удалось прочитать файл фото."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Неподдерживаемый формат изображения."));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxSide || height > maxSide) {
            if (width >= height) {
              height = Math.round((height * maxSide) / width);
              width = maxSide;
            } else {
              width = Math.round((width * maxSide) / height);
              height = maxSide;
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL("image/jpeg", quality);
          resolve(dataUrl.split(",")[1]);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function uploadImageToGitHub(file) {
    const base64Content = await compressImageToBase64(file);
    const filePath = `images/item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`;
    await ghRequest(`/repos/${OWNER}/${REPO}/contents/${filePath}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `Upload product image ${filePath}`,
        content: base64Content,
        branch: BRANCH
      })
    });
    return `./${filePath}`;
  }

  function clearGalleryItems() {
    galleryItems.forEach((item) => {
      if (item.type === "pending" && item.previewUrl) {
        URL.revokeObjectURL(item.previewUrl);
      }
    });
    galleryItems = [];
  }

  function moveGalleryItem(fromIdx, toIdx) {
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= galleryItems.length ||
      toIdx >= galleryItems.length
    ) {
      return;
    }
    const [moved] = galleryItems.splice(fromIdx, 1);
    galleryItems.splice(toIdx, 0, moved);
    renderMultiPreview();
  }

  function renderMultiPreview() {
    const grid = document.getElementById("multiPreviewGrid");
    if (!grid) return;

    const total = galleryItems.length;
    grid.innerHTML = galleryItems
      .map((item, idx) => {
        const src = item.type === "existing" ? resolveRawImage(item.url) : item.previewUrl;
        const alt = item.type === "existing" ? `Фото ${idx + 1}` : `Новое фото ${idx + 1}`;
        const isFirst = idx === 0;
        const isLast = idx === total - 1;
        return `
          <div class="multi-preview-item" draggable="true" data-gallery-idx="${idx}" title="Перетащите, чтобы изменить порядок">
            <img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" draggable="false" />
            ${isFirst ? `<span class="multi-preview-main-badge">Главное</span>` : ""}
            <button type="button" class="multi-preview-remove" data-rm-idx="${idx}" title="Удалить фото" aria-label="Удалить фото">&times;</button>
            ${total > 1 ? `
              <div class="multi-preview-controls">
                <button type="button" class="multi-preview-move" data-move-dir="-1" data-move-idx="${idx}" ${isFirst ? "disabled" : ""} title="Сдвинуть влево" aria-label="Сдвинуть влево">←</button>
                <button type="button" class="multi-preview-move" data-move-dir="1" data-move-idx="${idx}" ${isLast ? "disabled" : ""} title="Сдвинуть вправо" aria-label="Сдвинуть вправо">→</button>
              </div>
            ` : ""}
          </div>
        `;
      })
      .join("");
    renderAdminPreview();
  }

  // =========================================================
  // LIVE STOREFRONT PREVIEW (Card & Detail Modal)
  // =========================================================
  function getPreviewPlaceholder() {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
      <rect width="400" height="300" fill="#ede7db"/>
      <g transform="translate(200,150)" fill="none" stroke-linecap="round" stroke-linejoin="round">
        <polygon points="0,-42 36,-21 36,21 0,42 -36,21 -36,-21" stroke="#9e1f30" stroke-width="2" opacity="0.65"/>
        <polyline points="-36,-21 0,0 36,-21" stroke="#776e63" stroke-width="1.5" opacity="0.65"/>
        <line x1="0" y1="0" x2="0" y2="42" stroke="#776e63" stroke-width="1.5" opacity="0.65"/>
      </g>
    </svg>`;
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
  }

  function getFormDraftProduct() {
    const title = (document.getElementById("prodTitle")?.value || "").trim() || "Название товара";
    const category = document.getElementById("prodCategory")?.value || categoriesCache[0] || "Декор";
    const dimX = Number(document.getElementById("prodDimX")?.value) || 0;
    const dimY = Number(document.getElementById("prodDimY")?.value) || 0;
    const dimZ = Number(document.getElementById("prodDimZ")?.value) || 0;
    const weightG = Math.max(0, Math.round(Number(document.getElementById("prodWeightG")?.value) || 0));
    const printTimeH = Math.max(0, Number(document.getElementById("prodPrintTimeH")?.value) || 0);
    const extraMarkup = Math.max(0, Math.round(Number(document.getElementById("prodExtraMarkup")?.value) || 0));
    const priceRaw = document.getElementById("prodPrice")?.value;
    const pCfg = window.PRICING_CONFIG;
    const formulaCalc = pCfg ? pCfg.calculateFormulaLine({ weight_g: weightG, print_time_h: printTimeH, extra_markup: extraMarkup }, "PLA", 1) : null;
    const price = formulaCalc
      ? formulaCalc.total
      : (priceRaw !== "" && priceRaw !== undefined ? (Number(priceRaw) || 0) : 690);
    const description = (document.getElementById("prodDescription")?.value || "").trim()
      || "Здесь появится описание изделия, которое вы введёте в форме выше.";
    const photos = galleryItems.map((item) => (
      item.type === "existing" ? resolveRawImage(item.url) : item.previewUrl
    )).filter(Boolean);

    const dims = (dimX > 0 && dimY > 0 && dimZ > 0) ? `${dimX} × ${dimY} × ${dimZ} мм` : "";
    const weightTxt = weightG > 0
      ? (weightG >= 1000
        ? `${(weightG / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} кг`
        : `${weightG} г`)
      : "";

    return { title, price, category, dims, weightTxt, weightG, printTimeH, extraMarkup, description, photos };
  }

  function updateAdminFormulaCalc() {
    const box = document.getElementById("prodCalcBreakdown");
    const priceInput = document.getElementById("prodPrice");
    const pCfg = window.PRICING_CONFIG;
    if (!box || !pCfg) return;

    const weightG = Math.max(0, Math.round(Number(document.getElementById("prodWeightG")?.value) || 0));
    const printTimeH = Math.max(0, Number(document.getElementById("prodPrintTimeH")?.value) || 0);
    const extraMarkup = Math.max(0, Math.round(Number(document.getElementById("prodExtraMarkup")?.value) || 0));
    const cur = cfg.CURRENCY || "₽";

    const draft = { weight_g: weightG, print_time_h: printTimeH, extra_markup: extraMarkup };
    const pla = pCfg.calculateFormulaLine(draft, "PLA", 1);

    if (!pla) {
      box.classList.add("is-empty");
      if (priceInput) priceInput.readOnly = false;
      box.innerHTML = "Укажите <strong>вес</strong> и <strong>время печати</strong>, чтобы цена на сайте рассчитывалась автоматически по формуле. Без них используется фиксированная цена.";
      return;
    }

    box.classList.remove("is-empty");
    if (priceInput) {
      priceInput.value = pla.total;
      priceInput.readOnly = true;
    }

    const previewMats = [
      { key: "petg", label: "PETG" },
      { key: "abs", label: "ABS" },
      { key: "asa", label: "ASA" },
      { key: "tpu", label: "TPU" },
      { key: "cf", label: "CF" },
      { key: "pc", label: "PC" }
    ];

    box.innerHTML = `
      <div class="admin-calc-row">
        <span>Себестоимость (PLA)</span>
        <span>${pla.cost.toLocaleString("ru-RU")} ${escapeHtml(cur)}</span>
      </div>
      <div class="admin-calc-row">
        <span>Наценка ×${pla.markup}${pla.extraTotal > 0 ? ` + доп. ${pla.extraTotal.toLocaleString("ru-RU")} ${escapeHtml(cur)}` : ""}</span>
        <span>+${pla.profit.toLocaleString("ru-RU")} ${escapeHtml(cur)}</span>
      </div>
      <div class="admin-calc-row admin-calc-total">
        <span>Цена на витрине (от)</span>
        <strong>${pla.total.toLocaleString("ru-RU")} ${escapeHtml(cur)}</strong>
      </div>
      <div class="admin-calc-materials">
        ${previewMats.map((m) => {
          const calc = pCfg.calculateFormulaLine(draft, m.key, 1);
          return `
            <div class="admin-calc-pill">
              <span>${escapeHtml(m.label)}</span>
              <strong>${calc ? calc.total.toLocaleString("ru-RU") : "—"} ${escapeHtml(cur)}</strong>
            </div>
          `;
        }).join("")}
      </div>
    `;
  }

  function renderAdminPreview() {
    const stage = document.getElementById("adminProductPreviewStage");
    if (!stage) return;

    const draft = getFormDraftProduct();
    const cur = cfg.CURRENCY || "₽";
    const priceLabel = `от ${draft.price.toLocaleString("ru-RU")} ${cur}`;
    const photos = draft.photos.length ? draft.photos : [getPreviewPlaceholder()];
    if (previewPhotoIdx >= photos.length) previewPhotoIdx = Math.max(0, photos.length - 1);
    const hasMultiple = photos.length > 1;

    if (previewMode === "card") {
      const metaParts = [draft.category, draft.dims, draft.weightTxt].filter(Boolean).join(" · ");
      stage.innerHTML = `
        <article class="product-card">
          <div class="product-media">
            <img src="${escapeHtml(photos[0])}" alt="${escapeHtml(draft.title)}" />
            ${hasMultiple ? `<span class="photo-count-badge">+${photos.length - 1}</span>` : ""}
          </div>
          <div class="product-body">
            <div class="product-meta">${escapeHtml(metaParts)}</div>
            <h3 class="product-title">${escapeHtml(draft.title)}</h3>
            <p class="product-desc">${escapeHtml(draft.description)}</p>
            <div class="product-footer">
              <div class="product-price">${escapeHtml(priceLabel)}</div>
              <div class="product-card-actions">
                <button type="button" class="btn-card-link" data-preview-switch-detail="1">Подробнее</button>
                <button type="button" class="btn btn-primary btn-xs" tabindex="-1">В корзину</button>
              </div>
            </div>
          </div>
        </article>
      `;
      return;
    }

    stage.innerHTML = `
      <div class="modal-panel modal-panel-wide detail-modal-panel">
        <button type="button" class="modal-close detail-modal-close" aria-hidden="true" tabindex="-1">
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
        </button>
        <div class="detail-grid">
          <div class="detail-gallery">
            <div class="detail-main-photo-wrap">
              <img src="${escapeHtml(photos[previewPhotoIdx])}" alt="${escapeHtml(draft.title)}" style="cursor: default;" />
              <span class="gallery-zoom-btn" style="cursor: default; pointer-events: none;" aria-hidden="true">
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="11" cy="11" r="7" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  <line x1="11" y1="8" x2="11" y2="14" />
                  <line x1="8" y1="11" x2="14" y2="11" />
                </svg>
              </span>
              ${hasMultiple ? `
                <button type="button" class="gallery-nav gallery-prev" data-prev-step="-1" aria-label="Предыдущее фото">
                  <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
                </button>
                <button type="button" class="gallery-nav gallery-next" data-prev-step="1" aria-label="Следующее фото">
                  <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                </button>
                <span class="gallery-counter">${previewPhotoIdx + 1} / ${photos.length}</span>
              ` : ""}
            </div>
            ${hasMultiple ? `
              <div class="detail-thumbs">
                ${photos.map((url, idx) => `
                  <button type="button" class="detail-thumb-btn ${idx === previewPhotoIdx ? "active" : ""}" data-prev-thumb="${idx}" aria-label="Показать фото ${idx + 1}">
                    <img src="${escapeHtml(url)}" alt="Фото ${idx + 1}" />
                  </button>
                `).join("")}
              </div>
            ` : ""}
          </div>

          <div class="detail-info">
            <div class="detail-info-top">
              <div class="detail-badges">
                <span class="tag">${escapeHtml(draft.category)}</span>
              </div>
              <span class="detail-share-link" style="cursor: default; pointer-events: none;">
                <svg class="icon icon-16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                  <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                </svg>
                <span>Поделиться</span>
              </span>
            </div>

            <h3 class="heading-lg detail-title">${escapeHtml(draft.title)}</h3>
            <div class="detail-price">${escapeHtml(priceLabel)}</div>
            <p class="detail-desc">${escapeHtml(draft.description)}</p>

            <div class="detail-specs">
              <div class="spec-item">
                <span class="spec-label">Габариты</span>
                <span class="spec-value">${escapeHtml(draft.dims || "По запросу")}</span>
              </div>
              <div class="spec-item">
                <span class="spec-label">Вес</span>
                <span class="spec-value">${escapeHtml(draft.weightTxt || "По запросу")}</span>
              </div>
              <div class="spec-item">
                <span class="spec-label">Категория</span>
                <span class="spec-value">${escapeHtml(draft.category)}</span>
              </div>
            </div>

            <div class="detail-actions">
              <button type="button" class="btn btn-primary" tabindex="-1">В корзину</button>
              <button type="button" class="btn btn-outline-light" tabindex="-1">Заказать сразу</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function setPreviewMode(mode) {
    previewMode = mode === "detail" ? "detail" : "card";
    document.querySelectorAll("[data-preview-mode]").forEach((btn) => {
      const active = btn.dataset.previewMode === previewMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    renderAdminPreview();
  }

  document.querySelectorAll("[data-preview-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setPreviewMode(btn.dataset.previewMode));
  });

  document.getElementById("adminProductPreviewStage")?.addEventListener("click", (e) => {
    if (e.target.closest("[data-preview-switch-detail]")) {
      setPreviewMode("detail");
      return;
    }
    const stepBtn = e.target.closest("[data-prev-step]");
    if (stepBtn && galleryItems.length > 1) {
      const delta = Number(stepBtn.dataset.prevStep) || 0;
      previewPhotoIdx = (previewPhotoIdx + delta + galleryItems.length) % galleryItems.length;
      renderAdminPreview();
      return;
    }
    const thumbBtn = e.target.closest("[data-prev-thumb]");
    if (thumbBtn) {
      previewPhotoIdx = Number(thumbBtn.dataset.prevThumb) || 0;
      renderAdminPreview();
    }
  });

  ["prodTitle", "prodPrice", "prodCategory", "prodDimX", "prodDimY", "prodDimZ", "prodWeightG", "prodPrintTimeH", "prodExtraMarkup", "prodDescription"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const handler = () => {
      updateAdminFormulaCalc();
      renderAdminPreview();
    };
    el.addEventListener("input", handler);
    el.addEventListener("change", handler);
  });
  updateAdminFormulaCalc();
  renderAdminPreview();

  function addImageFilesToGallery(rawFiles) {
    const alertEl = document.getElementById("productFormAlert");
    const files = Array.from(rawFiles || []);
    if (!files.length) return;

    const imageFiles = files.filter((file) => (
      (file.type && file.type.startsWith("image/")) ||
      /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(file.name || "")
    ));

    if (!imageFiles.length) {
      showAlert(alertEl, "error", "Можно загружать только изображения (JPG, PNG, WebP).");
      return;
    }

    if (imageFiles.length < files.length) {
      showAlert(alertEl, "error", `Добавлено ${imageFiles.length} из ${files.length} файлов (пропущены не-изображения).`);
    } else {
      hideAlert(alertEl);
    }

    imageFiles.forEach((file) => {
      const previewUrl = URL.createObjectURL(file);
      galleryItems.push({ type: "pending", file, previewUrl });
    });
    renderMultiPreview();
  }

  function isExternalFileDrag(e) {
    if (dragFromIdx !== null) return false;
    const types = e.dataTransfer && e.dataTransfer.types;
    return Boolean(types && Array.from(types).includes("Files"));
  }

  const fileInput = document.getElementById("prodImage");
  fileInput?.addEventListener("change", () => {
    addImageFilesToGallery(fileInput.files);
    fileInput.value = "";
  });

  const uploadZone = document.getElementById("uploadZone");
  if (uploadZone) {
    let zoneDragDepth = 0;

    uploadZone.addEventListener("dragenter", (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      zoneDragDepth++;
      uploadZone.classList.add("is-drag-over");
    });

    uploadZone.addEventListener("dragover", (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      uploadZone.classList.add("is-drag-over");
    });

    uploadZone.addEventListener("dragleave", (e) => {
      if (!isExternalFileDrag(e)) return;
      zoneDragDepth = Math.max(0, zoneDragDepth - 1);
      if (zoneDragDepth === 0) {
        uploadZone.classList.remove("is-drag-over");
      }
    });

    uploadZone.addEventListener("drop", (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      zoneDragDepth = 0;
      uploadZone.classList.remove("is-drag-over");
      addImageFilesToGallery(e.dataTransfer?.files);
    });
  }

  // Prevent browser from opening dropped image files outside the dropzone
  document.addEventListener("dragover", (e) => {
    if (!isExternalFileDrag(e)) return;
    if (document.getElementById("view-products")?.classList.contains("active")) {
      e.preventDefault();
    }
  });
  document.addEventListener("drop", (e) => {
    if (!isExternalFileDrag(e)) return;
    if (document.getElementById("view-products")?.classList.contains("active")) {
      e.preventDefault();
      uploadZone?.classList.remove("is-drag-over");
      if (e.dataTransfer?.files?.length) {
        addImageFilesToGallery(e.dataTransfer.files);
      }
    }
  });

  const multiGrid = document.getElementById("multiPreviewGrid");
  multiGrid?.addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-rm-idx]");
    if (rmBtn) {
      const idx = Number(rmBtn.dataset.rmIdx);
      const removed = galleryItems[idx];
      if (removed && removed.type === "pending" && removed.previewUrl) {
        URL.revokeObjectURL(removed.previewUrl);
      }
      galleryItems.splice(idx, 1);
      renderMultiPreview();
      return;
    }

    const moveBtn = e.target.closest("[data-move-idx]");
    if (moveBtn && !moveBtn.disabled) {
      const idx = Number(moveBtn.dataset.moveIdx);
      const dir = Number(moveBtn.dataset.moveDir);
      moveGalleryItem(idx, idx + dir);
    }
  });

  multiGrid?.addEventListener("dragstart", (e) => {
    const card = e.target.closest("[data-gallery-idx]");
    if (!card) return;
    if (e.target.closest("button")) {
      e.preventDefault();
      return;
    }
    dragFromIdx = Number(card.dataset.galleryIdx);
    card.classList.add("is-dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", String(dragFromIdx));
    }
  });

  multiGrid?.addEventListener("dragover", (e) => {
    const card = e.target.closest("[data-gallery-idx]");
    if (!card || dragFromIdx === null) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const overIdx = Number(card.dataset.galleryIdx);
    if (overIdx !== dragFromIdx) {
      card.classList.add("is-drag-over");
    }
  });

  multiGrid?.addEventListener("dragleave", (e) => {
    const card = e.target.closest("[data-gallery-idx]");
    if (card && !card.contains(e.relatedTarget)) {
      card.classList.remove("is-drag-over");
    }
  });

  multiGrid?.addEventListener("drop", (e) => {
    const card = e.target.closest("[data-gallery-idx]");
    if (!card || dragFromIdx === null) return;
    e.preventDefault();
    card.classList.remove("is-drag-over");
    const toIdx = Number(card.dataset.galleryIdx);
    const fromIdx = dragFromIdx;
    dragFromIdx = null;
    moveGalleryItem(fromIdx, toIdx);
  });

  multiGrid?.addEventListener("dragend", () => {
    dragFromIdx = null;
    multiGrid.querySelectorAll(".is-dragging, .is-drag-over").forEach((el) => {
      el.classList.remove("is-dragging", "is-drag-over");
    });
  });

  async function loadProducts() {
    const tbody = document.getElementById("productsTableBody");
    tbody.innerHTML = `<tr><td colspan="5" style="color: var(--admin-text-muted);">Загрузка</td></tr>`;
    try {
      const { sha, data } = await fetchRepoJson("products.json");
      productsFileSha = sha;
      productsCache = Array.isArray(data) ? data : [];
    } catch (err) {
      if (err.status === 404 || String(err.message).includes("Not Found") || String(err.message).includes("404")) {
        productsFileSha = null;
        productsCache = [];
      } else {
        tbody.innerHTML = `<tr><td colspan="5" style="color: #b91c1c;">Ошибка загрузки: ${escapeHtml(err.message)}</td></tr>`;
        return;
      }
    }
    pendingDeleteId = null;
    renderTable();
    renderCategoriesList();
    updateCountersAndStats();
  }

  async function saveProductsToGitHub(nextList, commitMessage, transformOnRetry = null) {
    const putList = async (list, sha) => {
      const body = {
        message: commitMessage,
        content: utf8ToBase64(JSON.stringify(list, null, 2) + "\n"),
        branch: BRANCH
      };
      if (sha) body.sha = sha;
      return ghRequest(`/repos/${OWNER}/${REPO}/contents/products.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
    };

    let targetList = nextList;
    let result;
    try {
      result = await putList(targetList, productsFileSha);
    } catch (err) {
      if (!isShaConflictError(err)) throw err;
      // File changed on GitHub since load — fetch fresh SHA (and list) and retry once
      const fresh = await fetchRepoJson("products.json");
      productsFileSha = fresh.sha;
      const freshList = Array.isArray(fresh.data) ? fresh.data : [];
      targetList = typeof transformOnRetry === "function" ? transformOnRetry(freshList) : nextList;
      result = await putList(targetList, productsFileSha);
    }

    productsFileSha = result.content?.sha || productsFileSha;
    productsCache = targetList;
    pendingDeleteId = null;
    renderTable();
    renderCategoriesList();
    updateCountersAndStats();
  }

  function renderTable() {
    const tbody = document.getElementById("productsTableBody");
    if (!tbody) return;

    const filtered = adminCatFilter === "Все"
      ? productsCache
      : productsCache.filter((p) => p.category === adminCatFilter);

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="5" style="color: var(--admin-text-muted);">В этой категории пока нет товаров.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((p) => {
        const firstImg = (Array.isArray(p.images) && p.images[0]) || p.image_url || "";
        const previewSrc = resolveRawImage(firstImg);
        const dims = formatDimensions(p);
        const weightTxt = Number(p.weight_g) > 0 ? `${Number(p.weight_g)} г` : "";
        const timeTxt = Number(p.print_time_h) > 0 ? `${Number(p.print_time_h)} ч` : "";
        const subline = [dims, weightTxt, timeTxt].filter(Boolean).join(" · ");
        const pCfg = window.PRICING_CONFIG;
        const displayPrice = pCfg ? pCfg.getBaseUnitPrice(p) : (Number(p.price) || 0);

        const catOptions = categoriesCache.includes(p.category)
          ? categoriesCache
          : [p.category || "Без категории", ...categoriesCache];

        const safeModelUrl = sanitizeModelUrl(p.model_url);

        return `
          <tr>
            <td>
              ${previewSrc ? `<img src="${escapeHtml(previewSrc)}" class="table-thumb" alt="" />` : `<div class="table-thumb"></div>`}
            </td>
            <td>
              <div style="font-weight: 500;">${escapeHtml(p.title)}</div>
              ${subline || safeModelUrl
                ? `<div style="font-size: 12px; color: var(--admin-text-muted);" class="tabular">${escapeHtml(subline)}${subline && safeModelUrl ? " · " : ""}${safeModelUrl ? `<a href="${escapeHtml(safeModelUrl)}" target="_blank" rel="noopener noreferrer" style="color: var(--admin-text-secondary); text-decoration: underline;">Модель ↗</a>` : ""}</div>`
                : ""
              }
            </td>
            <td>
              <select class="inline-cat-select" data-quick-cat="${escapeHtml(p.id)}" aria-label="Категория товара">
                ${catOptions.map((c) => `<option value="${escapeHtml(c)}" ${c === p.category ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
              </select>
            </td>
            <td class="col-num" style="font-weight: 500;">${pCfg && pCfg.hasFormulaInputs(p) ? "от " : ""}${displayPrice.toLocaleString("ru-RU")} ${cfg.CURRENCY || "₽"}</td>
            <td class="col-num">
              <div style="display: inline-flex; gap: 6px;">
                ${String(pendingDeleteId) === String(p.id)
                  ? `
                    <button type="button" class="btn btn-danger btn-xs" data-confirm-delete-id="${escapeHtml(p.id)}">Точно?</button>
                    <button type="button" class="btn btn-admin-secondary btn-xs" data-cancel-delete="1">Нет</button>
                  `
                  : `
                    <button type="button" class="btn btn-admin-secondary btn-xs" data-edit-id="${escapeHtml(p.id)}">Изм.</button>
                    <button type="button" class="btn btn-danger btn-xs" data-delete-id="${escapeHtml(p.id)}">Удалить</button>
                  `
                }
              </div>
            </td>
          </tr>
        `;
      })
      .join("");
  }


  document.getElementById("adminCatFilter")?.addEventListener("change", (e) => {
    adminCatFilter = e.target.value;
    pendingDeleteId = null;
    renderTable();
  });

  // 1-click inline category change in the Products table
  document.getElementById("productsTableBody")?.addEventListener("change", async (e) => {
    const sel = e.target.closest("[data-quick-cat]");
    if (!sel) return;
    const id = sel.dataset.quickCat;
    const newCat = sel.value;
    const tableAlert = document.getElementById("tableAlert");
    hideAlert(tableAlert);

    sel.disabled = true;
    try {
      const applyCat = (list) => list.map((p) => (String(p.id) === String(id) ? { ...p, category: newCat } : p));
      await saveProductsToGitHub(applyCat(productsCache), `Move product ${id} to category: ${newCat}`, applyCat);
      showAlert(tableAlert, "success", `Категория изменена на «${newCat}».`);
    } catch (err) {
      showAlert(tableAlert, "error", "Не удалось сменить категорию: " + err.message);
      renderTable();
    } finally {
      sel.disabled = false;
    }
  });

  function exportProductsCsv() {
    const headers = ["ID", "Название", "Цена (PLA)", "Категория", "X (мм)", "Y (мм)", "Z (мм)", "Габариты", "Вес (г)", "Время (ч)", "Доп. наценка (₽)", "Ссылка на модель", "Описание"];
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = productsCache.map((p) => [
      p.id,
      p.title,
      window.PRICING_CONFIG ? window.PRICING_CONFIG.getBaseUnitPrice(p) : p.price,
      p.category,
      p.dim_x || "",
      p.dim_y || "",
      p.dim_z || "",
      formatDimensions(p),
      p.weight_g || "",
      p.print_time_h || "",
      p.extra_markup || "",
      p.model_url || "",
      p.description
    ].map(esc).join(";"));

    const csv = "\uFEFF" + [headers.map(esc).join(";"), ...rows].join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `catalog-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function resetProductForm() {
    document.getElementById("productForm").reset();
    document.getElementById("prodId").value = "";
    document.getElementById("productFormTitle").textContent = "Добавить товар";
    document.getElementById("saveProductBtn").textContent = "Добавить товар";
    document.getElementById("cancelEditBtn").style.display = "none";
    clearGalleryItems();
    updateAdminFormulaCalc();
    renderMultiPreview();
    hideAlert(document.getElementById("productFormAlert"));
  }

  document.getElementById("cancelEditBtn")?.addEventListener("click", resetProductForm);
  document.getElementById("exportCsvBtn")?.addEventListener("click", exportProductsCsv);
  document.getElementById("exportCsvBtnStats")?.addEventListener("click", exportProductsCsv);

  document.getElementById("productForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertEl = document.getElementById("productFormAlert");
    const saveBtn = document.getElementById("saveProductBtn");
    hideAlert(alertEl);

    const editId = document.getElementById("prodId").value;
    saveBtn.disabled = true;
    saveBtn.textContent = "Сохраняем в GitHub...";

    try {
      const finalImages = [];
      for (const entry of galleryItems) {
        if (entry.type === "existing") {
          finalImages.push(entry.url);
        } else {
          const uploadedPath = await uploadImageToGitHub(entry.file);
          finalImages.push(uploadedPath);
        }
      }
      const dimX = Number(document.getElementById("prodDimX").value) || 0;
      const dimY = Number(document.getElementById("prodDimY").value) || 0;
      const dimZ = Number(document.getElementById("prodDimZ").value) || 0;
      const dimsText = (dimX > 0 && dimY > 0 && dimZ > 0) ? `${dimX} × ${dimY} × ${dimZ} мм` : "";

      const weightG = Math.max(0, Math.round(Number(document.getElementById("prodWeightG").value) || 0));
      const printTimeH = Math.max(0, Number(document.getElementById("prodPrintTimeH").value) || 0);
      const extraMarkup = Math.max(0, Math.round(Number(document.getElementById("prodExtraMarkup").value) || 0));
      const pCfg = window.PRICING_CONFIG;
      const calcPrice = pCfg ? pCfg.calculateFormulaLine({ weight_g: weightG, print_time_h: printTimeH, extra_markup: extraMarkup }, "PLA", 1) : null;

      const modelUrl = sanitizeModelUrl(document.getElementById("prodModelUrl").value);

      const item = {
        id: editId || `item-${Date.now()}`,
        title: document.getElementById("prodTitle").value.trim(),
        price: calcPrice ? calcPrice.total : (Number(document.getElementById("prodPrice").value) || 0),
        category: document.getElementById("prodCategory").value || categoriesCache[0] || "Декор",
        dim_x: dimX,
        dim_y: dimY,
        dim_z: dimZ,
        dimensions: dimsText,
        weight_g: weightG,
        print_time_h: printTimeH,
        extra_markup: extraMarkup,
        model_url: modelUrl,
        description: document.getElementById("prodDescription").value.trim(),
        image_url: finalImages[0] || "",
        images: finalImages
      };

      const applySave = (list) => (editId
        ? list.map((p) => (String(p.id) === String(editId) ? item : p))
        : [item, ...list]);

      await saveProductsToGitHub(
        applySave(productsCache),
        editId ? `Update product: ${item.title}` : `Add product: ${item.title}`,
        applySave
      );

      resetProductForm();
      showAlert(alertEl, "success", "Сохранено в GitHub. Витрина обновится через минуту.");
    } catch (err) {
      console.error(err);
      showAlert(alertEl, "error", "Ошибка сохранения: " + (err.message || err));
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = document.getElementById("prodId").value ? "Сохранить изменения" : "Добавить товар";
    }
  });

  document.getElementById("productsTableBody")?.addEventListener("click", async (e) => {
    const editBtn = e.target.closest("[data-edit-id]");
    if (editBtn) {
      const item = productsCache.find((p) => String(p.id) === String(editBtn.dataset.editId));
      if (!item) return;

      document.getElementById("prodId").value = item.id;
      document.getElementById("prodTitle").value = item.title || "";
      document.getElementById("prodPrice").value = item.price || 0;
      const catSel = document.getElementById("prodCategory");
      if (item.category && !categoriesCache.includes(item.category)) {
        catSel.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(item.category)}">${escapeHtml(item.category)}</option>`);
      }
      catSel.value = item.category || categoriesCache[0] || "Декор";
      document.getElementById("prodDimX").value = item.dim_x || "";
      document.getElementById("prodDimY").value = item.dim_y || "";
      document.getElementById("prodDimZ").value = item.dim_z || "";
      document.getElementById("prodWeightG").value = item.weight_g || "";
      document.getElementById("prodPrintTimeH").value = item.print_time_h || "";
      document.getElementById("prodExtraMarkup").value = item.extra_markup || "";
      document.getElementById("prodModelUrl").value = item.model_url || "";
      document.getElementById("prodDescription").value = item.description || "";

      clearGalleryItems();
      const loadedUrls = Array.isArray(item.images) && item.images.length
        ? item.images
        : (item.image_url ? [item.image_url] : []);
      galleryItems = loadedUrls.map((url) => ({ type: "existing", url }));
      updateAdminFormulaCalc();
      renderMultiPreview();

      document.getElementById("productFormTitle").textContent = "Редактировать товар";
      document.getElementById("saveProductBtn").textContent = "Сохранить изменения";
      document.getElementById("cancelEditBtn").style.display = "inline-flex";
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    const cancelDelBtn = e.target.closest("[data-cancel-delete]");
    if (cancelDelBtn) {
      pendingDeleteId = null;
      renderTable();
      return;
    }

    const delBtn = e.target.closest("[data-delete-id]");
    if (delBtn) {
      pendingDeleteId = delBtn.dataset.deleteId;
      renderTable();
      return;
    }

    const confirmDelBtn = e.target.closest("[data-confirm-delete-id]");
    if (confirmDelBtn) {
      const targetId = confirmDelBtn.dataset.confirmDeleteId;
      const item = productsCache.find((p) => String(p.id) === String(targetId));
      if (!item) {
        pendingDeleteId = null;
        renderTable();
        return;
      }

      const tableAlert = document.getElementById("tableAlert");
      hideAlert(tableAlert);
      confirmDelBtn.disabled = true;
      confirmDelBtn.textContent = "Удаляем...";

      try {
        const removeItem = (list) => list.filter((p) => String(p.id) !== String(item.id));
        await saveProductsToGitHub(removeItem(productsCache), `Delete product: ${item.title}`, removeItem);
        if (String(document.getElementById("prodId").value) === String(item.id)) {
          resetProductForm();
        }
        showAlert(tableAlert, "success", `Товар «${item.title}» удалён. Витрина обновится через минуту.`);
      } catch (err) {
        console.error(err);
        pendingDeleteId = null;
        renderTable();
        showAlert(tableAlert, "error", "Ошибка удаления: " + (err.message || err));
      }
    }
  });

  // =========================================================
  // FILAMENT COLORS MANAGEMENT (colors.json)
  // =========================================================
  async function loadColors() {
    const listEl = document.getElementById("adminColorsList");
    if (listEl) listEl.innerHTML = `<span style="font-size: 13px; color: var(--admin-text-muted);">Загрузка</span>`;
    try {
      const { sha, data } = await fetchRepoJson("colors.json");
      colorsFileSha = sha;
      colorsCache = Array.isArray(data) ? data : [];
    } catch (err) {
      if (err.status === 404 || String(err.message).includes("Not Found") || String(err.message).includes("404")) {
        colorsFileSha = null;
        colorsCache = Array.isArray(cfg.FILAMENT_COLORS) ? [...cfg.FILAMENT_COLORS] : [];
      } else if (listEl) {
        listEl.innerHTML = `<span style="font-size: 13px; color: #b91c1c;">Ошибка загрузки цветов: ${escapeHtml(err.message)}</span>`;
        return;
      }
    }
    renderColorsList();
    updateCountersAndStats();
  }

  async function saveColorsToGitHub(nextColors, commitMsg, transformOnRetry = null) {
    const putColors = async (list, sha) => {
      const body = {
        message: commitMsg,
        content: utf8ToBase64(JSON.stringify(list, null, 2) + "\n"),
        branch: BRANCH
      };
      if (sha) body.sha = sha;
      return ghRequest(`/repos/${OWNER}/${REPO}/contents/colors.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
    };

    let targetList = nextColors;
    let result;
    try {
      result = await putColors(targetList, colorsFileSha);
    } catch (err) {
      if (!isShaConflictError(err)) throw err;
      const fresh = await fetchRepoJson("colors.json");
      colorsFileSha = fresh.sha;
      const freshList = Array.isArray(fresh.data) ? fresh.data : [];
      targetList = typeof transformOnRetry === "function" ? transformOnRetry(freshList) : nextColors;
      result = await putColors(targetList, colorsFileSha);
    }

    colorsFileSha = result.content?.sha || colorsFileSha;
    colorsCache = targetList;
    pendingDeleteColorIdx = null;
    renderColorsList();
    updateCountersAndStats();
  }

  function renderColorsList() {
    const listEl = document.getElementById("adminColorsList");
    if (!listEl) return;

    if (!colorsCache.length) {
      listEl.innerHTML = `<span style="font-size: 13px; color: var(--admin-text-muted);">Цветов пока нет. Добавьте первый выше.</span>`;
      return;
    }

    listEl.innerHTML = colorsCache
      .map((c, idx) => `
        <span class="color-swatch" style="cursor: default; padding-right: 6px;">
          <span class="color-swatch-dot" style="background:${escapeHtml(c.hex)}"></span>
          <span>${escapeHtml(c.name)}</span>
          ${pendingDeleteColorIdx === idx
            ? `
              <button type="button" data-confirm-del-color="${idx}" class="btn btn-danger btn-xs" style="margin-left: 4px; padding: 1px 6px;">Точно?</button>
              <button type="button" data-cancel-del-color="1" class="btn btn-admin-secondary btn-xs" style="padding: 1px 6px;">Нет</button>
            `
            : `
              <button type="button" data-del-color="${idx}" aria-label="Удалить цвет" title="Удалить цвет" style="border: none; background: transparent; color: var(--admin-text-muted); cursor: pointer; font-size: 15px; line-height: 1; padding: 0 2px; display: inline-flex; align-items: center;">&times;</button>
            `
          }
        </span>
      `)
      .join("");
  }


  document.getElementById("colorForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nameInput = document.getElementById("newColorName");
    const hexInput = document.getElementById("newColorHex");
    const alertEl = document.getElementById("colorFormAlert");
    const btn = document.getElementById("addColorBtn");

    const name = nameInput.value.trim();
    const hex = hexInput.value || "#b5122b";
    if (!name) return;

    hideAlert(alertEl);
    btn.disabled = true;
    btn.textContent = "Сохраняем...";
    try {
      const addColor = (list) => [...list, { name, hex }];
      await saveColorsToGitHub(addColor(colorsCache), `Add filament color: ${name}`, addColor);
      nameInput.value = "";
      showAlert(alertEl, "success", `Цвет «${name}» добавлен. Появится на сайте через минуту.`);
    } catch (err) {
      showAlert(alertEl, "error", "Ошибка сохранения цвета: " + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "Добавить";
    }
  });

  document.getElementById("adminColorsList")?.addEventListener("click", async (e) => {
    const alertEl = document.getElementById("colorFormAlert");
    hideAlert(alertEl);

    const cancelBtn = e.target.closest("[data-cancel-del-color]");
    if (cancelBtn) {
      pendingDeleteColorIdx = null;
      renderColorsList();
      return;
    }

    const delBtn = e.target.closest("[data-del-color]");
    if (delBtn) {
      const idx = Number(delBtn.dataset.delColor);
      if (!colorsCache[idx]) return;
      pendingDeleteColorIdx = idx;
      renderColorsList();
      return;
    }

    const confirmBtn = e.target.closest("[data-confirm-del-color]");
    if (confirmBtn) {
      const idx = Number(confirmBtn.dataset.confirmDelColor);
      const target = colorsCache[idx];
      if (!target) {
        pendingDeleteColorIdx = null;
        renderColorsList();
        return;
      }

      confirmBtn.disabled = true;
      confirmBtn.textContent = "...";
      try {
        const removeColor = (list) => list.filter((c) => !(c.name === target.name && c.hex === target.hex));
        await saveColorsToGitHub(removeColor(colorsCache), `Remove filament color: ${target.name}`, removeColor);
        showAlert(alertEl, "success", `Цвет «${target.name}» удалён.`);
      } catch (err) {
        console.error(err);
        pendingDeleteColorIdx = null;
        renderColorsList();
        showAlert(alertEl, "error", "Ошибка удаления цвета: " + (err.message || err));
      }
    }
  });

  // =========================================================
  // AUTH & INIT
  // =========================================================
  async function loadAllData() {
    await loadCategories();
    await Promise.all([loadProducts(), loadColors()]);
  }

  document.getElementById("refreshAllBtn")?.addEventListener("click", loadAllData);

  document.getElementById("loginForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = document.getElementById("tokenInput").value.trim();
    const alertEl = document.getElementById("loginAlert");
    const btn = document.getElementById("loginSubmit");
    hideAlert(alertEl);
    btn.disabled = true;
    btn.textContent = "Проверяем ключ...";

    try {
      await verifyToken(token);
      localStorage.setItem(STORAGE_KEY, token);
      showDashboard();
    } catch (err) {
      githubToken = "";
      showAlert(alertEl, "error", "Ключ не подошёл: " + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "Войти";
    }
  });

  logoutBtn?.addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    githubToken = "";
    authSection.style.display = "flex";
    dashboardSection.style.display = "none";
    document.getElementById("tokenInput").value = "";
  });

  function showDashboard() {
    authSection.style.display = "none";
    dashboardSection.style.display = "grid";
    const initialTab = (window.location.hash || "").replace(/^#/, "") || "stats";
    switchTab(initialTab);
    loadAllData();
  }

  if (githubToken) {
    verifyToken(githubToken)
      .then(() => showDashboard())
      .catch(() => {
        localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
        githubToken = "";
      });
  }
})();
