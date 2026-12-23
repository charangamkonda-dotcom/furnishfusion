/* FurnishFusion — Live Interactive GitHub Pages Demo (localStorage backed) */
(function () {
  "use strict";

  const STORE_KEY = "furnishfusion_gh_pages_v1";
  const CATEGORIES = ["Living Room", "Dining", "Bedroom", "Home Office", "Curated Sets"];
  const STYLES = ["Scandinavian", "Mid-Century", "Architectural", "Organic Modern", "Minimalist"];
  const MATERIALS = ["Solid Walnut", "White Oak", "Roman Travertine", "Belgian Linen", "Bouclé", "Cane & Ash"];
  const ORDER_STATUSES = ["Pending", "Confirmed", "Crafted & Packed", "Out for Delivery", "Delivered", "Cancelled"];
  const PROMOS = {
    WELCOME10: { percent: 10, min: 500 },
    FURNISH15: { percent: 15, min: 1800 },
    STUDIO20: { percent: 20, min: 4000 },
  };
  const TIERS = {
    standard: { id: "standard", label: "Standard Curbside Delivery", eta: "7–10 business days", cost: 0, freeAt: 0 },
    white_glove: { id: "white_glove", label: "White-Glove In-Room Setup", eta: "5–7 business days", cost: 149, freeAt: 3500 },
    express: { id: "express", label: "Priority Artisan Dispatch", eta: "3–4 business days", cost: 225, freeAt: null },
  };

  let db = null;
  let activePromo = null;

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const imgSrc = (path) => (path && path.startsWith("/") ? "." + path : path || "./static/images/sofa_boucle.jpg");

  const fmtCurrency = (val) => {
    const num = Number(val || 0);
    const hasCents = Math.abs(num % 1) > 1e-6;
    return "$" + num.toLocaleString("en-US", { minimumFractionDigits: hasCents ? 2 : 0, maximumFractionDigits: 2 });
  };

  function toast(msg, type = "info") {
    const box = document.getElementById("toastContainer");
    if (!box) return;
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.innerHTML = `<span>${esc(msg)}</span>`;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(10px)";
      el.style.transition = "all 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function saveDb() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(db));
    } catch (_) {}
    updateBadges();
  }

  function logSns(eventType, subject, message) {
    db.notifications.unshift({
      notification_id: "sim-" + Math.random().toString(36).slice(2, 9),
      event_type: eventType,
      subject,
      message,
      status: "SIMULATED",
      aws_message_id: "ghp-" + Math.random().toString(36).slice(2, 10),
      timestamp: new Date().toISOString().slice(0, 19),
    });
  }

  async function loadDb(forceReset = false) {
    if (!forceReset) {
      try {
        const saved = localStorage.getItem(STORE_KEY);
        if (saved) {
          db = JSON.parse(saved);
          if (db && Array.isArray(db.products)) {
            if (!Array.isArray(db.cart)) db.cart = [];
            if (!Array.isArray(db.wishlistIds)) db.wishlistIds = ["ff-sofa-soraia", "ff-table-verona"];
            return;
          }
        }
      } catch (_) {}
    }
    const seed = await fetch("./static/js/seed_data.json").then((r) => r.json());
    db = {
      products: seed.products || [],
      orders: seed.orders || [],
      reviews: seed.reviews || [],
      inquiries: seed.inquiries || [],
      notifications: seed.notifications || [],
      cart: [],
      wishlistIds: ["ff-sofa-soraia", "ff-table-verona"],
      newsletter: seed.newsletter || [],
    };
    saveDb();
  }

  function updateBadges() {
    const cartCount = db.cart.reduce((s, i) => s + Number(i.quantity || 1), 0);
    const wishCount = db.wishlistIds.length;
    setBadge("navCartCount", cartCount);
    setBadge("navWishlistCount", wishCount);
  }

  function setBadge(id, count) {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.textContent;
    el.textContent = String(count);
    el.classList.toggle("hidden", !count);
    if (count > 0 && prev !== String(count)) {
      el.classList.remove("badge-pop");
      void el.offsetWidth;
      el.classList.add("badge-pop");
    }
  }

  function flyToBag(srcEl) {
    if (!srcEl || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const bag = document.querySelector('a[aria-label="Shopping Bag"]');
    if (!bag) return;
    const s = srcEl.getBoundingClientRect();
    const d = bag.getBoundingClientRect();
    const dot = document.createElement("div");
    dot.className = "fly-token";
    const x0 = s.left + s.width / 2 - 9;
    const y0 = s.top + s.height / 2 - 9;
    dot.style.left = `${x0}px`;
    dot.style.top = `${y0}px`;
    dot.style.transform = "translate3d(0,0,0) scale(1)";
    document.body.appendChild(dot);
    requestAnimationFrame(() => {
      dot.style.transform = `translate3d(${d.left + d.width / 2 - 9 - x0}px, ${d.top + d.height / 2 - 9 - y0}px, 0) scale(0.45)`;
      dot.style.opacity = "0.25";
    });
    setTimeout(() => dot.remove(), 760);
  }

  function statusCls(status) {
    if (status === "Delivered" || status === "Reviewed") return "badge-sage";
    if (status === "Cancelled") return "badge-danger";
    if (status === "Out for Delivery" || status === "Crafted & Packed" || status === "New") return "badge-accent";
    if (status === "Pending" || status === "SIMULATED") return "badge-amber";
    return "badge-neutral";
  }

  function renderProductCard(p, idx = 0) {
    const saved = db.wishlistIds.includes(p.product_id);
    const defaultFinish = p.finishes?.[0]?.name || "Standard";
    const badge = p.stock <= 0 ? `<span class="product-badge low-stock">Sold Out</span>` : p.stock <= 3 ? `<span class="product-badge low-stock">Only ${p.stock} Left</span>` : p.badge ? `<span class="product-badge">${esc(p.badge)}</span>` : "";
    const swatches = (p.finishes || []).map((f) => `<span class="swatch-dot" style="background-color:${esc(f.hex)};" title="${esc(f.name)}"></span>`).join("");
    const compare = p.compare_at_price > p.price ? `<span class="price-compare">${fmtCurrency(p.compare_at_price)}</span>` : "";
    return `
      <article class="product-card card-enter" style="--reveal-delay:${Math.min(idx * 55, 360)}ms;">
        <div class="product-media">
          <a href="#product/${encodeURIComponent(p.product_id)}"><img src="${esc(imgSrc(p.image))}" alt="${esc(p.name)}" loading="lazy"></a>
          ${badge}
          <button type="button" class="wish-btn ${saved ? "active" : ""}" data-wish="${esc(p.product_id)}" aria-label="Toggle wishlist">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="${saved ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
          </button>
        </div>
        <div class="product-body">
          <div class="product-meta-top">
            <span>${esc(p.category)}</span>
            <span class="product-rating"><svg viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>${Number(p.rating || 5).toFixed(1)}</span>
          </div>
          <a href="#product/${encodeURIComponent(p.product_id)}" class="product-title">${esc(p.name)}</a>
          <p class="product-sub">${esc(p.subtitle)}</p>
          <div class="swatch-row">${swatches}</div>
          <div class="product-footer">
            <div class="price-block"><span class="price">${fmtCurrency(p.price)}</span>${compare}</div>
            <button type="button" class="btn btn-primary btn-sm" data-add="${esc(p.product_id)}" data-finish="${esc(defaultFinish)}" ${p.stock <= 0 ? "disabled" : ""}>${p.stock > 0 ? "Add to Bag" : "Sold Out"}</button>
          </div>
        </div>
      </article>`;
  }

  function addToCart(pid, finish, qty, btn) {
    const p = db.products.find((x) => x.product_id === pid);
    if (!p || p.stock <= 0) return toast("Out of stock.", "error");
    const key = `${pid}#${finish}`;
    const existing = db.cart.find((i) => i.key === key);
    const nextQty = (existing ? existing.quantity : 0) + qty;
    if (nextQty > p.stock) return toast(`Only ${p.stock} unit(s) available.`, "error");
    if (existing) existing.quantity = nextQty;
    else db.cart.push({ key, product_id: pid, finish, quantity: qty });
    saveDb();
    if (btn) flyToBag(btn);
    toast(`Added ${p.name} (${finish}) to your bag.`, "success");
  }

  /* Views */
  function renderHome() {
    const grid = document.getElementById("homeFeaturedGrid");
    grid.innerHTML = db.products.filter((p) => p.featured).slice(0, 6).map((p, i) => renderProductCard(p, i)).join("");
  }

  const catState = { category: "All", q: "", style: "All", material: "All", maxPrice: 6000, inStock: false, sort: "featured" };
  function setupCatalogControls() {
    document.getElementById("categoryPills").innerHTML = ["All", ...CATEGORIES]
      .map((c) => `<button type="button" class="pill-btn ${c === catState.category ? "active" : ""}" data-cat="${esc(c)}">${c === "All" ? "All Rooms" : esc(c)}</button>`)
      .join("");
    document.getElementById("filterStyle").innerHTML = `<option value="All">All Styles</option>` + STYLES.map((s) => `<option>${esc(s)}</option>`).join("");
    document.getElementById("filterMaterial").innerHTML = `<option value="All">All Materials</option>` + MATERIALS.map((m) => `<option>${esc(m)}</option>`).join("");

    document.getElementById("categoryPills").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-cat]");
      if (!btn) return;
      catState.category = btn.dataset.cat;
      document.querySelectorAll("#categoryPills .pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.cat === catState.category));
      renderCatalog();
    });
    document.getElementById("catalogSearch").addEventListener("input", (e) => { catState.q = e.target.value.trim().toLowerCase(); renderCatalog(); });
    document.getElementById("catalogSort").addEventListener("change", (e) => { catState.sort = e.target.value; renderCatalog(); });
    document.getElementById("filterStyle").addEventListener("change", (e) => { catState.style = e.target.value; renderCatalog(); });
    document.getElementById("filterMaterial").addEventListener("change", (e) => { catState.material = e.target.value; renderCatalog(); });
    document.getElementById("filterMaxPrice").addEventListener("input", (e) => { catState.maxPrice = Number(e.target.value); document.getElementById("maxPriceLabel").textContent = fmtCurrency(catState.maxPrice); renderCatalog(); });
    document.getElementById("filterInStock").addEventListener("change", (e) => { catState.inStock = e.target.checked; renderCatalog(); });
    document.getElementById("resetFiltersBtn").addEventListener("click", () => {
      Object.assign(catState, { category: "All", q: "", style: "All", material: "All", maxPrice: 6000, inStock: false, sort: "featured" });
      document.getElementById("catalogSearch").value = "";
      document.getElementById("catalogSort").value = "featured";
      document.getElementById("filterStyle").value = "All";
      document.getElementById("filterMaterial").value = "All";
      document.getElementById("filterMaxPrice").value = "6000";
      document.getElementById("maxPriceLabel").textContent = "$6,000";
      document.getElementById("filterInStock").checked = false;
      document.querySelectorAll("#categoryPills .pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.cat === "All"));
      renderCatalog();
    });
  }

  function renderCatalog() {
    document.querySelectorAll("#categoryPills .pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.cat === catState.category));
    let list = db.products.filter((p) => {
      if (catState.category !== "All" && p.category !== catState.category) return false;
      if (catState.style !== "All" && p.style !== catState.style) return false;
      if (catState.material !== "All" && p.primary_material !== catState.material) return false;
      if (p.price > catState.maxPrice) return false;
      if (catState.inStock && p.stock <= 0) return false;
      if (catState.q && !`${p.name} ${p.subtitle} ${p.category} ${p.style} ${p.primary_material} ${p.description}`.toLowerCase().includes(catState.q)) return false;
      return true;
    });
    if (catState.sort === "price_asc") list.sort((a, b) => a.price - b.price);
    else if (catState.sort === "price_desc") list.sort((a, b) => b.price - a.price);
    else if (catState.sort === "rating") list.sort((a, b) => b.rating - a.rating);
    document.getElementById("catalogCount").textContent = `${list.length} ${list.length === 1 ? "piece" : "pieces"}`;
    document.getElementById("catalogEmpty").style.display = list.length ? "none" : "block";
    document.getElementById("catalogGrid").innerHTML = list.map((p, i) => renderProductCard(p, i)).join("");
  }

  function renderProductDetail(pid) {
    const p = db.products.find((x) => x.product_id === pid) || db.products[0];
    if (!p) return;
    const reviews = db.reviews.filter((r) => r.product_id === p.product_id);
    const saved = db.wishlistIds.includes(p.product_id);
    let selectedFinish = p.finishes?.[0]?.name || "Standard";
    let qty = 1;

    document.getElementById("productDetailContent").innerHTML = `
      <nav class="breadcrumbs"><a href="#home">Home</a> <span>/</span> <a href="#catalog?category=${encodeURIComponent(p.category)}">${esc(p.category)}</a> <span>/</span> <span>${esc(p.name)}</span></nav>
      <div class="detail-grid mt-2">
        <div>
          <div class="detail-image-frame"><img src="${esc(imgSrc(p.image))}" alt="${esc(p.name)}"></div>
          <div class="specs-card">
            <h3>Craft &amp; Dimensions</h3>
            <div class="spec-grid">
              <div class="spec-item"><span>Maker</span><strong>${esc(p.maker)}</strong></div>
              <div class="spec-item"><span>SKU</span><strong class="mono">${esc(p.sku)}</strong></div>
              <div class="spec-item"><span>Style</span><strong>${esc(p.style)}</strong></div>
              <div class="spec-item"><span>Material</span><strong>${esc(p.primary_material)}</strong></div>
              <div class="spec-item"><span>Dimensions</span><strong>${p.dimensions?.width_in || 48}" W × ${p.dimensions?.depth_in || 24}" D × ${p.dimensions?.height_in || 30}" H</strong></div>
              <div class="spec-item"><span>Weight</span><strong>${p.weight_lbs || 65} lbs</strong></div>
            </div>
            <p class="text-sm text-muted mt-2"><strong>Care:</strong> ${esc(p.care)}</p>
          </div>
        </div>
        <div>
          <div class="flex-gap mb-1">
            <span class="badge badge-neutral">${esc(p.category)}</span>
            <span class="badge ${p.stock <= 0 ? "badge-danger" : p.stock <= 3 ? "badge-amber" : "badge-sage"}">${p.stock <= 0 ? "Sold Out" : p.stock <= 3 ? `Only ${p.stock} Left` : `In Stock (${p.stock})`}</span>
          </div>
          <h1 style="font-size:clamp(2rem,3.6vw,3rem);">${esc(p.name)}</h1>
          <p class="mt-1">${esc(p.subtitle)}</p>
          <div class="detail-price-row">
            <span class="detail-price">${fmtCurrency(p.price)}</span>
            ${p.compare_at_price > p.price ? `<span class="price-compare" style="font-size:1.1rem;">${fmtCurrency(p.compare_at_price)}</span>` : ""}
          </div>
          <p>${esc(p.description)}</p>
          <div class="mt-3">
            <span class="form-label">Finish: <strong id="detFinish">${esc(selectedFinish)}</strong></span>
            <div class="finish-selector">
              ${(p.finishes || []).map((f, i) => `<button type="button" class="finish-option ${i === 0 ? "active" : ""}" data-fin="${esc(f.name)}"><span class="dot" style="background:${esc(f.hex)};"></span><span>${esc(f.name)}</span></button>`).join("")}
            </div>
          </div>
          <div class="purchase-row">
            <div class="qty-stepper"><button type="button" id="detMinus">&minus;</button><span id="detQty">1</span><button type="button" id="detPlus">+</button></div>
            <button type="button" class="btn btn-accent btn-lg" id="detAddBtn" style="flex:1 1 200px;" ${p.stock <= 0 ? "disabled" : ""}>Add to Bag — ${fmtCurrency(p.price)}</button>
            <button type="button" class="btn btn-ghost btn-lg ${saved ? "active" : ""}" data-wish="${esc(p.product_id)}">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="${saved ? "var(--accent)" : "none"}" stroke="${saved ? "var(--accent)" : "currentColor"}" stroke-width="1.8"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
            </button>
          </div>
          <div class="card mt-3">
            <h3>Customer Reviews (${reviews.length})</h3>
            <div class="mt-2">${reviews.length ? reviews.map((r) => `<div style="padding:0.9rem 0;border-bottom:1px solid var(--border);"><div class="flex-between"><strong>${esc(r.title)}</strong><span class="stars" style="margin:0;">${"&#9733;".repeat(r.rating)}</span></div><p class="text-sm mt-1">${esc(r.comment)}</p><span class="text-xs text-muted">${esc(r.author)} · ${esc(r.created_at.slice(0, 10))}</span></div>`).join("") : `<p class="text-sm text-muted">No reviews yet. Be the first!</p>`}</div>
            <form id="detReviewForm" class="mt-3">
              <h4>Write a Review</h4>
              <div class="form-row mt-1">
                <div class="form-group"><input class="form-control" id="revAuthor" placeholder="Your name" required></div>
                <div class="form-group"><select class="form-select" id="revRating"><option value="5">5 Stars</option><option value="4">4 Stars</option><option value="3">3 Stars</option></select></div>
              </div>
              <div class="form-group"><input class="form-control" id="revTitle" placeholder="Headline" required></div>
              <div class="form-group"><textarea class="form-control" id="revComment" placeholder="Your thoughts..." required style="min-height:80px;"></textarea></div>
              <button type="submit" class="btn btn-primary btn-sm">Submit Review</button>
            </form>
          </div>
        </div>
      </div>`;

    document.querySelectorAll("[data-fin]").forEach((btn) =>
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-fin]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        selectedFinish = btn.dataset.fin;
        document.getElementById("detFinish").textContent = selectedFinish;
      })
    );
    document.getElementById("detMinus")?.addEventListener("click", () => { if (qty > 1) { qty--; document.getElementById("detQty").textContent = qty; document.getElementById("detAddBtn").textContent = `Add to Bag — ${fmtCurrency(p.price * qty)}`; } });
    document.getElementById("detPlus")?.addEventListener("click", () => { if (qty < Math.max(1, p.stock)) { qty++; document.getElementById("detQty").textContent = qty; document.getElementById("detAddBtn").textContent = `Add to Bag — ${fmtCurrency(p.price * qty)}`; } });
    document.getElementById("detAddBtn")?.addEventListener("click", (e) => addToCart(p.product_id, selectedFinish, qty, e.currentTarget));
    document.getElementById("detReviewForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      db.reviews.unshift({
        product_id: p.product_id,
        review_id: "rev-" + Date.now(),
        author: document.getElementById("revAuthor").value.trim(),
        rating: Number(document.getElementById("revRating").value),
        title: document.getElementById("revTitle").value.trim(),
        comment: document.getElementById("revComment").value.trim(),
        created_at: new Date().toISOString(),
      });
      const prs = db.reviews.filter((r) => r.product_id === p.product_id);
      p.rating = Math.round((prs.reduce((s, r) => s + r.rating, 0) / prs.length) * 10) / 10;
      p.review_count = prs.length;
      saveDb();
      toast("Review published!", "success");
      renderProductDetail(p.product_id);
    });
  }

  function renderCart() {
    const root = document.getElementById("cartRoot");
    const items = db.cart.map((entry) => {
      const p = db.products.find((x) => x.product_id === entry.product_id);
      return p ? { ...entry, name: p.name, image: p.image, category: p.category, price: p.price, line: p.price * entry.quantity } : null;
    }).filter(Boolean);

    if (!items.length) {
      root.innerHTML = `<div class="empty-state"><h3>Your shopping bag is empty</h3><p>Explore our curated sofas, oak dining tables, and travertine pieces.</p><a href="#catalog" class="btn btn-primary">Browse Collection</a></div>`;
      return;
    }

    const subtotal = items.reduce((s, i) => s + i.line, 0);
    let tierId = "standard";
    const compute = () => {
      const tier = TIERS[tierId];
      const ship = tier.freeAt !== null && subtotal >= tier.freeAt ? 0 : tier.cost;
      const discount = activePromo && subtotal >= PROMOS[activePromo].min ? subtotal * (PROMOS[activePromo].percent / 100) : 0;
      const tax = Math.max(0, subtotal - discount) * 0.08;
      return { subtotal, ship, discount, tax, total: Math.max(0, subtotal - discount) + ship + tax, tier };
    };
    const pr = compute();

    root.innerHTML = `
      <div class="cart-layout">
        <div>
          <div class="card mb-3">
            <h3 class="mb-2">Selected Pieces (${items.reduce((s, i) => s + i.quantity, 0)})</h3>
            ${items.map((i) => `
              <div class="cart-item">
                <img src="${esc(imgSrc(i.image))}" alt="${esc(i.name)}">
                <div><strong>${esc(i.name)}</strong><div class="text-xs text-muted">${esc(i.category)} · ${esc(i.finish)}</div><div class="text-sm mt-1">${fmtCurrency(i.price)} each</div></div>
                <div class="cart-item-actions" style="text-align:right;">
                  <div style="font-weight:700;margin-bottom:0.45rem;">${fmtCurrency(i.line)}</div>
                  <div class="flex-gap" style="justify-content:flex-end;">
                    <div class="qty-stepper"><button type="button" data-cqty="${i.quantity - 1}" data-ckey="${esc(i.key)}">&minus;</button><span>${i.quantity}</span><button type="button" data-cqty="${i.quantity + 1}" data-ckey="${esc(i.key)}">+</button></div>
                    <button type="button" class="btn btn-ghost btn-sm" data-crem="${esc(i.key)}">Remove</button>
                  </div>
                </div>
              </div>`).join("")}
          </div>
          <div class="card">
            <h3 class="mb-2">Shipping &amp; Delivery</h3>
            <form id="ghCheckoutForm">
              <div class="form-row">
                <div class="form-group"><label class="form-label">Full Name *</label><input class="form-control" id="cName" value="Aarav Sharma" required></div>
                <div class="form-group"><label class="form-label">Email *</label><input type="email" class="form-control" id="cEmail" value="aarav@example.com" required></div>
              </div>
              <div class="form-group"><label class="form-label">Street Address *</label><input class="form-control" id="cAddr" value="24 Indiranagar 100ft Rd" required></div>
              <div class="form-row">
                <div class="form-group"><label class="form-label">City *</label><input class="form-control" id="cCity" value="Bengaluru" required></div>
                <div class="form-group"><label class="form-label">State / PIN *</label><input class="form-control" id="cState" value="KA 560038" required></div>
              </div>
              <div class="form-group">${Object.values(TIERS).map((t) => `<label class="tier-option ${t.id === tierId ? "selected" : ""}"><div><input type="radio" name="ghTier" value="${t.id}" ${t.id === tierId ? "checked" : ""}> <strong>${esc(t.label)}</strong><div class="text-xs text-muted">${esc(t.eta)}</div></div><strong>${t.cost === 0 ? "Free" : fmtCurrency(t.cost)}</strong></label>`).join("")}</div>
              <button type="submit" class="btn btn-accent btn-lg btn-block mt-2">Place Order &amp; Trigger SNS Alert</button>
            </form>
          </div>
        </div>
        <aside class="card">
          <h3 class="mb-2">Order Summary</h3>
          <div class="flex-gap mb-2" style="flex-wrap:nowrap;">
            <input id="ghPromo" class="form-control" placeholder="WELCOME10 / FURNISH15" value="${esc(activePromo || "")}">
            <button type="button" id="ghPromoBtn" class="btn btn-ghost btn-sm" style="height:44px;">Apply</button>
          </div>
          <div class="summary-row"><span>Subtotal</span><strong id="ghSub">${fmtCurrency(pr.subtotal)}</strong></div>
          <div class="summary-row" id="ghDiscRow" style="display:${pr.discount > 0 ? "flex" : "none"};color:var(--sage);"><span>Discount (${esc(activePromo || "")})</span><strong id="ghDisc">-${fmtCurrency(pr.discount)}</strong></div>
          <div class="summary-row"><span>Delivery</span><strong id="ghShip">${pr.ship === 0 ? "Free" : fmtCurrency(pr.ship)}</strong></div>
          <div class="summary-row"><span>Est. Tax (8%)</span><strong id="ghTax">${fmtCurrency(pr.tax)}</strong></div>
          <div class="summary-row total"><span>Total</span><strong id="ghTot">${fmtCurrency(pr.total)}</strong></div>
        </aside>
      </div>`;

    const refreshTotals = () => {
      const p = compute();
      document.getElementById("ghDiscRow").style.display = p.discount > 0 ? "flex" : "none";
      document.getElementById("ghDisc").textContent = "-" + fmtCurrency(p.discount);
      document.getElementById("ghShip").textContent = p.ship === 0 ? "Free" : fmtCurrency(p.ship);
      document.getElementById("ghTax").textContent = fmtCurrency(p.tax);
      document.getElementById("ghTot").textContent = fmtCurrency(p.total);
    };

    root.querySelectorAll("[data-cqty]").forEach((b) => b.addEventListener("click", () => {
      const q = Number(b.dataset.cqty);
      const key = b.dataset.ckey;
      if (q <= 0) db.cart = db.cart.filter((i) => i.key !== key);
      else {
        const it = db.cart.find((i) => i.key === key);
        const prd = db.products.find((x) => x.product_id === it.product_id);
        if (q > prd.stock) return toast(`Only ${prd.stock} left.`, "error");
        it.quantity = q;
      }
      saveDb();
      renderCart();
    }));
    root.querySelectorAll("[data-crem]").forEach((b) => b.addEventListener("click", () => { db.cart = db.cart.filter((i) => i.key !== b.dataset.crem); saveDb(); renderCart(); }));
    root.querySelectorAll('input[name="ghTier"]').forEach((r) => r.addEventListener("change", () => {
      tierId = r.value;
      root.querySelectorAll(".tier-option").forEach((lbl) => lbl.classList.toggle("selected", lbl.querySelector("input").checked));
      refreshTotals();
    }));
    document.getElementById("ghPromoBtn").addEventListener("click", () => {
      const code = document.getElementById("ghPromo").value.trim().toUpperCase();
      if (!PROMOS[code]) return toast("Try WELCOME10, FURNISH15, or STUDIO20.", "error");
      if (subtotal < PROMOS[code].min) return toast(`${code} requires $${PROMOS[code].min}+.`, "error");
      activePromo = code;
      toast(`Applied ${code} (${PROMOS[code].percent}% off)!`, "success");
      refreshTotals();
    });
    document.getElementById("ghCheckoutForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const fin = compute();
      const oid = "FF-2026-" + Math.random().toString(36).slice(2, 7).toUpperCase();
      items.forEach((i) => {
        const p = db.products.find((x) => x.product_id === i.product_id);
        if (p) p.stock = Math.max(0, p.stock - i.quantity);
      });
      const order = {
        order_id: oid,
        customer_name: document.getElementById("cName").value.trim(),
        customer_email: document.getElementById("cEmail").value.trim(),
        status: "Confirmed",
        items: items.map((i) => ({ product_id: i.product_id, name: i.name, finish: i.finish, price: i.price, quantity: i.quantity, image: i.image })),
        total: Number(fin.total.toFixed(2)),
        delivery_label: fin.tier.label,
        shipping_address: { city: document.getElementById("cCity").value.trim(), state: document.getElementById("cState").value.trim() },
        created_at: new Date().toISOString(),
      };
      db.orders.unshift(order);
      db.cart = [];
      activePromo = null;
      logSns("ORDER_PLACED", `FurnishFusion Order Confirmed — ${oid}`, `Order ${oid} placed by ${order.customer_name} (${fmtCurrency(order.total)}).`);
      saveDb();
      root.innerHTML = `<div class="card" style="max-width:680px;margin:0 auto;text-align:center;padding:3rem 2rem;"><span class="badge badge-sage mb-2">Order Confirmed · SNS Simulated</span><h2>Order ${esc(oid)} Confirmed</h2><p class="mt-2">Total ${fmtCurrency(order.total)} · ${esc(order.delivery_label)}</p><div class="flex-gap mt-3" style="justify-content:center;"><a href="#orders" class="btn btn-primary">Track Order</a><a href="#admin" class="btn btn-ghost">View SNS Log</a></div></div>`;
      toast(`Order ${oid} placed!`, "success");
    });
  }

  function renderOrders(tab = "orders") {
    const flow = ["Pending", "Confirmed", "Crafted & Packed", "Out for Delivery", "Delivered"];
    document.getElementById("ordersTab").innerHTML = db.orders.length
      ? db.orders.map((o) => {
          const idx = flow.indexOf(o.status);
          const tl = o.status === "Cancelled" ? `<div class="alert alert-danger mt-2">Cancelled · Inventory restored.</div>` : `<div class="timeline">${flow.map((s, i) => `<div class="timeline-step ${i < idx ? "done" : i === idx ? "current" : ""}">${esc(s)}</div>`).join("")}</div>`;
          const canCancel = o.status === "Pending" || o.status === "Confirmed";
          return `<div class="card mb-3"><div class="flex-between"><div><span class="mono text-xs text-muted">${esc(o.created_at.slice(0, 10))}</span><h3>Order ${esc(o.order_id)}</h3></div><div class="flex-gap"><span class="badge ${statusCls(o.status)}">${esc(o.status)}</span><strong>${fmtCurrency(o.total)}</strong></div></div>${tl}<div class="flex-between mt-2"><span class="text-xs text-muted">${esc(o.customer_name)} · ${esc(o.delivery_label || "Standard Delivery")}</span>${canCancel ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-ord="${esc(o.order_id)}">Cancel Order</button>` : ""}</div></div>`;
        }).join("")
      : `<div class="empty-state"><h3>No orders yet</h3><a href="#catalog" class="btn btn-primary">Shop Collection</a></div>`;

    document.querySelectorAll("[data-cancel-ord]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const o = db.orders.find((x) => x.order_id === btn.dataset.cancelOrd);
        if (!o) return;
        o.status = "Cancelled";
        (o.items || []).forEach((it) => { const p = db.products.find((x) => x.product_id === it.product_id); if (p) p.stock += it.quantity; });
        logSns("ORDER_CANCELLED", `Order Cancelled — ${o.order_id}`, `Order ${o.order_id} cancelled; inventory restored.`);
        saveDb();
        toast(`Order ${o.order_id} cancelled.`, "info");
        renderOrders("orders");
      })
    );

    const wProds = db.products.filter((p) => db.wishlistIds.includes(p.product_id));
    document.getElementById("wishlistTab").innerHTML = wProds.length ? `<div class="products-grid">${wProds.map((p, i) => renderProductCard(p, i)).join("")}</div>` : `<div class="empty-state"><h3>No saved pieces yet</h3><a href="#catalog" class="btn btn-primary">Explore Collection</a></div>`;

    document.querySelectorAll("[data-spa-tab]").forEach((b) => {
      const target = b.dataset.spaTab;
      const active = (tab === "wishlist" && target === "wishlistTab") || (tab !== "wishlist" && target === "ordersTab");
      b.classList.toggle("active", active);
      document.getElementById(target).classList.toggle("active", active);
    });
  }

  function renderAdmin() {
    const activeRev = db.orders.filter((o) => o.status !== "Cancelled").reduce((s, o) => s + Number(o.total || 0), 0);
    const lowStock = db.products.filter((p) => p.stock <= 3).length;
    document.getElementById("adminRoot").innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Active Revenue</div><div class="kpi-value">${fmtCurrency(activeRev)}</div><div class="kpi-sub">${db.orders.filter((o) => o.status !== "Cancelled").length} active orders</div></div>
        <div class="kpi-card"><div class="kpi-label">Catalog Pieces</div><div class="kpi-value">${db.products.length}</div><div class="kpi-sub">${lowStock} low stock (&le;3)</div></div>
        <div class="kpi-card"><div class="kpi-label">Inquiries</div><div class="kpi-value">${db.inquiries.length}</div><div class="kpi-sub">Consultations logged</div></div>
        <div class="kpi-card"><div class="kpi-label">SNS Events</div><div class="kpi-value">${db.notifications.length}</div><div class="kpi-sub">SIMULATED_SNS</div></div>
      </div>
      <div class="card mb-3">
        <h3 class="mb-2">Order Dispatch (Triggers Simulated SNS)</h3>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>Order</th><th>Customer</th><th>Total</th><th>Status</th><th>Update</th></tr></thead><tbody>
          ${db.orders.map((o) => `<tr><td class="mono"><strong>${esc(o.order_id)}</strong></td><td>${esc(o.customer_name)}</td><td>${fmtCurrency(o.total)}</td><td><span class="badge ${statusCls(o.status)}">${esc(o.status)}</span></td><td><div class="flex-gap" style="flex-wrap:nowrap;"><select class="form-select" style="width:160px;padding:0.4rem;" data-osel="${esc(o.order_id)}">${ORDER_STATUSES.map((s) => `<option ${s === o.status ? "selected" : ""}>${esc(s)}</option>`).join("")}</select><button class="btn btn-primary btn-sm" data-osave="${esc(o.order_id)}">Update</button></div></td></tr>`).join("")}
        </tbody></table></div>
      </div>
      <div class="card">
        <div class="flex-between mb-2"><h3>Simulated Amazon SNS Event Log</h3><button class="btn btn-accent btn-sm" id="ghTestSnsBtn">Send Test SNS Event</button></div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>Time</th><th>Event</th><th>Subject &amp; Message</th><th>Status</th></tr></thead><tbody>
          ${db.notifications.slice(0, 15).map((n) => `<tr><td class="mono text-xs">${esc((n.timestamp || "").replace("T", " ").slice(0, 19))}</td><td><span class="badge badge-neutral">${esc(n.event_type)}</span></td><td><strong>${esc(n.subject)}</strong><div class="text-xs text-muted">${esc(n.message)}</div></td><td><span class="badge ${statusCls(n.status)}">${esc(n.status)}</span></td></tr>`).join("")}
        </tbody></table></div>
      </div>`;

    document.querySelectorAll("[data-osave]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const oid = btn.dataset.osave;
        const o = db.orders.find((x) => x.order_id === oid);
        const sel = document.querySelector(`[data-osel="${oid}"]`);
        if (!o || !sel) return;
        o.status = sel.value;
        logSns("ORDER_STATUS_UPDATED", `Order ${oid} — ${o.status}`, `Order ${oid} moved to '${o.status}'.`);
        saveDb();
        toast(`Order ${oid} updated to ${o.status} (SNS logged).`, "success");
        renderAdmin();
      })
    );
    document.getElementById("ghTestSnsBtn")?.addEventListener("click", () => {
      logSns("SYSTEM_TEST_NOTIFICATION", "FurnishFusion SNS Test Dispatch", "Manual test event from GitHub Pages live preview.");
      saveDb();
      toast("Test SNS notification logged!", "success");
      renderAdmin();
    });
  }

  /* Router */
  function navigate() {
    const raw = (window.location.hash || "#home").slice(1);
    const [pathPart, queryPart] = raw.split("?");
    const params = new URLSearchParams(queryPart || "");
    const segs = pathPart.split("/");
    let route = segs[0] || "home";
    if (!["home", "catalog", "product", "cart", "orders", "about", "admin"].includes(route)) route = "home";

    document.querySelectorAll(".spa-view").forEach((v) => v.classList.toggle("is-active", v.id === `view-${route}`));
    document.querySelectorAll(".nav-link").forEach((l) => l.classList.toggle("active", l.dataset.route === route));
    document.getElementById("mainNav")?.classList.remove("open");

    if (route === "home") renderHome();
    else if (route === "catalog") {
      catState.category = params.get("category") || "All";
      renderCatalog();
    } else if (route === "product") renderProductDetail(decodeURIComponent(segs[1] || ""));
    else if (route === "cart") renderCart();
    else if (route === "orders") renderOrders(params.get("tab") || "orders");
    else if (route === "admin") renderAdmin();

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* Transitions */
  function initMotion() {
    const bar = document.getElementById("scrollProgress");
    const header = document.getElementById("siteHeader");
    window.addEventListener("scroll", () => {
      const y = window.scrollY;
      header?.classList.toggle("scrolled", y > 12);
      const h = document.documentElement.scrollHeight - window.innerHeight;
      if (bar) bar.style.transform = `scaleX(${h > 0 ? Math.min(1, y / h) : 0})`;
      const hm = document.querySelector(".hero-media");
      const hf = document.querySelector(".hero-floats");
      if (hm && y < 900) { hm.classList.add("is-parallax"); hm.style.setProperty("--parallax-y", `${Math.round(y * 0.24)}px`); }
      if (hf && y < 900) hf.style.transform = `translate3d(0, ${Math.round(y * -0.1)}px, 0)`;
    }, { passive: true });

    // Rotating hero words
    const rotator = document.querySelector(".word-rotator");
    if (rotator) {
      const slots = Array.from(rotator.querySelectorAll(".word-slot"));
      let idx = 0;
      const syncW = (s) => { if (s?.scrollWidth) rotator.style.width = `${Math.ceil(s.scrollWidth) + 6}px`; };
      syncW(slots[0]);
      setInterval(() => {
        const prev = slots[idx];
        idx = (idx + 1) % slots.length;
        const next = slots[idx];
        prev.classList.remove("is-active");
        prev.classList.add("is-exiting");
        next.classList.remove("is-exiting");
        void next.offsetWidth;
        next.classList.add("is-active");
        syncW(next);
        setTimeout(() => prev.classList.remove("is-exiting"), 720);
      }, 2800);
    }

    // Hero count-up stats
    document.querySelectorAll("[data-countup]").forEach((el) => {
      const target = Number(el.dataset.countup || 0);
      const dec = Number(el.dataset.decimals || 0);
      const suf = el.dataset.suffix || "";
      const t0 = performance.now();
      const step = (now) => {
        const p = Math.min(1, (now - t0) / 1100);
        const eased = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
        el.textContent = (target * eased).toFixed(dec) + suf;
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  /* Bootstrap */
  async function boot() {
    await loadDb();
    setupCatalogControls();
    initMotion();

    document.getElementById("mobileMenuBtn")?.addEventListener("click", () => {
      document.getElementById("mainNav")?.classList.toggle("open");
    });

    document.body.addEventListener("click", (e) => {
      const add = e.target.closest("[data-add]");
      if (add) { e.preventDefault(); addToCart(add.dataset.add, add.dataset.finish || "Standard", 1, add); return; }

      const wish = e.target.closest("[data-wish]");
      if (wish) {
        e.preventDefault();
        const pid = wish.dataset.wish;
        const exists = db.wishlistIds.includes(pid);
        db.wishlistIds = exists ? db.wishlistIds.filter((x) => x !== pid) : [...db.wishlistIds, pid];
        saveDb();
        wish.classList.toggle("active", !exists);
        wish.classList.remove("wish-pop"); void wish.offsetWidth; wish.classList.add("wish-pop");
        const svg = wish.querySelector("svg");
        if (svg) { svg.setAttribute("fill", !exists ? "var(--accent)" : "none"); svg.setAttribute("stroke", !exists ? "var(--accent)" : "currentColor"); }
        toast(!exists ? "Saved to wishlist." : "Removed from wishlist.", "success");
        return;
      }

      const tab = e.target.closest("[data-spa-tab]");
      if (tab) {
        const id = tab.dataset.spaTab;
        document.querySelectorAll("[data-spa-tab]").forEach((b) => b.classList.toggle("active", b === tab));
        document.querySelectorAll("#view-orders .tab-pane").forEach((p) => p.classList.toggle("active", p.id === id));
      }
    });

    document.getElementById("demoInquiryForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const id = "INQ-" + Math.random().toString(36).slice(2, 7).toUpperCase();
      const name = document.getElementById("inqName").value.trim();
      const room = document.getElementById("inqRoom").value;
      const budget = document.getElementById("inqBudget").value;
      db.inquiries.unshift({ inquiry_id: id, name, email: document.getElementById("inqEmail").value.trim(), room_type: room, budget, message: document.getElementById("inqMessage").value.trim(), status: "New", created_at: new Date().toISOString() });
      logSns("CUSTOM_INQUIRY_RECEIVED", `Bespoke Inquiry ${id} — ${name}`, `${room} (${budget}) consultation request received.`);
      saveDb();
      const box = document.getElementById("inquirySuccess");
      box.style.display = "block";
      box.textContent = `Reference ${id}: Your request has been logged and a simulated SNS alert dispatched.`;
      e.target.reset();
      toast("Consultation request submitted!", "success");
    });

    document.getElementById("newsletterForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const email = document.getElementById("newsletterEmail").value.trim();
      if (email && !db.newsletter.includes(email)) {
        db.newsletter.push(email);
        logSns("NEWSLETTER_SUBSCRIBED", "New Journal Subscriber", `${email} subscribed.`);
        saveDb();
      }
      document.getElementById("newsletterEmail").value = "";
      toast("Subscribed! Use code WELCOME10 for 10% off $500+.", "success");
    });

    document.getElementById("resetDemoBtn")?.addEventListener("click", async () => {
      await loadDb(true);
      toast("Demo data reset to defaults.", "info");
      renderAdmin();
    });

    window.addEventListener("hashchange", navigate);
    navigate();
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
