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
  let editingCatIdx = null;
  let managingCatIdx = null;
  let managingCatDraftIds = new Set();
  let managingCatSearch = "";
  let managingCatFilter = "all"; // "all" | "in" | "out"
  let selectedFormCats = [];
  let previewMode = "card";
  let previewPhotoIdx = 0;

  function getProductCategories(p) {
    if (!p) return [];
    const arr = Array.isArray(p.categories) ? p.categories : [];
    const cleaned = arr.map((c) => String(c || "").trim()).filter(Boolean);
    if (cleaned.length) return Array.from(new Set(cleaned));
    const single = String(p.category || "").trim();
    return single ? [single] : [];
  }

  function withProductCategories(p, nextCats) {
    const cleaned = Array.from(new Set((nextCats || []).map((c) => String(c || "").trim()).filter(Boolean)));
    return {
      ...p,
      category: cleaned[0] || "",
      categories: cleaned
    };
  }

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
    const valid = ["stats", "products", "categories", "colors", "map", "qr", "track"];
    const titles = {
      stats: "Статистика",
      products: "Товары",
      categories: "Категории",
      colors: "Цвета пластика",
      map: "Skykontur",
      qr: "QRkontur",
      track: "Trackkontur"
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
      const pCats = getProductCategories(p);
      if (!pCats.length) {
        counts.set("Без категории", (counts.get("Без категории") || 0) + 1);
      } else {
        pCats.forEach((c) => counts.set(c, (counts.get(c) || 0) + 1));
      }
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

  function renderFormCategoriesPicker() {
    const picker = document.getElementById("prodCategoriesPicker");
    if (!picker) return;

    const allOptions = Array.from(new Set([...categoriesCache, ...selectedFormCats].filter(Boolean)));
    if (!allOptions.length) {
      picker.innerHTML = `<span style="font-size: 12.5px; color: var(--admin-text-muted);">Сначала добавьте категории в разделе «Категории».</span>`;
      return;
    }

    picker.innerHTML = allOptions
      .map((c) => {
        const checked = selectedFormCats.includes(c);
        return `
          <label class="admin-cat-chip ${checked ? "is-selected" : ""}">
            <input type="checkbox" value="${escapeHtml(c)}" data-form-cat-check="1" ${checked ? "checked" : ""} />
            <span>${escapeHtml(c)}</span>
          </label>
        `;
      })
      .join("");
  }

  function syncCategorySelects() {
    if (!selectedFormCats.length && !document.getElementById("prodId")?.value && categoriesCache.length) {
      selectedFormCats = [categoriesCache[0]];
    }
    renderFormCategoriesPicker();

    const filterSelect = document.getElementById("adminCatFilter");
    if (filterSelect) {
      filterSelect.innerHTML = `<option value="Все">Все категории</option>` +
        categoriesCache.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
      filterSelect.value = categoriesCache.includes(adminCatFilter) ? adminCatFilter : "Все";
      adminCatFilter = filterSelect.value;
    }
  }

  document.getElementById("prodCategoriesPicker")?.addEventListener("change", (e) => {
    const chk = e.target.closest("[data-form-cat-check]");
    if (!chk) return;
    const val = chk.value;
    if (chk.checked) {
      if (!selectedFormCats.includes(val)) selectedFormCats.push(val);
    } else {
      selectedFormCats = selectedFormCats.filter((c) => c !== val);
    }
    renderFormCategoriesPicker();
    renderAdminPreview();
  });

  function loadManagingCatDraft(idx) {
    const catName = categoriesCache[idx];
    if (!catName) {
      managingCatDraftIds = new Set();
      return;
    }
    managingCatDraftIds = new Set(
      productsCache
        .filter((p) => getProductCategories(p).includes(catName))
        .map((p) => String(p.id))
    );
  }

  function ensureManagingCatSelected() {
    if (!categoriesCache.length) {
      managingCatIdx = null;
      managingCatDraftIds = new Set();
      return;
    }
    if (managingCatIdx === null || managingCatIdx < 0 || managingCatIdx >= categoriesCache.length) {
      managingCatIdx = 0;
      managingCatSearch = "";
      managingCatFilter = "all";
      loadManagingCatDraft(0);
    }
  }

  function countManagingCatDiff(catName) {
    let diff = 0;
    productsCache.forEach((p) => {
      const has = getProductCategories(p).includes(catName);
      const want = managingCatDraftIds.has(String(p.id));
      if (has !== want) diff++;
    });
    return diff;
  }

  function getFilteredProductsForCatEditor(catName) {
    const q = managingCatSearch.trim().toLowerCase();
    return productsCache.filter((p) => {
      const matchQ = !q || String(p.title || "").toLowerCase().includes(q);
      if (!matchQ) return false;
      const inDraft = managingCatDraftIds.has(String(p.id));
      if (managingCatFilter === "in") return inDraft;
      if (managingCatFilter === "out") return !inDraft;
      return true;
    });
  }

  function renderCategoryEditor() {
    const pane = document.getElementById("categoryEditorPane");
    if (!pane) return;

    ensureManagingCatSelected();
    if (managingCatIdx === null || !categoriesCache[managingCatIdx]) {
      pane.innerHTML = `<div style="font-size: 13px; color: var(--admin-text-muted);">Добавьте первую категорию слева, чтобы назначать товары.</div>`;
      return;
    }

    const catName = categoriesCache[managingCatIdx];
    const inCount = managingCatDraftIds.size;
    const totalCount = productsCache.length;
    const diffCount = countManagingCatDiff(catName);
    const filteredProds = getFilteredProductsForCatEditor(catName);

    pane.innerHTML = `
      <div class="cat-editor-head">
        <div>
          <h2 class="cat-editor-title">${escapeHtml(catName)}</h2>
          <p class="cat-editor-sub tabular" id="catEditorSub">В категории: ${inCount} из ${totalCount} товаров${diffCount ? ` · не сохранено: ${diffCount}` : ""}</p>
        </div>
        <div style="display: inline-flex; gap: 8px; flex-wrap: wrap;">
          <button type="button" class="btn btn-admin-secondary btn-xs" data-cat-select-all="1">Выбрать видимые</button>
          <button type="button" class="btn btn-admin-secondary btn-xs" data-cat-select-none="1">Снять видимые</button>
        </div>
      </div>

      <div class="cat-editor-toolbar">
        <input type="search" class="text-input cat-editor-search" data-cat-member-search="${managingCatIdx}" value="${escapeHtml(managingCatSearch)}" placeholder="Найти товар по названию..." aria-label="Поиск товара в категории" />
        <div class="cat-editor-filters" role="group" aria-label="Фильтр товаров">
          <button type="button" class="cat-editor-filter-btn ${managingCatFilter === "all" ? "active" : ""}" data-cat-filter="all">Все (${totalCount})</button>
          <button type="button" class="cat-editor-filter-btn ${managingCatFilter === "in" ? "active" : ""}" data-cat-filter="in">В категории (${inCount})</button>
          <button type="button" class="cat-editor-filter-btn ${managingCatFilter === "out" ? "active" : ""}" data-cat-filter="out">Не в категории (${Math.max(0, totalCount - inCount)})</button>
        </div>
      </div>

      <div class="cat-editor-grid">
        ${filteredProds.length
          ? filteredProds.map((p) => {
              const pid = String(p.id);
              const checked = managingCatDraftIds.has(pid);
              const firstImg = (Array.isArray(p.images) && p.images[0]) || p.image_url || "";
              const thumb = resolveRawImage(firstImg);
              const otherCats = getProductCategories(p).filter((c) => c !== catName);
              return `
                <label class="category-member-item ${checked ? "is-checked" : ""}">
                  <input type="checkbox" data-cat-member-chk="${managingCatIdx}" data-prod-id="${escapeHtml(pid)}" ${checked ? "checked" : ""} />
                  ${thumb ? `<img src="${escapeHtml(thumb)}" class="category-member-thumb" alt="" />` : `<div class="category-member-thumb"></div>`}
                  <span class="category-member-meta">
                    <span class="category-member-title">${escapeHtml(p.title)}</span>
                    ${otherCats.length ? `<span class="category-member-cats">также: ${escapeHtml(otherCats.join(", "))}</span>` : ""}
                  </span>
                </label>
              `;
            }).join("")
          : `<div style="font-size: 13px; color: var(--admin-text-muted); padding: 16px 0;">По выбранному фильтру товаров нет.</div>`
        }
      </div>

      <div class="cat-editor-foot">
        <span class="cat-editor-status" id="catEditorStatus">
          ${diffCount
            ? `Есть несохранённые изменения: <strong>${diffCount}</strong> шт.`
            : "Остальные категории у товаров сохраняются автоматически"}
        </span>
        <div style="display: inline-flex; gap: 8px;">
          <button type="button" class="btn btn-admin-secondary btn-sm" data-cat-members-reset="1" ${diffCount ? "" : "disabled"}>Сбросить</button>
          <button type="button" class="btn btn-primary btn-sm" data-cat-members-save="${managingCatIdx}" ${diffCount ? "" : "disabled"}>Сохранить состав</button>
        </div>
      </div>
    `;
  }

  function renderCategoriesList() {
    const listEl = document.getElementById("categoriesList");
    if (!listEl) return;

    if (!categoriesCache.length) {
      listEl.innerHTML = `<div style="font-size: 13px; color: var(--admin-text-muted);">Категорий пока нет. Добавьте первую выше.</div>`;
      renderCategoryEditor();
      return;
    }

    ensureManagingCatSelected();

    const upIcon = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`;
    const downIcon = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;

    listEl.innerHTML = categoriesCache
      .map((cat, idx) => {
        const count = productsCache.filter((p) => getProductCategories(p).includes(cat)).length;
        const isEditing = editingCatIdx === idx;
        const isActive = managingCatIdx === idx;

        let mainHtml = "";
        if (isEditing) {
          mainHtml = `
            <form class="category-rename-form" data-cat-rename-form="${idx}">
              <input type="text" class="text-input" data-cat-rename-input="${idx}" value="${escapeHtml(cat)}" maxlength="40" required aria-label="Новое название категории" />
              <button type="submit" class="btn btn-primary btn-xs">Сохранить</button>
              <button type="button" class="btn btn-admin-secondary btn-xs" data-cat-rename-cancel="1">Отмена</button>
            </form>
          `;
        } else {
          mainHtml = `
            <div class="category-row-left" data-cat-select="${idx}">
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
                  <button type="button" class="btn btn-admin-secondary btn-xs" data-cat-edit="${idx}">Изм.</button>
                  <button type="button" class="btn btn-admin-secondary btn-icon" data-cat-up="${idx}" ${idx === 0 ? "disabled" : ""} aria-label="Выше" title="Выше">${upIcon}</button>
                  <button type="button" class="btn btn-admin-secondary btn-icon" data-cat-down="${idx}" ${idx === categoriesCache.length - 1 ? "disabled" : ""} aria-label="Ниже" title="Ниже">${downIcon}</button>
                  <button type="button" class="btn btn-danger btn-xs" data-cat-del="${idx}">Удалить</button>
                `
              }
            </div>
          `;
        }

        return `
          <div class="category-row ${isActive ? "is-active" : ""}" data-cat-row="${idx}">
            <div class="category-row-main">${mainHtml}</div>
          </div>
        `;
      })
      .join("");

    renderCategoryEditor();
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

  document.getElementById("categoryEditorPane")?.addEventListener("input", (e) => {
    const searchEl = e.target.closest("[data-cat-member-search]");
    if (!searchEl) return;
    managingCatSearch = searchEl.value;
    const pos = searchEl.selectionStart || managingCatSearch.length;
    renderCategoryEditor();
    const freshInput = document.querySelector("#categoryEditorPane [data-cat-member-search]");
    if (freshInput) {
      freshInput.focus();
      try { freshInput.setSelectionRange(pos, pos); } catch {}
    }
  });

  document.getElementById("categoryEditorPane")?.addEventListener("change", (e) => {
    const chk = e.target.closest("[data-cat-member-chk]");
    if (!chk) return;
    const pid = String(chk.dataset.prodId || "");
    if (!pid) return;
    if (chk.checked) managingCatDraftIds.add(pid);
    else managingCatDraftIds.delete(pid);
    renderCategoryEditor();
  });

  document.getElementById("categoryEditorPane")?.addEventListener("click", async (e) => {
    const alertEl = document.getElementById("categoryFormAlert");
    const catName = managingCatIdx !== null ? categoriesCache[managingCatIdx] : null;
    if (!catName) return;

    const filterBtn = e.target.closest("[data-cat-filter]");
    if (filterBtn) {
      managingCatFilter = filterBtn.dataset.catFilter || "all";
      renderCategoryEditor();
      return;
    }

    if (e.target.closest("[data-cat-select-all]")) {
      getFilteredProductsForCatEditor(catName).forEach((p) => managingCatDraftIds.add(String(p.id)));
      renderCategoryEditor();
      return;
    }

    if (e.target.closest("[data-cat-select-none]")) {
      getFilteredProductsForCatEditor(catName).forEach((p) => managingCatDraftIds.delete(String(p.id)));
      renderCategoryEditor();
      return;
    }

    if (e.target.closest("[data-cat-members-reset]")) {
      loadManagingCatDraft(managingCatIdx);
      renderCategoryEditor();
      return;
    }

    const saveMembersBtn = e.target.closest("[data-cat-members-save]");
    if (saveMembersBtn) {
      hideAlert(alertEl);
      saveMembersBtn.disabled = true;
      saveMembersBtn.textContent = "Сохраняем...";
      try {
        const targetIds = new Set(managingCatDraftIds);
        const changedCount = countManagingCatDiff(catName);
        if (!changedCount) {
          renderCategoryEditor();
          return;
        }
        const applyMembership = (list) => list.map((p) => {
          const cats = getProductCategories(p);
          const has = cats.includes(catName);
          const want = targetIds.has(String(p.id));
          if (has === want) return p;
          const nextCats = want ? [...cats, catName] : cats.filter((c) => c !== catName);
          return withProductCategories(p, nextCats);
        });
        await saveProductsToGitHub(
          applyMembership(productsCache),
          `Update products in category: ${catName}`,
          applyMembership
        );
        loadManagingCatDraft(managingCatIdx);
        renderCategoriesList();
        showAlert(alertEl, "success", `Состав категории «${catName}» сохранён (товаров обновлено: ${changedCount}).`);
      } catch (err) {
        console.error(err);
        showAlert(alertEl, "error", "Ошибка сохранения состава: " + (err.message || err));
        saveMembersBtn.disabled = false;
        saveMembersBtn.textContent = "Сохранить состав";
      }
    }
  });

  document.getElementById("categoriesList")?.addEventListener("submit", async (e) => {
    const form = e.target.closest("[data-cat-rename-form]");
    if (!form) return;
    e.preventDefault();
    const alertEl = document.getElementById("categoryFormAlert");
    hideAlert(alertEl);

    const idx = Number(form.dataset.catRenameForm);
    const oldName = categoriesCache[idx];
    const input = form.querySelector(`[data-cat-rename-input="${idx}"]`);
    const newName = String(input?.value || "").trim();
    if (!oldName || !newName) return;

    if (newName === oldName) {
      editingCatIdx = null;
      renderCategoriesList();
      return;
    }

    if (categoriesCache.some((c, i) => i !== idx && c.toLowerCase() === newName.toLowerCase())) {
      showAlert(alertEl, "error", `Категория «${newName}» уже существует.`);
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Сохраняем...";
    }

    try {
      const renameInCats = (list) => list.map((c) => (c === oldName ? newName : c));
      await saveCategoriesToGitHub(renameInCats(categoriesCache), `Rename category: ${oldName} -> ${newName}`, renameInCats);

      // Propagate rename across all products using this category
      const affected = productsCache.filter((p) => getProductCategories(p).includes(oldName));
      if (affected.length) {
        const renameInProducts = (list) => list.map((p) => {
          const cats = getProductCategories(p);
          if (!cats.includes(oldName)) return p;
          return withProductCategories(p, cats.map((c) => (c === oldName ? newName : c)));
        });
        await saveProductsToGitHub(renameInProducts(productsCache), `Rename category in products: ${oldName} -> ${newName}`, renameInProducts);
      }

      if (adminCatFilter === oldName) adminCatFilter = newName;
      selectedFormCats = selectedFormCats.map((c) => (c === oldName ? newName : c));
      editingCatIdx = null;
      syncCategorySelects();
      renderCategoriesList();
      renderTable();
      showAlert(alertEl, "success", `Категория «${oldName}» переименована в «${newName}»${affected.length ? ` (обновлено товаров: ${affected.length})` : ""}.`);
    } catch (err) {
      console.error(err);
      showAlert(alertEl, "error", "Ошибка переименования: " + (err.message || err));
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Сохранить";
      }
    }
  });

  document.getElementById("categoriesList")?.addEventListener("click", async (e) => {
    const alertEl = document.getElementById("categoryFormAlert");
    hideAlert(alertEl);

    const renameCancelBtn = e.target.closest("[data-cat-rename-cancel]");
    if (renameCancelBtn) {
      editingCatIdx = null;
      renderCategoriesList();
      return;
    }

    const editBtn = e.target.closest("[data-cat-edit]");
    if (editBtn) {
      const idx = Number(editBtn.dataset.catEdit);
      editingCatIdx = idx;
      pendingDeleteCatIdx = null;
      renderCategoriesList();
      const inp = document.querySelector(`[data-cat-rename-input="${idx}"]`);
      if (inp) {
        inp.focus();
        inp.select();
      }
      return;
    }

    const rowSelect = e.target.closest("[data-cat-select]");
    if (rowSelect) {
      const idx = Number(rowSelect.dataset.catSelect);
      if (idx !== managingCatIdx) {
        managingCatIdx = idx;
        managingCatSearch = "";
        managingCatFilter = "all";
        loadManagingCatDraft(idx);
        renderCategoriesList();
      }
      return;
    }

    const upBtn = e.target.closest("[data-cat-up]");
    if (upBtn) {
      const idx = Number(upBtn.dataset.catUp);
      if (idx <= 0) return;
      editingCatIdx = null;
      const prevActiveName = managingCatIdx !== null ? categoriesCache[managingCatIdx] : null;
      const next = [...categoriesCache];
      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
      try {
        await saveCategoriesToGitHub(next, "Reorder categories");
        if (prevActiveName) managingCatIdx = categoriesCache.indexOf(prevActiveName);
        renderCategoriesList();
      } catch (err) {
        showAlert(alertEl, "error", "Ошибка: " + err.message);
      }
      return;
    }

    const downBtn = e.target.closest("[data-cat-down]");
    if (downBtn) {
      const idx = Number(downBtn.dataset.catDown);
      if (idx >= categoriesCache.length - 1) return;
      editingCatIdx = null;
      const prevActiveName = managingCatIdx !== null ? categoriesCache[managingCatIdx] : null;
      const next = [...categoriesCache];
      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
      try {
        await saveCategoriesToGitHub(next, "Reorder categories");
        if (prevActiveName) managingCatIdx = categoriesCache.indexOf(prevActiveName);
        renderCategoriesList();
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
      editingCatIdx = null;
      managingCatIdx = null;
      pendingDeleteCatIdx = idx;
      renderCategoriesList();
      const usedCount = productsCache.filter((p) => getProductCategories(p).includes(name)).length;
      if (usedCount > 0) {
        showAlert(alertEl, "error", `В категории «${name}» сейчас ${usedCount} шт. — категория будет снята с этих товаров, сами товары останутся в каталоге. Нажмите «Точно?», чтобы удалить.`);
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

        const affected = productsCache.filter((p) => getProductCategories(p).includes(name));
        if (affected.length) {
          const stripFromProducts = (list) => list.map((p) => {
            const cats = getProductCategories(p);
            if (!cats.includes(name)) return p;
            return withProductCategories(p, cats.filter((c) => c !== name));
          });
          await saveProductsToGitHub(stripFromProducts(productsCache), `Remove category ${name} from products`, stripFromProducts);
        }

        selectedFormCats = selectedFormCats.filter((c) => c !== name);
        syncCategorySelects();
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
    const category = selectedFormCats.length ? selectedFormCats.join(", ") : (categoriesCache[0] || "Декор");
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
                ${(selectedFormCats.length ? selectedFormCats : [categoriesCache[0] || "Декор"]).map((c) => `<span class="tag">${escapeHtml(c)}</span>`).join("")}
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

  ["prodTitle", "prodPrice", "prodDimX", "prodDimY", "prodDimZ", "prodWeightG", "prodPrintTimeH", "prodExtraMarkup", "prodDescription"].forEach((id) => {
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
    if (managingCatIdx !== null) loadManagingCatDraft(managingCatIdx);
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
    if (managingCatIdx !== null) loadManagingCatDraft(managingCatIdx);
    renderTable();
    renderCategoriesList();
    updateCountersAndStats();
  }

  function renderTable() {
    const tbody = document.getElementById("productsTableBody");
    if (!tbody) return;

    const filtered = adminCatFilter === "Все"
      ? productsCache
      : productsCache.filter((p) => getProductCategories(p).includes(adminCatFilter));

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

        const pCats = getProductCategories(p);
        const catBadges = pCats.length
          ? pCats.map((c) => `<span class="admin-table-cat-pill">${escapeHtml(c)}</span>`).join("")
          : `<span class="admin-table-cat-pill" style="opacity: 0.6;">Без категории</span>`;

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
              <div class="admin-table-cats" title="Нажмите «Изм.» чтобы поменять категории">
                ${catBadges}
              </div>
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

  function exportProductsCsv() {
    const headers = ["ID", "Название", "Цена (PLA)", "Категории", "X (мм)", "Y (мм)", "Z (мм)", "Габариты", "Вес (г)", "Время (ч)", "Доп. наценка (₽)", "Ссылка на модель", "Описание"];
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = productsCache.map((p) => [
      p.id,
      p.title,
      window.PRICING_CONFIG ? window.PRICING_CONFIG.getBaseUnitPrice(p) : p.price,
      getProductCategories(p).join(", "),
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
    selectedFormCats = categoriesCache.length ? [categoriesCache[0]] : [];
    renderFormCategoriesPicker();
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

      const chosenCats = selectedFormCats.length ? [...selectedFormCats] : [];
      const item = {
        id: editId || `item-${Date.now()}`,
        title: document.getElementById("prodTitle").value.trim(),
        price: calcPrice ? calcPrice.total : (Number(document.getElementById("prodPrice").value) || 0),
        category: chosenCats[0] || "",
        categories: chosenCats,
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
      selectedFormCats = getProductCategories(item);
      renderFormCategoriesPicker();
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


  // =========================================================
  // SMART FILAMENT PARSER (Ozon / WB / Bambu Lab raw titles)
  // =========================================================
  const BAMBU_SKU_MAP = {
    "40100": { color: "Белый", hex: "#f4f4f0" },
    "16103": { color: "Белый", hex: "#f5f5f2" },
    "10201": { color: "Бежевый", hex: "#d8c6a8" },
    "10100": { color: "Чёрный", hex: "#18181b" },
    "10101": { color: "Белый", hex: "#f4f4f2" },
    "11100": { color: "Чёрный матовый", hex: "#1a1a1e" },
    "11101": { color: "Белый матовый", hex: "#f0eee9" },
    "10600": { color: "Синий", hex: "#2563eb" },
    "10200": { color: "Красный", hex: "#b5122b" },
    "10500": { color: "Зелёный", hex: "#1d6b43" },
    "10102": { color: "Серый", hex: "#8a8f98" }
  };

  const COLOR_KEYWORDS = [
    { re: /синий\s+светл|светло[\s-]*син|голуб|sky\s*blue|light\s*blue/i, label: "Синий светлый", hex: "#6cb4ee" },
    { re: /mint\s*green|мятн/i, label: "Мятный", hex: "#98d8b8" },
    { re: /глубоко[\s-]*ч[её]рн|насыщенно[\s-]*ч[её]рн/i, label: "Глубокий чёрный", hex: "#18181b" },
    { re: /ч[её]рн|black/i, label: "Чёрный", hex: "#1c1d21" },
    { re: /бел(ый|ая|ое|ого)?|white/i, label: "Белый", hex: "#f4f4f2" },
    { re: /бежев|beige|слонов|ivory/i, label: "Бежевый", hex: "#d8c6a8" },
    { re: /сер(ый|ая|ого)?|gray|grey|графит/i, label: "Серый", hex: "#8a8f98" },
    { re: /фиолетов|purple|violet|лилов/i, label: "Фиолетовый", hex: "#9b72e6" },
    { re: /рубин|красн|red/i, label: "Красный", hex: "#b5122b" },
    { re: /борд|burgundy|maroon/i, label: "Бордовый", hex: "#6b0f1a" },
    { re: /хвойн|т[её]мно[\s-]*зел[её]н|forest\s*green/i, label: "Хвойный зелёный", hex: "#14532d" },
    { re: /зел[её]н|green/i, label: "Зелёный", hex: "#1d6b43" },
    { re: /син(ий|яя|его)?|blue/i, label: "Синий", hex: "#2563eb" },
    { re: /золот|gold/i, label: "Золотой", hex: "#d4a017" },
    { re: /серебр|silver/i, label: "Серебро", hex: "#bfc3cc" },
    { re: /медн|copper|бронз/i, label: "Медный", hex: "#b86b42" },
    { re: /оранжев|orange/i, label: "Оранжевый", hex: "#ea580c" },
    { re: /ж[её]лт|yellow/i, label: "Жёлтый", hex: "#eab308" },
    { re: /розов|pink|rose/i, label: "Розовый", hex: "#e18aaa" },
    { re: /коричнев|brown/i, label: "Коричневый", hex: "#7c4a2d" }
  ];

  function detectFilamentMaterial(raw) {
    const s = String(raw || "");
    if (/светящ|фосфоресц|glow/i.test(s)) return "PLA Glow";
    if (/pla[\s-]*silk|silk[\s-]*pla/i.test(s)) return "PLA Silk";
    if (/pla[\s-]*matte|matte[\s-]*pla|матов/i.test(s) && /pla|пла/i.test(s)) return "PLA Matte";
    if (/pla[\s-]*lite/i.test(s)) return "PLA Lite";
    if (/pla[\s-]*basic/i.test(s)) return "PLA Basic";
    if (/pla[\s-]*cf/i.test(s)) return "PLA-CF";
    if (/pla\+/i.test(s)) return "PLA+";
    if (/petg[\s-]*cf/i.test(s)) return "PETG-CF";
    if (/petg[\s-]*basic/i.test(s)) return "PETG Basic";
    if (/petg/i.test(s)) return "PETG";
    if (/tpu[\s-]*95a/i.test(s)) return "TPU 95A";
    if (/tpu[\s-]*85a/i.test(s)) return "TPU 85A";
    if (/tpu[\s-]*75a/i.test(s)) return "TPU 75A";
    if (/\btpu\b/i.test(s)) return "TPU";
    if (/pa[\s-]*cf|нейлон/i.test(s)) return "PA-CF";
    if (/\basa\b/i.test(s)) return "ASA";
    if (/\babs\b/i.test(s)) return "ABS";
    if (/\bpc\b|поликарбон/i.test(s)) return "PC";
    if (/\bpla\b|\bпла\b/i.test(s)) return "PLA";
    return "";
  }

  function parseFilamentLine(line) {
    const cleaned = String(line || "").replace(/^\s*\d+[\.\)\s-]+/, "").trim();
    if (!cleaned) return null;
    const material = detectFilamentMaterial(cleaned);
    const skuMatch = cleaned.match(/[#(\s](\d{5})[)\s]?/);
    const sku = skuMatch ? skuMatch[1] : "";
    let colorLabel = "";
    let hex = "#9e1f30";
    for (const kw of COLOR_KEYWORDS) {
      if (kw.re.test(cleaned)) {
        colorLabel = kw.label;
        hex = kw.hex;
        break;
      }
    }
    if (!colorLabel && sku && BAMBU_SKU_MAP[sku]) {
      colorLabel = BAMBU_SKU_MAP[sku].color;
      hex = BAMBU_SKU_MAP[sku].hex;
    }
    if (!colorLabel) colorLabel = "Уточнить цвет";
    const glowNote = material === "PLA Glow" && !/светится/i.test(colorLabel) ? " (светится)" : "";
    const skuNote = sku ? ` (${sku})` : "";
    const displayName = material
      ? `${material} · ${colorLabel}${glowNote}${skuNote}`
      : `${colorLabel}${glowNote}${skuNote}`;
    return {
      name: displayName,
      hex,
      material: material || undefined,
      sku: sku || undefined
    };
  }

  let parsedFilamentsDraft = [];

  function renderParsedFilamentsPreview() {
    const preview = document.getElementById("parsedFilamentsPreview");
    const applyBtn = document.getElementById("applyParsedFilamentsBtn");
    const countSpan = document.getElementById("parsedCountSpan");
    if (!preview || !applyBtn) return;

    if (!parsedFilamentsDraft.length) {
      preview.hidden = true;
      preview.innerHTML = "";
      applyBtn.hidden = true;
      return;
    }

    if (countSpan) countSpan.textContent = String(parsedFilamentsDraft.length);
    applyBtn.hidden = false;
    preview.hidden = false;
    preview.innerHTML = parsedFilamentsDraft.map((item, i) => `
      <span class="color-swatch" style="cursor:default;padding-right:6px;">
        <span class="color-swatch-dot" style="background:${escapeHtml(item.hex)}"></span>
        <span>${escapeHtml(item.name)}</span>
        <button type="button" data-rm-parsed="${i}" aria-label="Убрать" style="border:none;background:transparent;color:var(--admin-text-muted);cursor:pointer;font-size:15px;line-height:1;padding:0 2px;">&times;</button>
      </span>
    `).join("");

    // If single line, mirror right into manual inputs for quick tweaking
    if (parsedFilamentsDraft.length === 1) {
      const only = parsedFilamentsDraft[0];
      const hexEl = document.getElementById("newColorHex");
      const matEl = document.getElementById("newColorMaterial");
      const nameEl = document.getElementById("newColorName");
      if (hexEl) hexEl.value = only.hex;
      if (matEl) matEl.value = only.material || "";
      if (nameEl) nameEl.value = only.name;
    }
  }

  function runSmartFilamentParse() {
    const input = document.getElementById("smartFilamentInput");
    const lines = String(input?.value || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const seen = new Set();
    parsedFilamentsDraft = [];
    for (const line of lines) {
      const item = parseFilamentLine(line);
      if (!item) continue;
      const key = item.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      parsedFilamentsDraft.push(item);
    }
    renderParsedFilamentsPreview();
  }

  document.getElementById("parseFilamentBtn")?.addEventListener("click", runSmartFilamentParse);
  document.getElementById("smartFilamentInput")?.addEventListener("paste", () => {
    setTimeout(runSmartFilamentParse, 20);
  });
  document.getElementById("parsedFilamentsPreview")?.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-rm-parsed]");
    if (!rm) return;
    parsedFilamentsDraft.splice(Number(rm.dataset.rmParsed), 1);
    renderParsedFilamentsPreview();
  });
  document.getElementById("applyParsedFilamentsBtn")?.addEventListener("click", async () => {
    const alertEl = document.getElementById("colorFormAlert");
    const btn = document.getElementById("applyParsedFilamentsBtn");
    if (!parsedFilamentsDraft.length) return;
    hideAlert(alertEl);
    btn.disabled = true;
    try {
      const itemsToAdd = parsedFilamentsDraft.map((it) => {
        const clean = { name: it.name, hex: it.hex };
        if (it.material) clean.material = it.material;
        if (it.sku) clean.sku = it.sku;
        return clean;
      });
      const mergeList = (list) => {
        const existing = new Set(list.map((c) => String(c.name || "").toLowerCase()));
        const added = itemsToAdd.filter((it) => !existing.has(it.name.toLowerCase()));
        return [...list, ...added];
      };
      await saveColorsToGitHub(mergeList(colorsCache), `Batch add filament colors (${itemsToAdd.length})`, mergeList);
      parsedFilamentsDraft = [];
      const inp = document.getElementById("smartFilamentInput");
      if (inp) inp.value = "";
      renderParsedFilamentsPreview();
      showAlert(alertEl, "success", `Добавлено позиций: ${itemsToAdd.length}. Палитра обновится на сайте через минуту.`);
    } catch (err) {
      showAlert(alertEl, "error", "Ошибка сохранения: " + (err.message || err));
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("colorForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nameInput = document.getElementById("newColorName");
    const matInput = document.getElementById("newColorMaterial");
    const hexInput = document.getElementById("newColorHex");
    const alertEl = document.getElementById("colorFormAlert");
    const btn = document.getElementById("addColorBtn");

    let rawName = nameInput.value.trim();
    let material = String(matInput?.value || "").trim();
    let hex = hexInput.value || "#b5122b";
    if (!rawName) return;

    // If user pasted a full marketplace title directly into the single-line name input, auto-parse it!
    if (!material && rawName.length > 26 && /катушк|филамент|1[.,]75\s*мм|bambu|sunlu|esun|kingroon|polymaker|elegoo/i.test(rawName)) {
      const parsed = parseFilamentLine(rawName);
      if (parsed) {
        rawName = parsed.name;
        material = parsed.material || "";
        hex = parsed.hex;
      }
    }
    const name = material && !rawName.toLowerCase().includes(material.toLowerCase())
      ? `${material} · ${rawName}`
      : rawName;

    hideAlert(alertEl);
    btn.disabled = true;
    btn.textContent = "Сохраняем...";
    try {
      const entry = material ? { name, hex, material } : { name, hex };
      const addColor = (list) => [...list, entry];
      await saveColorsToGitHub(addColor(colorsCache), `Add filament color: ${name}`, addColor);
      nameInput.value = "";
      if (matInput) matInput.value = "";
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
  // 3D MAP BUILDER PRICES — 2 PANELS (map-config.json)
  // Panel 1: model sizes & base price (for smallest km preset)
  // Panel 2: coverage steps & common step multiplier (default 1.5)
  // =========================================================
  const DEFAULT_MAP_CFG = {
    tool_name: "Skykontur",
    default_city: "Новосибирск",
    default_lat: 55.0302,
    default_lon: 82.9204,
    default_area_km: 1,
    area_multiplier: 1.12,
    area_presets_km: [0.5, 1, 1.5, 2, 3],
    warn_area_km: 2,
    summary_note: "Точную стоимость (с учётом рельефа и доставки) уточним после обработки заявки.",
    color_schemes: [
      { id: "white", label: "Белый (Б)", desc: "Монохромный архитектурный рельеф", dots: ["#f4f4f2"], extra: 0 },
      { id: "bw", label: "Чёрно-белый (Ч/Б)", desc: "Тёмная основа + белые здания", dots: ["#18181b", "#f4f4f2"], extra: 100 },
      { id: "color4", label: "Цветная (4 цвета)", desc: "Вода синяя, зелень, дороги и дома Ч/Б", dots: ["#2563eb", "#1d6b43", "#18181b", "#f4f4f2"], extra: 250 }
    ],
    frame_sizes: [
      { label: "12×12 см", cm: 12, price: 890 },
      { label: "15×15 см", cm: 15, price: 1290 },
      { label: "20×20 см", cm: 20, price: 1990 },
      { label: "25×25 см", cm: 25, price: 2790 }
    ],
    prices_matrix: {}
  };
  let mapConfigCache = { ...DEFAULT_MAP_CFG, frame_sizes: DEFAULT_MAP_CFG.frame_sizes.map((s) => ({ ...s })) };
  let mapConfigSha = null;
  let mapPriceState = {
    multiplier: 1.12,
    presets: [0.5, 1, 1.5, 2, 3],
    sizes: DEFAULT_MAP_CFG.frame_sizes.map((s) => ({ ...s }))
  };

  function kmKey(km) {
    return String(Number(km));
  }

  function formatKmHeader(km) {
    const n = Number(km);
    if (n < 1) return `${Math.round(n * 1000)} м`;
    return `${n.toLocaleString("ru-RU", { maximumFractionDigits: 2 })} км`;
  }

  function calcStepPrices(basePrice, presets, multiplier) {
    const out = {};
    const k = Math.max(0.1, Number(multiplier) || 1.5);
    let cur = Math.max(0, Math.round(Number(basePrice) || 0));
    presets.forEach((km, idx) => {
      if (idx > 0) cur = Math.round(cur * k);
      out[kmKey(km)] = cur;
    });
    return out;
  }

  function syncPriceStateFromCache() {
    const presets = Array.isArray(mapConfigCache.area_presets_km) && mapConfigCache.area_presets_km.length
      ? mapConfigCache.area_presets_km.map(Number).filter((n) => Number.isFinite(n) && n > 0)
      : [0.5, 1, 1.5, 2, 3];
    const uniquePresets = [...new Set(presets.map((n) => Number(n.toFixed(3))))].sort((a, b) => a - b);
    const mult = Number(mapConfigCache.area_multiplier);
    const safeMult = Number.isFinite(mult) && mult >= 1 ? mult : 1.5;
    const sizes = Array.isArray(mapConfigCache.frame_sizes) && mapConfigCache.frame_sizes.length
      ? mapConfigCache.frame_sizes.map((s) => ({
          label: String(s.label || "").trim(),
          cm: Math.max(1, Math.round(Number(s.cm) || 15)),
          price: Math.max(0, Math.round(Number(s.price) || 0))
        }))
      : DEFAULT_MAP_CFG.frame_sizes.map((s) => ({ ...s }));

    mapPriceState = { multiplier: safeMult, presets: uniquePresets, sizes };
  }

  function renderMapSizeRows() {
    const list = document.getElementById("mapFrameSizesList");
    if (!list) return;
    const { sizes, presets } = mapPriceState;
    const firstLabel = formatKmHeader(presets[0] ?? 0.5);
    const lbl1 = document.getElementById("mapFirstPresetLabel");
    const lbl2 = document.getElementById("mapFirstPresetLabelCol");
    if (lbl1) lbl1.textContent = firstLabel;
    if (lbl2) lbl2.textContent = firstLabel;

    list.innerHTML = sizes
      .map((s, idx) => `
        <div class="map-cfg-size-row" data-map-size-row="${idx}">
          <input type="text" class="text-input" data-ms-field="label" value="${escapeHtml(s.label)}" placeholder="15×15 см" aria-label="Название размера" />
          <input type="number" class="text-input tabular" data-ms-field="cm" min="1" step="1" value="${escapeHtml(s.cm)}" placeholder="15" aria-label="Сторона в см" />
          <input type="number" class="text-input tabular" data-ms-field="price" min="0" step="10" value="${escapeHtml(s.price)}" placeholder="1490" aria-label="Базовая цена, ₽" />
          <button type="button" class="btn btn-danger btn-xs" data-ms-rm="${idx}" ${sizes.length <= 1 ? "disabled" : ""} aria-label="Удалить размер">&times;</button>
        </div>
      `)
      .join("");
  }

  function renderMapCoveragePanel() {
    const { presets, multiplier, sizes } = mapPriceState;
    const multInput = document.getElementById("mapAreaMultiplier");
    if (multInput && document.activeElement !== multInput) {
      multInput.value = String(multiplier);
    }

    const formulaHint = document.getElementById("mapMultFormulaHint");
    if (formulaHint) {
      const kStr = multiplier.toLocaleString("ru-RU", { maximumFractionDigits: 3 });
      if (presets.length >= 3) {
        formulaHint.textContent = `${formatKmHeader(presets[0])} = цена размера · ${formatKmHeader(presets[1])} = ${formatKmHeader(presets[0])} × ${kStr} · ${formatKmHeader(presets[2])} = ${formatKmHeader(presets[1])} × ${kStr} · …`;
      } else if (presets.length === 2) {
        formulaHint.textContent = `${formatKmHeader(presets[0])} = цена размера · ${formatKmHeader(presets[1])} = ${formatKmHeader(presets[0])} × ${kStr}`;
      } else {
        formulaHint.textContent = `${formatKmHeader(presets[0] ?? 0.5)} = цена размера`;
      }
    }

    const chips = document.getElementById("mapKmChips");
    if (chips) {
      chips.innerHTML = presets.map((km, idx) => {
        const factor = Math.pow(multiplier, idx);
        const factorStr = factor === 1 ? "×1" : `×${factor.toLocaleString("ru-RU", { maximumFractionDigits: 2 })}`;
        return `
          <div class="map-km-chip">
            <strong>${escapeHtml(formatKmHeader(km))}</strong>
            <span class="map-km-chip-factor tabular">${escapeHtml(factorStr)}</span>
            <button type="button" class="map-pt-col-rm" data-km-rm="${idx}" ${presets.length <= 1 ? "disabled" : ""} title="Удалить шаг" aria-label="Удалить ${escapeHtml(formatKmHeader(km))}">&times;</button>
          </div>
        `;
      }).join("");
    }

    const thead = document.getElementById("mapPriceTableHead");
    const tbody = document.getElementById("mapPriceTableBody");
    if (!thead || !tbody) return;

    thead.innerHTML = `
      <tr>
        <th class="map-pt-size-col">Размер</th>
        ${presets.map((km, idx) => {
          const factor = Math.pow(multiplier, idx);
          const fStr = factor === 1 ? "база" : `×${factor.toLocaleString("ru-RU", { maximumFractionDigits: 2 })}`;
          return `
            <th class="map-pt-km-col map-pt-preview-th">
              <div>${escapeHtml(formatKmHeader(km))}</div>
              <span class="map-pt-subfactor tabular">${escapeHtml(fStr)}</span>
            </th>
          `;
        }).join("")}
      </tr>
    `;

    tbody.innerHTML = sizes.map((s) => {
      const rowPrices = calcStepPrices(s.price, presets, multiplier);
      return `
        <tr>
          <td class="map-pt-size-col"><strong>${escapeHtml(s.label || "—")}</strong></td>
          ${presets.map((km) => {
            const p = rowPrices[kmKey(km)] ?? 0;
            return `<td class="map-pt-km-col map-pt-preview-td tabular">${p.toLocaleString("ru-RU")} ₽</td>`;
          }).join("")}
        </tr>
      `;
    }).join("");
  }

  function renderMapSchemesRows() {
    const list = document.getElementById("mapSchemesList");
    if (!list) return;
    const schemes = Array.isArray(mapConfigCache.color_schemes) && mapConfigCache.color_schemes.length
      ? mapConfigCache.color_schemes
      : DEFAULT_MAP_CFG.color_schemes;
    list.innerHTML = schemes.map((s, idx) => `
      <div class="qr-cfg-mount-row" data-map-scheme-row="${idx}">
        <input type="text" class="text-input" data-msch-field="label" value="${escapeHtml(s.label)}" aria-label="Название схемы" />
        <input type="number" class="text-input tabular" data-msch-field="extra" min="0" step="10" value="${escapeHtml(Math.max(0, Math.round(Number(s.extra) || 0)))}" aria-label="Доплата за палитру, ₽" />
        <span style="width: 32px; display: inline-flex; justify-content: center; gap: 2px;">${(Array.isArray(s.dots) ? s.dots : []).map((h) => `<span class="color-swatch-dot" style="width:8px;height:8px;background:${escapeHtml(h)}"></span>`).join("")}</span>
      </div>
    `).join("");
  }

  function renderMapBuilderPanels() {
    renderMapSizeRows();
    renderMapCoveragePanel();
    renderMapSchemesRows();
  }

  async function loadMapConfig() {
    try {
      const { sha, data } = await fetchRepoJson("map-config.json");
      mapConfigSha = sha;
      if (data && typeof data === "object") {
        mapConfigCache = {
          ...DEFAULT_MAP_CFG,
          ...data,
          frame_sizes: Array.isArray(data.frame_sizes) && data.frame_sizes.length
            ? data.frame_sizes.map((s) => ({ label: String(s.label || ""), cm: Number(s.cm) || 15, price: Number(s.price) || 0 }))
            : DEFAULT_MAP_CFG.frame_sizes.map((s) => ({ ...s })),
          color_schemes: Array.isArray(data.color_schemes) && data.color_schemes.length
            ? data.color_schemes.map((s) => ({ ...s, extra: Math.max(0, Math.round(Number(s.extra) || 0)) }))
            : DEFAULT_MAP_CFG.color_schemes.map((s) => ({ ...s })),
          prices_matrix: (data.prices_matrix && typeof data.prices_matrix === "object") ? data.prices_matrix : {}
        };
      }
    } catch (err) {
      if (err.status === 404 || String(err.message).includes("Not Found") || String(err.message).includes("404")) {
        mapConfigSha = null;
        mapConfigCache = { ...DEFAULT_MAP_CFG, frame_sizes: DEFAULT_MAP_CFG.frame_sizes.map((s) => ({ ...s })), prices_matrix: {} };
      }
    }
    syncPriceStateFromCache();
    renderMapBuilderPanels();
  }

  // Panel 1: Add / edit / remove sizes
  document.getElementById("addMapSizeBtn")?.addEventListener("click", () => {
    const last = mapPriceState.sizes[mapPriceState.sizes.length - 1];
    const nextCm = last ? (Number(last.cm) || 25) + 5 : 15;
    const nextPrice = last ? (Number(last.price) || 990) + 800 : 1490;
    mapPriceState.sizes.push({ label: `${nextCm}×${nextCm} см`, cm: nextCm, price: nextPrice });
    renderMapBuilderPanels();
  });

  document.getElementById("mapFrameSizesList")?.addEventListener("input", (e) => {
    const row = e.target.closest("[data-map-size-row]");
    const field = e.target.dataset?.msField;
    if (!row || !field) return;
    const idx = Number(row.dataset.mapSizeRow);
    if (!mapPriceState.sizes[idx]) return;
    mapPriceState.sizes[idx][field] = field === "label" ? e.target.value : Math.max(0, Number(e.target.value) || 0);
    renderMapCoveragePanel();
  });

  document.getElementById("mapFrameSizesList")?.addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-ms-rm]");
    if (!rmBtn || rmBtn.disabled) return;
    const idx = Number(rmBtn.dataset.msRm);
    if (mapPriceState.sizes.length <= 1) return;
    mapPriceState.sizes.splice(idx, 1);
    renderMapBuilderPanels();
  });

  // Panel 2: Common multiplier input
  document.getElementById("mapAreaMultiplier")?.addEventListener("input", (e) => {
    const val = Number(String(e.target.value || "").replace(",", "."));
    if (Number.isFinite(val) && val > 0) {
      mapPriceState.multiplier = val;
      renderMapCoveragePanel();
    }
  });

  // Panel 2: Inline add / remove km presets
  const addKmRow = document.getElementById("addKmInlineRow");
  const newKmInput = document.getElementById("newKmInput");
  document.getElementById("toggleAddKmBtn")?.addEventListener("click", () => {
    if (!addKmRow) return;
    addKmRow.hidden = !addKmRow.hidden;
    if (!addKmRow.hidden && newKmInput) {
      newKmInput.value = "";
      newKmInput.focus();
    }
  });
  document.getElementById("cancelAddKmBtn")?.addEventListener("click", () => {
    if (addKmRow) addKmRow.hidden = true;
  });

  function commitAddKm() {
    const alertEl = document.getElementById("mapConfigAlert");
    hideAlert(alertEl);
    const raw = String(newKmInput?.value || "").trim().replace(",", ".");
    const km = Number(Number(raw).toFixed(3));
    if (!Number.isFinite(km) || km <= 0) {
      showAlert(alertEl, "error", "Укажите положительное число в км (например, 0.5 или 4).");
      return;
    }
    if (mapPriceState.presets.some((p) => Math.abs(p - km) < 1e-6)) {
      showAlert(alertEl, "error", `Шаг ${formatKmHeader(km)} уже добавлен.`);
      return;
    }
    mapPriceState.presets.push(km);
    mapPriceState.presets.sort((a, b) => a - b);
    if (addKmRow) addKmRow.hidden = true;
    renderMapBuilderPanels();
  }

  document.getElementById("confirmAddKmBtn")?.addEventListener("click", commitAddKm);
  newKmInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitAddKm();
    } else if (e.key === "Escape") {
      if (addKmRow) addKmRow.hidden = true;
    }
  });

  document.getElementById("mapKmChips")?.addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-km-rm]");
    if (!rmBtn || rmBtn.disabled) return;
    const idx = Number(rmBtn.dataset.kmRm);
    if (mapPriceState.presets.length <= 1) return;
    mapPriceState.presets.splice(idx, 1);
    renderMapBuilderPanels();
  });

  document.getElementById("mapSchemesList")?.addEventListener("input", (e) => {
    const row = e.target.closest("[data-map-scheme-row]");
    const field = e.target.dataset?.mschField;
    if (!row || !field) return;
    const idx = Number(row.dataset.mapSchemeRow);
    const list = Array.isArray(mapConfigCache.color_schemes) ? mapConfigCache.color_schemes : [];
    if (!list[idx]) return;
    list[idx][field] = field === "label" ? e.target.value : Math.max(0, Number(e.target.value) || 0);
  });

  // Save Skykontur config (preserving untouched metadata in map-config.json)
  document.getElementById("mapConfigForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertEl = document.getElementById("mapConfigAlert");
    const btn = document.getElementById("saveMapConfigBtn");
    hideAlert(alertEl);

    const presets = [...mapPriceState.presets].sort((a, b) => a - b);
    const mult = Number(String(document.getElementById("mapAreaMultiplier")?.value || mapPriceState.multiplier).replace(",", "."));
    const frameSizes = mapPriceState.sizes
      .map((s) => ({
        label: String(s.label || "").trim(),
        cm: Math.max(1, Math.round(Number(s.cm) || 15)),
        price: Math.max(0, Math.round(Number(s.price) || 0))
      }))
      .filter((s) => Boolean(s.label));

    if (!presets.length || !frameSizes.length) {
      showAlert(alertEl, "error", "Укажите хотя бы один размер и один шаг охвата (км).");
      return;
    }
    if (!Number.isFinite(mult) || mult < 1) {
      showAlert(alertEl, "error", "Коэффициент должен быть числом не меньше 1 (например, 1.5).");
      return;
    }

    const pricesMatrix = {};
    frameSizes.forEach((s) => {
      pricesMatrix[s.label] = calcStepPrices(s.price, presets, mult);
    });

    const nextCfg = {
      ...DEFAULT_MAP_CFG,
      ...mapConfigCache,
      area_multiplier: Number(mult.toFixed(4)),
      area_presets_km: presets,
      frame_sizes: frameSizes,
      color_schemes: (Array.isArray(mapConfigCache.color_schemes) && mapConfigCache.color_schemes.length
        ? mapConfigCache.color_schemes
        : DEFAULT_MAP_CFG.color_schemes
      ).map((s) => ({
        ...s,
        label: String(s.label || "").trim(),
        extra: Math.max(0, Math.round(Number(s.extra) || 0))
      })).filter((s) => Boolean(s.label)),
      prices_matrix: pricesMatrix
    };

    btn.disabled = true;
    btn.textContent = "Сохраняем...";
    try {
      const putCfg = async (cfgObj, sha) => {
        const body = {
          message: "Update Skykontur sizes and multiplier",
          content: utf8ToBase64(JSON.stringify(cfgObj, null, 2) + "\n"),
          branch: BRANCH
        };
        if (sha) body.sha = sha;
        return ghRequest(`/repos/${OWNER}/${REPO}/contents/map-config.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        });
      };

      let result;
      try {
        result = await putCfg(nextCfg, mapConfigSha);
      } catch (err) {
        if (!isShaConflictError(err)) throw err;
        const fresh = await fetchRepoJson("map-config.json");
        mapConfigSha = fresh.sha;
        result = await putCfg(nextCfg, mapConfigSha);
      }
      mapConfigSha = result.content?.sha || mapConfigSha;
      mapConfigCache = nextCfg;
      showAlert(alertEl, "success", "Цены Skykontur сохранены. Страница map.html обновится через минуту.");
    } catch (err) {
      showAlert(alertEl, "error", "Ошибка сохранения: " + (err.message || err));
    } finally {
      btn.disabled = false;
      btn.textContent = "Сохранить цены Skykontur";
    }
  });

  // =========================================================
  // QRKONTUR PRICES — 2 PANELS (qr-config.json)
  // =========================================================
  const DEFAULT_QR_CFG = {
    tool_name: "QRkontur",
    sizes: [
      { label: "8×8 см", cm: 8, price: 450 },
      { label: "10×10 см", cm: 10, price: 650 },
      { label: "12×12 см", cm: 12, price: 890 },
      { label: "15×15 см", cm: 15, price: 1190 }
    ],
    mount_options: [
      { id: "flat", label: "Плоская табличка", extra: 0 },
      { id: "stand", label: "С подставкой", extra: 180 },
      { id: "holes", label: "С отверстиями", extra: 50 },
      { id: "magnet", label: "С магнитами", extra: 120 }
    ],
    full_kit_extra: 290,
    nfc_extra: 150,
    summary_note: "Точную стоимость (с учётом цвета, крепления и доставки) уточним после обработки заявки."
  };
  let qrConfigCache = {
    ...DEFAULT_QR_CFG,
    sizes: DEFAULT_QR_CFG.sizes.map((s) => ({ ...s })),
    mount_options: DEFAULT_QR_CFG.mount_options.map((m) => ({ ...m }))
  };
  let qrConfigSha = null;

  function renderQrSizeRows() {
    const list = document.getElementById("qrSizesList");
    if (!list) return;
    const rows = Array.isArray(qrConfigCache.sizes) ? qrConfigCache.sizes : [];
    list.innerHTML = rows.map((s, idx) => `
      <div class="map-cfg-size-row" data-qr-size-row="${idx}">
        <input type="text" class="text-input" data-qs-field="label" value="${escapeHtml(s.label)}" placeholder="10×10 см" aria-label="Название размера" />
        <input type="number" class="text-input tabular" data-qs-field="cm" min="1" step="1" value="${escapeHtml(s.cm)}" aria-label="Сторона в см" />
        <input type="number" class="text-input tabular" data-qs-field="price" min="0" step="10" value="${escapeHtml(s.price)}" aria-label="Цена, ₽" />
        <button type="button" class="btn btn-danger btn-xs" data-qs-rm="${idx}" ${rows.length <= 1 ? "disabled" : ""} aria-label="Удалить размер">&times;</button>
      </div>
    `).join("");
  }

  function renderQrMountRows() {
    const list = document.getElementById("qrMountsList");
    if (!list) return;
    const rows = Array.isArray(qrConfigCache.mount_options) ? qrConfigCache.mount_options : [];
    list.innerHTML = rows.map((m, idx) => `
      <div class="qr-cfg-mount-row" data-qr-mount-row="${idx}">
        <input type="text" class="text-input" data-qm-field="label" value="${escapeHtml(m.label)}" placeholder="С подставкой" aria-label="Название варианта" />
        <input type="number" class="text-input tabular" data-qm-field="extra" min="0" step="10" value="${escapeHtml(m.extra)}" aria-label="Доплата, ₽" />
        <button type="button" class="btn btn-danger btn-xs" data-qm-rm="${idx}" ${rows.length <= 1 ? "disabled" : ""} aria-label="Удалить вариант">&times;</button>
      </div>
    `).join("");
  }

  async function loadQrConfig() {
    try {
      const { sha, data } = await fetchRepoJson("qr-config.json");
      qrConfigSha = sha;
      if (data && typeof data === "object") {
        qrConfigCache = {
          ...DEFAULT_QR_CFG,
          ...data,
          sizes: Array.isArray(data.sizes) && data.sizes.length
            ? data.sizes.map((s) => ({ label: String(s.label || ""), cm: Math.max(1, Math.round(Number(s.cm) || 10)), price: Math.max(0, Math.round(Number(s.price) || 0)) }))
            : DEFAULT_QR_CFG.sizes.map((s) => ({ ...s })),
          mount_options: Array.isArray(data.mount_options) && data.mount_options.length
            ? data.mount_options.map((m, i) => ({ id: String(m.id || `opt_${i}`), label: String(m.label || ""), extra: Math.max(0, Math.round(Number(m.extra) || 0)) }))
            : DEFAULT_QR_CFG.mount_options.map((m) => ({ ...m }))
        };
      }
    } catch (err) {
      if (err.status === 404 || String(err.message).includes("Not Found") || String(err.message).includes("404")) {
        qrConfigSha = null;
        qrConfigCache = {
          ...DEFAULT_QR_CFG,
          sizes: DEFAULT_QR_CFG.sizes.map((s) => ({ ...s })),
          mount_options: DEFAULT_QR_CFG.mount_options.map((m) => ({ ...m }))
        };
      }
    }
    renderQrSizeRows();
    renderQrMountRows();
    const fkEl = document.getElementById("qrFullKitExtraInput");
    if (fkEl) fkEl.value = String(qrConfigCache.full_kit_extra ?? 450);
    const nfcEl = document.getElementById("qrNfcExtraInput");
    if (nfcEl) nfcEl.value = String(qrConfigCache.nfc_extra ?? 200);
  }

  document.getElementById("addQrSizeBtn")?.addEventListener("click", () => {
    const last = qrConfigCache.sizes[qrConfigCache.sizes.length - 1];
    const nextCm = last ? (Number(last.cm) || 15) + 5 : 10;
    const nextPrice = last ? (Number(last.price) || 790) + 400 : 790;
    qrConfigCache.sizes.push({ label: `${nextCm}×${nextCm} см`, cm: nextCm, price: nextPrice });
    renderQrSizeRows();
  });

  document.getElementById("qrSizesList")?.addEventListener("input", (e) => {
    const row = e.target.closest("[data-qr-size-row]");
    const field = e.target.dataset?.qsField;
    if (!row || !field) return;
    const idx = Number(row.dataset.qrSizeRow);
    if (!qrConfigCache.sizes[idx]) return;
    qrConfigCache.sizes[idx][field] = field === "label" ? e.target.value : Math.max(0, Number(e.target.value) || 0);
  });

  document.getElementById("qrSizesList")?.addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-qs-rm]");
    if (!rmBtn || rmBtn.disabled || qrConfigCache.sizes.length <= 1) return;
    qrConfigCache.sizes.splice(Number(rmBtn.dataset.qsRm), 1);
    renderQrSizeRows();
  });

  document.getElementById("addQrMountBtn")?.addEventListener("click", () => {
    qrConfigCache.mount_options.push({ id: `opt_${Date.now()}`, label: "Новый вариант", extra: 0 });
    renderQrMountRows();
  });

  document.getElementById("qrMountsList")?.addEventListener("input", (e) => {
    const row = e.target.closest("[data-qr-mount-row]");
    const field = e.target.dataset?.qmField;
    if (!row || !field) return;
    const idx = Number(row.dataset.qrMountRow);
    if (!qrConfigCache.mount_options[idx]) return;
    qrConfigCache.mount_options[idx][field] = field === "label" ? e.target.value : Math.max(0, Number(e.target.value) || 0);
  });

  document.getElementById("qrMountsList")?.addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-qm-rm]");
    if (!rmBtn || rmBtn.disabled || qrConfigCache.mount_options.length <= 1) return;
    qrConfigCache.mount_options.splice(Number(rmBtn.dataset.qmRm), 1);
    renderQrMountRows();
  });

  document.getElementById("qrConfigForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertEl = document.getElementById("qrConfigAlert");
    const btn = document.getElementById("saveQrConfigBtn");
    hideAlert(alertEl);

    const sizes = qrConfigCache.sizes
      .map((s) => ({
        label: String(s.label || "").trim(),
        cm: Math.max(1, Math.round(Number(s.cm) || 10)),
        price: Math.max(0, Math.round(Number(s.price) || 0))
      }))
      .filter((s) => Boolean(s.label));
    const mountOptions = qrConfigCache.mount_options
      .map((m, i) => ({
        id: String(m.id || `opt_${i}`),
        label: String(m.label || "").trim(),
        extra: Math.max(0, Math.round(Number(m.extra) || 0))
      }))
      .filter((m) => Boolean(m.label));

    if (!sizes.length || !mountOptions.length) {
      showAlert(alertEl, "error", "Добавьте хотя бы один размер и один вариант крепления.");
      return;
    }

    const nextCfg = {
      ...DEFAULT_QR_CFG,
      ...qrConfigCache,
      sizes,
      mount_options: mountOptions,
      full_kit_extra: Math.max(0, Math.round(Number(document.getElementById("qrFullKitExtraInput")?.value) || 0)),
      nfc_extra: Math.max(0, Math.round(Number(document.getElementById("qrNfcExtraInput")?.value) || 0))
    };

    btn.disabled = true;
    btn.textContent = "Сохраняем...";
    try {
      const putCfg = async (cfgObj, sha) => {
        const body = {
          message: "Update QRkontur pricing",
          content: utf8ToBase64(JSON.stringify(cfgObj, null, 2) + "\n"),
          branch: BRANCH
        };
        if (sha) body.sha = sha;
        return ghRequest(`/repos/${OWNER}/${REPO}/contents/qr-config.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        });
      };
      let result;
      try {
        result = await putCfg(nextCfg, qrConfigSha);
      } catch (err) {
        if (!isShaConflictError(err)) throw err;
        const fresh = await fetchRepoJson("qr-config.json");
        qrConfigSha = fresh.sha;
        result = await putCfg(nextCfg, qrConfigSha);
      }
      qrConfigSha = result.content?.sha || qrConfigSha;
      qrConfigCache = nextCfg;
      showAlert(alertEl, "success", "Цены QRkontur сохранены. Страница qr.html обновится через минуту.");
    } catch (err) {
      showAlert(alertEl, "error", "Ошибка сохранения: " + (err.message || err));
    } finally {
      btn.disabled = false;
      btn.textContent = "Сохранить цены QRkontur";
    }
  });

  // =========================================================
  // TRACKKONTUR PRICES — 2 PANELS (track-config.json)
  // =========================================================
  const DEFAULT_TRACK_CFG = {
    tool_name: "Trackkontur",
    player_width_cm: 12,
    player_base_price: 890,
    sizes: [
      { label: "10×10 см", cm: 10, price: 590 },
      { label: "12×12 см", cm: 12, price: 790 },
      { label: "15×15 см", cm: 15, price: 1090 },
      { label: "20×20 см", cm: 20, price: 1490 }
    ],
    styles: [
      { id: "cover", label: "Просто обложка", extra: 0 },
      { id: "spotify", label: "Spotify", extra: 100 },
      { id: "yandex", label: "Яндекс Музыка", extra: 100 },
      { id: "classic", label: "Обычный плеер", extra: 0 }
    ],
    mount_options: [
      { id: "flat", label: "Плоская табличка", extra: 0 },
      { id: "stand", label: "С подставкой", extra: 180 },
      { id: "holes", label: "С отверстиями", extra: 50 },
      { id: "magnet", label: "С магнитами", extra: 120 }
    ],
    qr_extra: 100,
    summary_note: "Точную стоимость (с учётом оформления, цвета и доставки) уточним после обработки заявки."
  };
  let trackConfigCache = {
    ...DEFAULT_TRACK_CFG,
    sizes: DEFAULT_TRACK_CFG.sizes.map((s) => ({ ...s })),
    styles: DEFAULT_TRACK_CFG.styles.map((s) => ({ ...s })),
    mount_options: DEFAULT_TRACK_CFG.mount_options.map((m) => ({ ...m }))
  };
  let trackConfigSha = null;

  function renderTrackConfigPanels() {
    const pwEl = document.getElementById("trackPlayerWidthInput");
    if (pwEl) pwEl.value = String(trackConfigCache.player_width_cm ?? 12);
    const ppEl = document.getElementById("trackPlayerPriceInput");
    if (ppEl) ppEl.value = String(trackConfigCache.player_base_price ?? 1190);
    const qrExtraEl = document.getElementById("trackQrExtraInput");
    if (qrExtraEl) qrExtraEl.value = String(trackConfigCache.qr_extra ?? 150);

    const sizesList = document.getElementById("trackSizesList");
    if (sizesList) {
      const rows = trackConfigCache.sizes || [];
      sizesList.innerHTML = rows.map((s, idx) => `
        <div class="map-cfg-size-row" data-tr-size-row="${idx}">
          <input type="text" class="text-input" data-ts-field="label" value="${escapeHtml(s.label)}" aria-label="Название размера" />
          <input type="number" class="text-input tabular" data-ts-field="cm" min="1" step="1" value="${escapeHtml(s.cm)}" aria-label="Сторона в см" />
          <input type="number" class="text-input tabular" data-ts-field="price" min="0" step="10" value="${escapeHtml(s.price)}" aria-label="Цена, ₽" />
          <button type="button" class="btn btn-danger btn-xs" data-ts-rm="${idx}" ${rows.length <= 1 ? "disabled" : ""} aria-label="Удалить размер">&times;</button>
        </div>
      `).join("");
    }

    const stylesList = document.getElementById("trackStylesList");
    if (stylesList) {
      stylesList.innerHTML = (trackConfigCache.styles || []).map((s, idx) => `
        <div class="qr-cfg-mount-row" data-tr-style-row="${idx}">
          <input type="text" class="text-input" data-tst-field="label" value="${escapeHtml(s.label)}" aria-label="Название стиля" />
          <input type="number" class="text-input tabular" data-tst-field="extra" min="0" step="10" value="${escapeHtml(s.extra)}" aria-label="Доплата за стиль, ₽" />
          <span style="width: 32px; display: inline-block;"></span>
        </div>
      `).join("");
    }

    const mountsList = document.getElementById("trackMountsList");
    if (mountsList) {
      const rows = trackConfigCache.mount_options || [];
      mountsList.innerHTML = rows.map((m, idx) => `
        <div class="qr-cfg-mount-row" data-tr-mount-row="${idx}">
          <input type="text" class="text-input" data-tm-field="label" value="${escapeHtml(m.label)}" aria-label="Название крепления" />
          <input type="number" class="text-input tabular" data-tm-field="extra" min="0" step="10" value="${escapeHtml(m.extra)}" aria-label="Доплата за крепление, ₽" />
          <button type="button" class="btn btn-danger btn-xs" data-tm-rm="${idx}" ${rows.length <= 1 ? "disabled" : ""} aria-label="Удалить крепление">&times;</button>
        </div>
      `).join("");
    }
  }

  async function loadTrackConfig() {
    try {
      const { sha, data } = await fetchRepoJson("track-config.json");
      trackConfigSha = sha;
      if (data && typeof data === "object") {
        trackConfigCache = {
          ...DEFAULT_TRACK_CFG,
          ...data,
          sizes: Array.isArray(data.sizes) && data.sizes.length ? data.sizes.map((s) => ({ label: String(s.label || ""), cm: Math.max(1, Math.round(Number(s.cm) || 12)), price: Math.max(0, Math.round(Number(s.price) || 0)) })) : DEFAULT_TRACK_CFG.sizes.map((s) => ({ ...s })),
          styles: Array.isArray(data.styles) && data.styles.length ? data.styles.map((s) => ({ id: String(s.id || ""), label: String(s.label || ""), extra: Math.max(0, Math.round(Number(s.extra) || 0)) })) : DEFAULT_TRACK_CFG.styles.map((s) => ({ ...s })),
          mount_options: Array.isArray(data.mount_options) && data.mount_options.length ? data.mount_options.map((m, i) => ({ id: String(m.id || `opt_${i}`), label: String(m.label || ""), extra: Math.max(0, Math.round(Number(m.extra) || 0)) })) : DEFAULT_TRACK_CFG.mount_options.map((m) => ({ ...m })),
          qr_extra: Number.isFinite(Number(data.qr_extra)) ? Math.max(0, Math.round(Number(data.qr_extra))) : 150
        };
      }
    } catch (err) {
      if (err.status === 404 || String(err.message).includes("Not Found") || String(err.message).includes("404")) {
        trackConfigSha = null;
        trackConfigCache = {
          ...DEFAULT_TRACK_CFG,
          sizes: DEFAULT_TRACK_CFG.sizes.map((s) => ({ ...s })),
          styles: DEFAULT_TRACK_CFG.styles.map((s) => ({ ...s })),
          mount_options: DEFAULT_TRACK_CFG.mount_options.map((m) => ({ ...m }))
        };
      }
    }
    renderTrackConfigPanels();
  }

  document.getElementById("addTrackSizeBtn")?.addEventListener("click", () => {
    const last = trackConfigCache.sizes[trackConfigCache.sizes.length - 1];
    const nextCm = last ? (Number(last.cm) || 20) + 5 : 10;
    trackConfigCache.sizes.push({ label: `${nextCm}×${nextCm} см`, cm: nextCm, price: last ? last.price + 500 : 790 });
    renderTrackConfigPanels();
  });
  document.getElementById("trackSizesList")?.addEventListener("input", (e) => {
    const row = e.target.closest("[data-tr-size-row]");
    const field = e.target.dataset?.tsField;
    if (!row || !field) return;
    const item = trackConfigCache.sizes[Number(row.dataset.trSizeRow)];
    if (item) item[field] = field === "label" ? e.target.value : Math.max(0, Number(e.target.value) || 0);
  });
  document.getElementById("trackSizesList")?.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-ts-rm]");
    if (!rm || rm.disabled || trackConfigCache.sizes.length <= 1) return;
    trackConfigCache.sizes.splice(Number(rm.dataset.tsRm), 1);
    renderTrackConfigPanels();
  });
  document.getElementById("trackStylesList")?.addEventListener("input", (e) => {
    const row = e.target.closest("[data-tr-style-row]");
    const field = e.target.dataset?.tstField;
    if (!row || !field) return;
    const item = trackConfigCache.styles[Number(row.dataset.trStyleRow)];
    if (item) item[field] = field === "label" ? e.target.value : Math.max(0, Number(e.target.value) || 0);
  });
  document.getElementById("addTrackMountBtn")?.addEventListener("click", () => {
    trackConfigCache.mount_options.push({ id: `opt_${Date.now()}`, label: "Новый вариант", extra: 0 });
    renderTrackConfigPanels();
  });
  document.getElementById("trackMountsList")?.addEventListener("input", (e) => {
    const row = e.target.closest("[data-tr-mount-row]");
    const field = e.target.dataset?.tmField;
    if (!row || !field) return;
    const item = trackConfigCache.mount_options[Number(row.dataset.trMountRow)];
    if (item) item[field] = field === "label" ? e.target.value : Math.max(0, Number(e.target.value) || 0);
  });
  document.getElementById("trackMountsList")?.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-tm-rm]");
    if (!rm || rm.disabled || trackConfigCache.mount_options.length <= 1) return;
    trackConfigCache.mount_options.splice(Number(rm.dataset.tmRm), 1);
    renderTrackConfigPanels();
  });
  document.getElementById("trackConfigForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertEl = document.getElementById("trackConfigAlert");
    const btn = document.getElementById("saveTrackConfigBtn");
    hideAlert(alertEl);

    const nextCfg = {
      ...DEFAULT_TRACK_CFG,
      ...trackConfigCache,
      player_width_cm: Math.max(8, Number(document.getElementById("trackPlayerWidthInput")?.value) || 12),
      player_base_price: Math.max(0, Math.round(Number(document.getElementById("trackPlayerPriceInput")?.value) || 1190)),
      sizes: trackConfigCache.sizes.map((s) => ({ label: String(s.label || "").trim(), cm: Math.max(1, Math.round(Number(s.cm) || 12)), price: Math.max(0, Math.round(Number(s.price) || 0)) })).filter((s) => s.label),
      styles: trackConfigCache.styles.map((s) => ({ id: String(s.id || ""), label: String(s.label || "").trim(), extra: Math.max(0, Math.round(Number(s.extra) || 0)) })).filter((s) => s.label),
      mount_options: trackConfigCache.mount_options.map((m, i) => ({ id: String(m.id || `opt_${i}`), label: String(m.label || "").trim(), extra: Math.max(0, Math.round(Number(m.extra) || 0)) })).filter((m) => m.label),
      qr_extra: Math.max(0, Math.round(Number(document.getElementById("trackQrExtraInput")?.value) || 0))
    };

    if (!nextCfg.sizes.length || !nextCfg.mount_options.length) {
      showAlert(alertEl, "error", "Добавьте хотя бы один размер и один вариант крепления.");
      return;
    }

    btn.disabled = true;
    btn.textContent = "Сохраняем...";
    try {
      const putCfg = async (cfgObj, sha) => {
        const body = {
          message: "Update Trackkontur pricing",
          content: utf8ToBase64(JSON.stringify(cfgObj, null, 2) + "\n"),
          branch: BRANCH
        };
        if (sha) body.sha = sha;
        return ghRequest(`/repos/${OWNER}/${REPO}/contents/track-config.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        });
      };
      let result;
      try {
        result = await putCfg(nextCfg, trackConfigSha);
      } catch (err) {
        if (!isShaConflictError(err)) throw err;
        const fresh = await fetchRepoJson("track-config.json");
        trackConfigSha = fresh.sha;
        result = await putCfg(nextCfg, trackConfigSha);
      }
      trackConfigSha = result.content?.sha || trackConfigSha;
      trackConfigCache = nextCfg;
      showAlert(alertEl, "success", "Цены Trackkontur сохранены. Страница track.html обновится через минуту.");
    } catch (err) {
      showAlert(alertEl, "error", "Ошибка сохранения: " + (err.message || err));
    } finally {
      btn.disabled = false;
      btn.textContent = "Сохранить цены Trackkontur";
    }
  });

  // =========================================================
  // QRKONTUR 3D EXPORTER (.3MF / .STL)
  // =========================================================
  function initQrExporterPanel() {
    const payloadInput = document.getElementById("qrExpPayload");
    const widthInput = document.getElementById("qrExpWidthCm");
    const mountSelect = document.getElementById("qrExpMount");
    const nfcCheckbox = document.getElementById("qrExpNfc");
    const baseMmInput = document.getElementById("qrExpBaseMm");
    const reliefMmInput = document.getElementById("qrExpReliefMm");
    const baseCol = document.getElementById("qrExpBaseColor");
    const baseHex = document.getElementById("qrExpBaseHex");
    const codeCol = document.getElementById("qrExpCodeColor");
    const codeHex = document.getElementById("qrExpCodeHex");
    const preview = document.getElementById("qrExpPreview");
    const metaEl = document.getElementById("qrExpMeta");
    const alertEl = document.getElementById("qrExpAlert");
    const fileInput = document.getElementById("qrExpFileInput");
    if (!payloadInput || !preview) return;

    function normHex(val, fallback) {
      const s = String(val || "").trim();
      return /^#[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : fallback;
    }

    function refreshPreview() {
      const payload = String(payloadInput.value || "").trim();
      const bHex = normHex(baseHex.value, "#FFFFFF");
      const cHex = normHex(codeHex.value, "#1B1C1A");
      const wCm = Math.max(5, Math.min(30, Number(widthInput.value) || 10));
      if (!payload || !window.KonturQr3D) {
        preview.innerHTML = `<span class="form-hint" style="text-align:center;">Введите данные QR</span>`;
        if (metaEl) metaEl.textContent = "";
        return;
      }
      try {
        const mat = window.KonturQr3D.computeQrMatrix(payload);
        if (!mat) throw new Error("empty");
        const n = mat.count;
        const quiet = 3;
        const side = n + quiet * 2;
        let d = "";
        for (let r = 0; r < n; r++) {
          for (let c = 0; c < n; c++) {
            if (mat.cells[r][c]) d += `M${c + quiet},${r + quiet}h1v1h-1z`;
          }
        }
        preview.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" style="width:100%;height:100%;border-radius:8px;" shape-rendering="crispEdges"><rect width="${side}" height="${side}" fill="${bHex}"/><path d="${d}" fill="${cHex}"/></svg>`;
        const modMm = (wCm * 10) / side;
        if (metaEl) {
          metaEl.textContent = `${(wCm * 10).toFixed(0)}×${(wCm * 10).toFixed(0)} мм · матрица ${n}×${n} · модуль ${modMm.toFixed(2)} мм`;
        }
      } catch (_) {
        preview.innerHTML = `<span class="form-hint" style="text-align:center;">Слишком длинная строка</span>`;
        if (metaEl) metaEl.textContent = "";
      }
    }

    function syncColor(picker, textEl) {
      picker?.addEventListener("input", () => {
        textEl.value = picker.value.toUpperCase();
        refreshPreview();
      });
      textEl?.addEventListener("input", () => {
        if (/^#[0-9a-f]{6}$/i.test(textEl.value.trim())) {
          picker.value = textEl.value.trim();
          refreshPreview();
        }
      });
    }
    syncColor(baseCol, baseHex);
    syncColor(codeCol, codeHex);
    [payloadInput, widthInput, mountSelect, nfcCheckbox, baseMmInput, reliefMmInput].forEach((el) => {
      el?.addEventListener("input", refreshPreview);
      el?.addEventListener("change", refreshPreview);
    });

    async function loadOrderJsonFile(file) {
      hideAlert(alertEl);
      if (!file) return;
      if (!/\.json$/i.test(file.name) && file.type && !file.type.includes("json")) {
        showAlert(alertEl, "error", "Нужен файл qr-order.json (формат .json).");
        return;
      }
      try {
        const parsed = JSON.parse(await file.text());
        if (parsed.payload) payloadInput.value = String(parsed.payload);
        else if (parsed.qr_data) payloadInput.value = String(parsed.qr_data);
        if (Number(parsed.width_cm) > 0) widthInput.value = String(parsed.width_cm);
        else if (Number(parsed.width_mm) > 0) widthInput.value = String(Number(parsed.width_mm) / 10);
        if (parsed.mount_id && mountSelect) {
          const validOpts = Array.from(mountSelect.options).map((o) => o.value);
          mountSelect.value = validOpts.includes(String(parsed.mount_id)) ? String(parsed.mount_id) : "full";
        }
        if (nfcCheckbox) nfcCheckbox.checked = Boolean(parsed.nfc_enabled);
        if (parsed.base_color?.hex) {
          const h = normHex(parsed.base_color.hex, "#FFFFFF");
          baseCol.value = h;
          baseHex.value = h;
        }
        if (parsed.qr_color?.hex) {
          const h = normHex(parsed.qr_color.hex, "#1B1C1A");
          codeCol.value = h;
          codeHex.value = h;
        }
        refreshPreview();
        showAlert(alertEl, "success", `Загружен заказ: ${file.name}. Нажмите «Скачать .3MF» или «.STL».`);
      } catch (err) {
        showAlert(alertEl, "error", "Не удалось прочитать JSON: " + (err.message || err));
      }
    }

    fileInput?.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      await loadOrderJsonFile(file);
      fileInput.value = "";
    });

    // Drag-and-drop onto the dropzone OR anywhere on the exporter card
    const dropzone = document.getElementById("qrExpDropzone");
    const dropCard = document.getElementById("qrExpCard");
    if (dropCard && dropzone) {
      let dragDepth = 0;
      const onEnter = (e) => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
        e.preventDefault();
        dragDepth++;
        dropzone.classList.add("is-drag-over");
      };
      const onOver = (e) => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      };
      const onLeave = (e) => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) dropzone.classList.remove("is-drag-over");
      };
      const onDrop = async (e) => {
        e.preventDefault();
        dragDepth = 0;
        dropzone.classList.remove("is-drag-over");
        const file = e.dataTransfer?.files?.[0];
        await loadOrderJsonFile(file);
      };
      dropCard.addEventListener("dragenter", onEnter);
      dropCard.addEventListener("dragover", onOver);
      dropCard.addEventListener("dragleave", onLeave);
      dropCard.addEventListener("drop", onDrop);
    }

    function runExport(format) {
      hideAlert(alertEl);
      try {
        const res = window.KonturQr3D.exportQr3D({
          payload: String(payloadInput.value || "").trim(),
          widthCm: Number(widthInput.value) || 10,
          mountId: mountSelect.value || "flat",
          nfcEnabled: Boolean(nfcCheckbox?.checked),
          baseMm: Number(baseMmInput.value) || 3.0,
          reliefMm: Number(reliefMmInput.value) || 0.8,
          baseColor: normHex(baseHex.value, "#FFFFFF"),
          qrColor: normHex(codeHex.value, "#1B1C1A")
        }, format);
        showAlert(alertEl, "success", `Скачан ${res.filename} (${res.meta.widthMm}×${res.meta.heightMm} мм, модуль ${res.meta.moduleMm} мм).`);
      } catch (err) {
        showAlert(alertEl, "error", "Ошибка экспорта: " + (err.message || err));
      }
    }

    document.getElementById("qrExpDownload3mf")?.addEventListener("click", () => runExport("3mf"));
    document.getElementById("qrExpDownloadStl")?.addEventListener("click", () => runExport("stl"));
    refreshPreview();
  }

  initQrExporterPanel();

  // =========================================================
  // AUTH & INIT
  // =========================================================
  async function loadAllData() {
    await loadCategories();
    await Promise.all([loadProducts(), loadColors(), loadMapConfig(), loadQrConfig(), loadTrackConfig()]);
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
