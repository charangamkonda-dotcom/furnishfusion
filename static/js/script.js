/* ==========================================================================
   FurnishFusion — Interactive Frontend Application Layer
   Connects every button, filter, form, cart, order tracker, and admin action
   directly to the Flask REST API (DynamoDB / SNS or Local Demo Mode).
   ========================================================================== */

(function () {
  "use strict";

  const fmtCurrency = (val) => {
    const num = Number(val || 0);
    const hasCents = Math.abs(num % 1) > 1e-6;
    return (
      "$" +
      num.toLocaleString("en-US", {
        minimumFractionDigits: hasCents ? 2 : 0,
        maximumFractionDigits: 2,
      })
    );
  };

  const esc = (str) =>
    String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  function toast(message, type = "info") {
    const container = document.getElementById("toastContainer");
    if (!container) return;
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.innerHTML = `<span>${esc(message)}</span>`;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(10px)";
      el.style.transition = "all 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3600);
  }

  async function api(url, options = {}) {
    const config = {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      credentials: "same-origin",
      ...options,
    };
    const res = await fetch(url, config);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function updateBadge(id, count) {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.textContent;
    el.textContent = String(count);
    el.classList.toggle("hidden", !count || count <= 0);
    if (count > 0 && prev !== String(count)) {
      el.classList.remove("badge-pop");
      void el.offsetWidth; // reflow to restart animation
      el.classList.add("badge-pop");
    }
  }

  function statusBadgeClass(status) {
    if (status === "Delivered" || status === "PUBLISHED" || status === "Reviewed") return "badge-sage";
    if (status === "Cancelled" || status === "FAILED") return "badge-danger";
    if (status === "Out for Delivery" || status === "Crafted & Packed" || status === "New") return "badge-accent";
    if (status === "Pending" || status === "SIMULATED") return "badge-amber";
    return "badge-neutral";
  }

  function renderProductCard(p, wishlistSet = new Set(), index = 0) {
    const saved = wishlistSet.has(p.product_id);
    const defaultFinish = p.finishes && p.finishes.length ? p.finishes[0].name : "Default";
    const delayMs = Math.min(index * 55, 360);
    let badgeHtml = "";
    if (p.stock <= 0) {
      badgeHtml = `<span class="product-badge low-stock">Sold Out</span>`;
    } else if (p.stock <= 3) {
      badgeHtml = `<span class="product-badge low-stock">Only ${p.stock} Left</span>`;
    } else if (p.badge) {
      badgeHtml = `<span class="product-badge">${esc(p.badge)}</span>`;
    }
    const swatches = (p.finishes || [])
      .map((f) => `<span class="swatch-dot" style="background-color:${esc(f.hex)};" title="${esc(f.name)}"></span>`)
      .join("");
    const compareHtml =
      p.compare_at_price && p.compare_at_price > p.price
        ? `<span class="price-compare">${fmtCurrency(p.compare_at_price)}</span>`
        : "";

    return `
      <article class="product-card card-enter" style="--reveal-delay:${delayMs}ms;" data-product-id="${esc(p.product_id)}">
        <div class="product-media">
          <a href="/product/${encodeURIComponent(p.product_id)}">
            <img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy">
          </a>
          ${badgeHtml}
          <button type="button" class="wish-btn ${saved ? "active" : ""}" data-wishlist-toggle="${esc(p.product_id)}" aria-label="Save ${esc(p.name)} to wishlist">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="${saved ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
          </button>
        </div>
        <div class="product-body">
          <div class="product-meta-top">
            <span>${esc(p.category)}</span>
            <span class="product-rating">
              <svg viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
              ${Number(p.rating || 5).toFixed(1)}
            </span>
          </div>
          <a href="/product/${encodeURIComponent(p.product_id)}" class="product-title">${esc(p.name)}</a>
          <p class="product-sub">${esc(p.subtitle)}</p>
          <div class="swatch-row">${swatches}</div>
          <div class="product-footer">
            <div class="price-block">
              <span class="price">${fmtCurrency(p.price)}</span>
              ${compareHtml}
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-quick-add="${esc(p.product_id)}" data-finish="${esc(defaultFinish)}" ${p.stock <= 0 ? "disabled" : ""}>
              ${p.stock > 0 ? "Add to Bag" : "Sold Out"}
            </button>
          </div>
        </div>
      </article>
    `;
  }

  function initScrollReveal() {
    if (!("IntersectionObserver" in window)) return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const selectors = [
      ".section-header",
      ".value-item",
      ".room-card",
      ".product-card:not(.card-enter)",
      ".editorial-split .editorial-image",
      ".editorial-split .editorial-copy",
      ".testimonial-card",
      ".specs-card",
      ".kpi-card",
      ".newsletter-inner",
    ];
    const targets = Array.from(document.querySelectorAll(selectors.join(", ")));
    if (!targets.length) return;

    document.body.classList.add("reveal-ready");

    // Stagger siblings inside grids
    targets.forEach((el) => {
      el.classList.add("reveal");
      const parent = el.parentElement;
      if (parent && parent.children.length > 1) {
        const siblings = Array.from(parent.children).filter((c) => c.classList.contains("reveal"));
        const idx = siblings.indexOf(el);
        if (idx > 0) {
          el.style.setProperty("--reveal-delay", `${Math.min(idx * 70, 350)}ms`);
        }
      }
    });

    const observer = new IntersectionObserver(
      (entries, obs) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            obs.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -36px 0px" }
    );

    targets.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.96) {
        el.classList.add("is-visible");
      } else {
        observer.observe(el);
      }
    });
  }

  function prefersReducedMotion() {
    return Boolean(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  /* Kinetic Rotating Word Slot inside Hero Headline */
  function initWordRotator() {
    const rotators = document.querySelectorAll(".word-rotator");
    if (!rotators.length || prefersReducedMotion()) return;

    rotators.forEach((rotator) => {
      const slots = Array.from(rotator.querySelectorAll(".word-slot"));
      if (slots.length < 2) return;
      let current = 0;

      // Dynamically hug the active word width so adjacent words glide smoothly
      const syncWidth = (slot) => {
        if (slot && slot.scrollWidth > 0) {
          rotator.style.width = `${Math.ceil(slot.scrollWidth) + 6}px`;
        }
      };
      syncWidth(slots[current]);
      window.addEventListener("resize", () => syncWidth(slots[current]));

      setInterval(() => {
        const prev = slots[current];
        current = (current + 1) % slots.length;
        const next = slots[current];

        prev.classList.remove("is-active");
        prev.classList.add("is-exiting");
        next.classList.remove("is-exiting");
        void next.offsetWidth;
        next.classList.add("is-active");
        syncWidth(next);

        setTimeout(() => {
          prev.classList.remove("is-exiting");
        }, 720);
      }, 2800);
    });
  }

  /* Masked Word-by-Word Reveal for Editorial Headings */
  function initWordSplitReveals() {
    if (prefersReducedMotion() || !("IntersectionObserver" in window)) return;

    const headings = Array.from(
      document.querySelectorAll(".section-header h2, .editorial-copy h2, .page-hero h1, .newsletter-inner h2")
    ).filter((h) => !h.hasAttribute("data-no-word-split"));

    if (!headings.length) return;

    headings.forEach((h) => {
      const text = (h.textContent || "").trim();
      if (!text || h.children.length > 0) return; // preserve headings with custom spans
      const words = text.split(/\s+/).filter(Boolean);
      h.setAttribute("aria-label", text);
      h.innerHTML = words
        .map(
          (w, i) =>
            `<span class="word-mask" aria-hidden="true"><span class="word-inner" style="--word-delay:${Math.min(i * 65, 520)}ms;">${esc(w)}</span></span>`
        )
        .join(" ");
    });

    const obs = new IntersectionObserver(
      (entries, observer) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("words-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.15, rootMargin: "0px 0px -24px 0px" }
    );

    headings.forEach((h) => {
      const rect = h.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.96) {
        requestAnimationFrame(() => h.classList.add("words-visible"));
      } else {
        obs.observe(h);
      }
    });
  }

  /* Smooth Count-Up Numbers for Hero Stats */
  function initCountUp() {
    const els = Array.from(document.querySelectorAll("[data-countup]"));
    if (!els.length) return;

    const finish = (el) => {
      const target = Number(el.dataset.countup || 0);
      const decimals = Number(el.dataset.decimals || 0);
      const suffix = el.dataset.suffix || "";
      el.textContent = target.toFixed(decimals) + suffix;
    };

    if (prefersReducedMotion()) {
      els.forEach(finish);
      return;
    }

    els.forEach((el) => {
      const target = Number(el.dataset.countup || 0);
      const decimals = Number(el.dataset.decimals || 0);
      const suffix = el.dataset.suffix || "";
      const duration = 1150;
      const start = performance.now();

      const tick = (now) => {
        const progress = Math.min(1, (now - start) / duration);
        // easeOutExpo feel
        const eased = progress === 1 ? 1 : 1 - Math.pow(2, -10 * progress);
        const value = target * eased;
        el.textContent = value.toFixed(decimals) + suffix;
        if (progress < 1) {
          requestAnimationFrame(tick);
        } else {
          finish(el);
        }
      };
      requestAnimationFrame(tick);
    });
  }

  /* Linen Curtain Wipe Reveal for Room & Editorial Images */
  function initCurtainReveals() {
    if (prefersReducedMotion() || !("IntersectionObserver" in window)) return;
    const frames = Array.from(document.querySelectorAll(".room-card, .editorial-image"));
    if (!frames.length) return;
    frames.forEach((el) => el.classList.add("curtain-reveal"));

    const obs = new IntersectionObserver(
      (entries, observer) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.14 }
    );
    frames.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.96) {
        el.classList.add("is-visible");
      } else {
        obs.observe(el);
      }
    });
  }

  /* Smooth Scroll-Driven Parallax on Hero Background & Floating Objects */
  function initParallax() {
    if (prefersReducedMotion()) return;
    const heroMedia = document.querySelector(".hero-media");
    const heroFloats = document.querySelector(".hero-floats");
    if (!heroMedia && !heroFloats) return;

    let ticking = false;
    const update = () => {
      const y = window.scrollY;
      if (heroMedia && y < 900) {
        heroMedia.classList.add("is-parallax");
        heroMedia.style.setProperty("--parallax-y", `${Math.round(y * 0.24)}px`);
      }
      if (heroFloats && y < 900) {
        heroFloats.style.transform = `translate3d(0, ${Math.round(y * -0.1)}px, 0)`;
      }
      ticking = false;
    };

    window.addEventListener(
      "scroll",
      () => {
        if (!ticking) {
          requestAnimationFrame(update);
          ticking = true;
        }
      },
      { passive: true }
    );
  }

  /* Subtle 3D Perspective Tilt on Room & Product Cards */
  function initCardTilt() {
    if (prefersReducedMotion()) return;
    if (window.matchMedia && !window.matchMedia("(hover: hover)").matches) return;

    document.body.addEventListener("pointermove", (e) => {
      const card = e.target.closest(".room-card, .product-card");
      if (!card) return;
      const rect = card.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width - 0.5;
      const y = (e.clientY - rect.top) / rect.height - 0.5;
      card.style.transform = `perspective(900px) rotateX(${(-y * 4).toFixed(2)}deg) rotateY(${(x * 5).toFixed(2)}deg) translateY(-4px)`;
    });

    document.body.addEventListener(
      "pointerleave",
      (e) => {
        const card = e.target.closest?.(".room-card, .product-card");
        if (card) card.style.transform = "";
      },
      true
    );
  }

  /* Moving Fly-to-Bag Arc Object Animation */
  function flyToBag(sourceEl) {
    if (prefersReducedMotion() || !sourceEl) return;
    const bagLink = document.querySelector('a[aria-label="Shopping Bag"]');
    if (!bagLink) return;

    const src = sourceEl.getBoundingClientRect();
    const dst = bagLink.getBoundingClientRect();
    const dot = document.createElement("div");
    dot.className = "fly-token";
    const startX = src.left + src.width / 2 - 9;
    const startY = src.top + src.height / 2 - 9;
    const dx = dst.left + dst.width / 2 - 9 - startX;
    const dy = dst.top + dst.height / 2 - 9 - startY;

    dot.style.left = `${startX}px`;
    dot.style.top = `${startY}px`;
    dot.style.transform = "translate3d(0, 0, 0) scale(1)";
    dot.style.opacity = "1";
    document.body.appendChild(dot);

    requestAnimationFrame(() => {
      dot.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(0.45)`;
      dot.style.opacity = "0.25";
    });
    setTimeout(() => dot.remove(), 760);
  }

  /* Global Header / Tabs / Quick Actions */
  function initGlobals() {
    const header = document.getElementById("siteHeader");
    if (header) {
      let progressBar = header.querySelector(".scroll-progress");
      if (!progressBar) {
        progressBar = document.createElement("div");
        progressBar.className = "scroll-progress";
        progressBar.setAttribute("aria-hidden", "true");
        header.appendChild(progressBar);
      }
      const onScroll = () => {
        header.classList.toggle("scrolled", window.scrollY > 12);
        const docHeight = document.documentElement.scrollHeight - window.innerHeight;
        const pct = docHeight > 0 ? Math.min(1, Math.max(0, window.scrollY / docHeight)) : 0;
        progressBar.style.transform = `scaleX(${pct})`;
      };
      window.addEventListener("scroll", onScroll, { passive: true });
      onScroll();
    }

    initScrollReveal();
    initWordRotator();
    initWordSplitReveals();
    initCountUp();
    initCurtainReveals();
    initParallax();
    initCardTilt();

    const mobileBtn = document.getElementById("mobileMenuBtn");
    const nav = document.getElementById("mainNav");
    if (mobileBtn && nav) {
      mobileBtn.addEventListener("click", () => {
        const open = nav.classList.toggle("open");
        mobileBtn.setAttribute("aria-expanded", String(open));
      });
    }

    // Tabs switcher
    document.querySelectorAll(".tabs").forEach((tabBar) => {
      tabBar.addEventListener("click", (e) => {
        const btn = e.target.closest(".tab-btn");
        if (!btn) return;
        const targetId = btn.dataset.tab;
        tabBar.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const scope = tabBar.parentElement;
        scope.querySelectorAll(".tab-pane").forEach((pane) => {
          pane.classList.toggle("active", pane.id === targetId);
        });
      });
    });

    // Account Dropdown Menu & Sign Out
    const accMenu = document.getElementById("accountMenu");
    const accTrigger = document.getElementById("accountTrigger");
    if (accMenu && accTrigger) {
      accTrigger.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = accMenu.classList.toggle("open");
        accTrigger.setAttribute("aria-expanded", String(isOpen));
      });
      document.addEventListener("click", (e) => {
        if (!accMenu.contains(e.target)) {
          accMenu.classList.remove("open");
          accTrigger.setAttribute("aria-expanded", "false");
        }
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          accMenu.classList.remove("open");
          accTrigger.setAttribute("aria-expanded", "false");
        }
      });
    }

    const logoutBtn = document.getElementById("navLogoutBtn");
    if (logoutBtn) {
      logoutBtn.addEventListener("click", async () => {
        logoutBtn.disabled = true;
        try {
          await api("/api/auth/logout", { method: "POST" });
          toast("Signed out successfully.", "success");
          setTimeout(() => (window.location.href = "/"), 350);
        } catch (err) {
          toast(err.message, "error");
          logoutBtn.disabled = false;
        }
      });
    }

    // Global Newsletter Form
    const newsForm = document.getElementById("newsletterForm");
    if (newsForm) {
      newsForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const emailInput = document.getElementById("newsletterEmail");
        const btn = newsForm.querySelector("button[type='submit']");
        btn.disabled = true;
        try {
          const res = await api("/api/newsletter", {
            method: "POST",
            body: JSON.stringify({ email: emailInput.value.trim() }),
          });
          toast(res.message, "success");
          emailInput.value = "";
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      });
    }

    // Delegated quick-add and wishlist toggles
    document.body.addEventListener("click", async (e) => {
      const addBtn = e.target.closest("[data-quick-add]");
      if (addBtn) {
        e.preventDefault();
        const productId = addBtn.dataset.quickAdd;
        const finish = addBtn.dataset.finish || "";
        addBtn.disabled = true;
        try {
          const res = await api("/api/cart", {
            method: "POST",
            body: JSON.stringify({ product_id: productId, finish, quantity: 1 }),
          });
          updateBadge("navCartCount", res.item_count);
          flyToBag(addBtn);
          toast(res.message || "Added to shopping bag.", "success");
        } catch (err) {
          toast(err.message, "error");
        } finally {
          addBtn.disabled = false;
        }
        return;
      }

      const wishBtn = e.target.closest("[data-wishlist-toggle]");
      if (wishBtn) {
        e.preventDefault();
        const productId = wishBtn.dataset.wishlistToggle;
        try {
          const res = await api("/api/wishlist/toggle", {
            method: "POST",
            body: JSON.stringify({ product_id: productId }),
          });
          updateBadge("navWishlistCount", res.count);
          wishBtn.classList.toggle("active", res.saved);
          wishBtn.classList.remove("wish-pop");
          void wishBtn.offsetWidth;
          wishBtn.classList.add("wish-pop");
          const svg = wishBtn.querySelector("svg");
          if (svg) {
            svg.setAttribute("fill", res.saved ? "var(--accent)" : "none");
            svg.setAttribute("stroke", res.saved ? "var(--accent)" : "currentColor");
          }
          toast(res.message, "success");
          if (document.getElementById("wishlistGrid") && !res.saved) {
            loadWishlist();
          }
        } catch (err) {
          toast(err.message, "error");
        }
      }
    });

    // Hydrate wishlist heart icons on SSR cards
    api("/api/wishlist")
      .then((res) => {
        const set = new Set(res.wishlist_ids || []);
        document.querySelectorAll("[data-wishlist-toggle]").forEach((btn) => {
          const saved = set.has(btn.dataset.wishlistToggle);
          btn.classList.toggle("active", saved);
          const svg = btn.querySelector("svg");
          if (svg && saved) {
            svg.setAttribute("fill", "var(--accent)");
            svg.setAttribute("stroke", "var(--accent)");
          }
        });
      })
      .catch(() => {});
  }

  /* Catalog Page */
  function initCatalogPage(initialCategory, initialQuery) {
    const state = {
      category: initialCategory || "All",
      q: initialQuery || "",
      style: "All",
      material: "All",
      maxPrice: 6000,
      inStock: false,
      sort: "featured",
    };

    const grid = document.getElementById("catalogGrid");
    const empty = document.getElementById("catalogEmpty");
    const countLabel = document.getElementById("catalogCount");
    const searchInput = document.getElementById("catalogSearch");
    const sortSelect = document.getElementById("catalogSort");
    const styleSelect = document.getElementById("filterStyle");
    const materialSelect = document.getElementById("filterMaterial");
    const priceSlider = document.getElementById("filterMaxPrice");
    const priceLabel = document.getElementById("maxPriceLabel");
    const stockCheck = document.getElementById("filterInStock");
    const resetBtn = document.getElementById("resetFiltersBtn");

    async function fetchProducts() {
      const params = new URLSearchParams();
      if (state.category && state.category !== "All") params.set("category", state.category);
      if (state.q) params.set("q", state.q);
      if (state.style !== "All") params.set("style", state.style);
      if (state.material !== "All") params.set("material", state.material);
      if (state.maxPrice < 6000) params.set("max_price", String(state.maxPrice));
      if (state.inStock) params.set("in_stock", "true");
      params.set("sort", state.sort);

      try {
        const res = await api(`/api/products?${params.toString()}`);
        const wishSet = new Set(res.wishlist_ids || []);
        countLabel.textContent = `${res.count} ${res.count === 1 ? "piece" : "pieces"}`;
        if (!res.products.length) {
          grid.innerHTML = "";
          empty.style.display = "block";
        } else {
          empty.style.display = "none";
          grid.innerHTML = res.products.map((p, idx) => renderProductCard(p, wishSet, idx)).join("");
        }
      } catch (err) {
        toast(err.message, "error");
      }
    }

    document.querySelectorAll("#categoryPills .pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#categoryPills .pill-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.category = btn.dataset.category;
        fetchProducts();
      });
    });

    let debounceTimer;
    searchInput.addEventListener("input", () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        state.q = searchInput.value.trim();
        fetchProducts();
      }, 220);
    });

    sortSelect.addEventListener("change", () => {
      state.sort = sortSelect.value;
      fetchProducts();
    });
    styleSelect.addEventListener("change", () => {
      state.style = styleSelect.value;
      fetchProducts();
    });
    materialSelect.addEventListener("change", () => {
      state.material = materialSelect.value;
      fetchProducts();
    });
    priceSlider.addEventListener("input", () => {
      state.maxPrice = Number(priceSlider.value);
      priceLabel.textContent = fmtCurrency(state.maxPrice);
    });
    priceSlider.addEventListener("change", fetchProducts);
    stockCheck.addEventListener("change", () => {
      state.inStock = stockCheck.checked;
      fetchProducts();
    });

    resetBtn.addEventListener("click", () => {
      state.category = "All";
      state.q = "";
      state.style = "All";
      state.material = "All";
      state.maxPrice = 6000;
      state.inStock = false;
      state.sort = "featured";
      searchInput.value = "";
      styleSelect.value = "All";
      materialSelect.value = "All";
      priceSlider.value = "6000";
      priceLabel.textContent = "$6,000";
      stockCheck.checked = false;
      sortSelect.value = "featured";
      document.querySelectorAll("#categoryPills .pill-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.category === "All");
      });
      fetchProducts();
    });

    fetchProducts();
  }

  /* Product Detail Page */
  function initProductPage(maxStock, unitPrice) {
    let selectedFinish = document.getElementById("selectedFinishLabel")?.textContent || "Standard";
    let quantity = 1;
    const qtyVal = document.getElementById("qtyValue");
    const addBtn = document.getElementById("detailAddBtn");

    function refreshBtnLabel() {
      if (addBtn && maxStock > 0) {
        addBtn.textContent = `Add to Bag — ${fmtCurrency(unitPrice * quantity)}`;
      }
    }

    document.querySelectorAll("#finishSelector .finish-option").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#finishSelector .finish-option").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        selectedFinish = btn.dataset.finishName;
        document.getElementById("selectedFinishLabel").textContent = selectedFinish;
      });
    });

    document.getElementById("qtyMinus")?.addEventListener("click", () => {
      if (quantity > 1) {
        quantity--;
        qtyVal.textContent = String(quantity);
        refreshBtnLabel();
      }
    });
    document.getElementById("qtyPlus")?.addEventListener("click", () => {
      if (quantity < Math.max(1, maxStock)) {
        quantity++;
        qtyVal.textContent = String(quantity);
        refreshBtnLabel();
      } else {
        toast(`Only ${maxStock} unit(s) currently available.`, "info");
      }
    });

    addBtn?.addEventListener("click", async () => {
      addBtn.disabled = true;
      try {
        const res = await api("/api/cart", {
          method: "POST",
          body: JSON.stringify({
            product_id: addBtn.dataset.productId,
            finish: selectedFinish,
            quantity,
          }),
        });
        updateBadge("navCartCount", res.item_count);
        flyToBag(addBtn);
        toast(res.message, "success");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        addBtn.disabled = false;
      }
    });

    const revForm = document.getElementById("reviewForm");
    if (revForm) {
      revForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const productId = revForm.dataset.productId;
        const btn = revForm.querySelector("button[type='submit']");
        btn.disabled = true;
        try {
          const res = await api(`/api/products/${encodeURIComponent(productId)}/reviews`, {
            method: "POST",
            body: JSON.stringify({
              author: document.getElementById("revAuthor").value.trim(),
              rating: Number(document.getElementById("revRating").value),
              title: document.getElementById("revTitle").value.trim(),
              comment: document.getElementById("revComment").value.trim(),
            }),
          });
          toast(res.message, "success");
          const list = document.getElementById("reviewsList");
          const noRev = document.getElementById("noReviewsText");
          if (noRev) noRev.remove();
          const stars = "&#9733;".repeat(res.review.rating);
          const itemHtml = `
            <div style="padding: 1rem 0; border-bottom: 1px solid var(--border);">
              <div class="flex-between">
                <strong>${esc(res.review.title)}</strong>
                <span class="stars" style="margin:0;">${stars}</span>
              </div>
              <p class="text-sm mt-1">${esc(res.review.comment)}</p>
              <span class="text-xs text-muted">${esc(res.review.author)} · ${esc(res.review.created_at.slice(0, 10))}</span>
            </div>
          `;
          list.insertAdjacentHTML("afterbegin", itemHtml);
          document.getElementById("detailRatingVal").textContent = Number(res.rating).toFixed(1);
          document.getElementById("detailReviewCount").textContent = String(res.review_count);
          revForm.reset();
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      });
    }
  }

  /* Cart & Checkout Page */
  function initCartPage() {
    let cartState = { items: [], subtotal: 0, item_count: 0 };
    let appliedPromo = null;
    let appliedDiscount = 0;

    const workspace = document.getElementById("cartWorkspace");
    const emptyBox = document.getElementById("cartEmpty");
    const itemsList = document.getElementById("cartItemsList");
    const confirmBox = document.getElementById("orderConfirmation");

    function updateSummary() {
      const subtotal = Number(cartState.subtotal || 0);
      const selectedTier = document.querySelector(".tier-option input:checked");
      const tierLabel = selectedTier?.closest(".tier-option");
      const baseShipping = Number(tierLabel?.dataset.cost || 0);
      const freeThresholdRaw = tierLabel?.dataset.freeThreshold;
      const freeThreshold = freeThresholdRaw !== "" ? Number(freeThresholdRaw) : null;
      const shipping = freeThreshold !== null && subtotal >= freeThreshold ? 0 : baseShipping;

      document.querySelectorAll(".tier-option").forEach((opt) => {
        const c = Number(opt.dataset.cost || 0);
        const ft = opt.dataset.freeThreshold !== "" ? Number(opt.dataset.freeThreshold) : null;
        const effective = ft !== null && subtotal >= ft ? 0 : c;
        opt.querySelector(".tier-price-label").textContent = effective === 0 ? "Free" : fmtCurrency(effective);
        opt.classList.toggle("selected", opt.querySelector("input").checked);
      });

      const discount = appliedPromo ? Math.min(subtotal, appliedDiscount) : 0;
      const taxable = Math.max(0, subtotal - discount);
      const tax = taxable * 0.08;
      const total = taxable + shipping + tax;

      document.getElementById("sumSubtotal").textContent = fmtCurrency(subtotal);
      const discRow = document.getElementById("sumDiscountRow");
      discRow.style.display = discount > 0 ? "flex" : "none";
      document.getElementById("sumPromoCode").textContent = appliedPromo || "";
      document.getElementById("sumDiscount").textContent = "-" + fmtCurrency(discount);
      document.getElementById("sumShipping").textContent = shipping === 0 ? "Free" : fmtCurrency(shipping);
      document.getElementById("sumTax").textContent = fmtCurrency(tax);
      document.getElementById("sumTotal").textContent = fmtCurrency(total);
    }

    function renderCart() {
      updateBadge("navCartCount", cartState.item_count);
      document.getElementById("cartItemCountLabel").textContent = String(cartState.item_count);

      if (!cartState.items.length) {
        workspace.style.display = "none";
        if (confirmBox.style.display !== "block") {
          emptyBox.style.display = "block";
        }
        return;
      }

      emptyBox.style.display = "none";
      workspace.style.display = "grid";

      itemsList.innerHTML = cartState.items
        .map(
          (item) => `
        <div class="cart-item" data-item-key="${esc(item.item_key)}">
          <img src="${esc(item.image)}" alt="${esc(item.name)}">
          <div>
            <a href="/product/${encodeURIComponent(item.product_id)}" style="font-family:var(--font-display);font-size:1.25rem;font-weight:600;">${esc(item.name)}</a>
            <div class="text-xs text-muted">${esc(item.category)} · Finish: <strong>${esc(item.finish)}</strong></div>
            <div class="text-sm mt-1">${fmtCurrency(item.price)} each</div>
          </div>
          <div class="cart-item-actions" style="text-align:right;">
            <div style="font-weight:700;margin-bottom:0.45rem;">${fmtCurrency(item.line_total)}</div>
            <div class="flex-gap" style="justify-content:flex-end;">
              <div class="qty-stepper">
                <button type="button" data-cart-qty="${item.quantity - 1}" data-key="${esc(item.item_key)}">&minus;</button>
                <span>${item.quantity}</span>
                <button type="button" data-cart-qty="${item.quantity + 1}" data-key="${esc(item.item_key)}">+</button>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" data-cart-remove="${esc(item.item_key)}" aria-label="Remove item">Remove</button>
            </div>
          </div>
        </div>
      `
        )
        .join("");
      updateSummary();
    }

    async function loadCart() {
      try {
        cartState = await api("/api/cart");
        renderCart();
      } catch (err) {
        toast(err.message, "error");
      }
    }

    itemsList.addEventListener("click", async (e) => {
      const qtyBtn = e.target.closest("[data-cart-qty]");
      if (qtyBtn) {
        const key = qtyBtn.dataset.key;
        const newQty = Number(qtyBtn.dataset.cartQty);
        try {
          cartState = await api(`/api/cart/${encodeURIComponent(key)}`, {
            method: "PUT",
            body: JSON.stringify({ quantity: newQty }),
          });
          appliedPromo = null;
          appliedDiscount = 0;
          renderCart();
        } catch (err) {
          toast(err.message, "error");
        }
        return;
      }
      const remBtn = e.target.closest("[data-cart-remove]");
      if (remBtn) {
        const key = remBtn.dataset.cartRemove;
        try {
          cartState = await api(`/api/cart/${encodeURIComponent(key)}`, { method: "DELETE" });
          appliedPromo = null;
          appliedDiscount = 0;
          renderCart();
          toast("Removed from bag.", "info");
        } catch (err) {
          toast(err.message, "error");
        }
      }
    });

    document.querySelectorAll(".tier-option input").forEach((radio) => {
      radio.addEventListener("change", updateSummary);
    });

    document.getElementById("applyPromoBtn")?.addEventListener("click", async () => {
      const code = document.getElementById("promoInput").value.trim();
      if (!code) return;
      try {
        const res = await api("/api/cart/promo", {
          method: "POST",
          body: JSON.stringify({ code, subtotal: cartState.subtotal }),
        });
        appliedPromo = res.promo.code;
        appliedDiscount = res.discount;
        document.getElementById("promoMessage").innerHTML = `<span style="color:var(--sage);font-weight:600;">${esc(res.message)}</span>`;
        updateSummary();
        toast(res.message, "success");
      } catch (err) {
        appliedPromo = null;
        appliedDiscount = 0;
        document.getElementById("promoMessage").innerHTML = `<span style="color:var(--danger);">${esc(err.message)}</span>`;
        updateSummary();
      }
    });

    document.getElementById("checkoutForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = document.getElementById("placeOrderBtn");
      btn.disabled = true;
      btn.textContent = "Confirming Order...";
      try {
        const payload = {
          customer_email: document.getElementById("shipEmail").value.trim(),
          delivery_tier: document.querySelector(".tier-option input:checked")?.value || "standard",
          promo_code: appliedPromo,
          notes: document.getElementById("shipNotes").value.trim(),
          shipping_address: {
            full_name: document.getElementById("shipName").value.trim(),
            phone: document.getElementById("shipPhone").value.trim(),
            line1: document.getElementById("shipLine1").value.trim(),
            city: document.getElementById("shipCity").value.trim(),
            state: document.getElementById("shipState").value.trim(),
            postal_code: document.getElementById("shipPostal").value.trim(),
            country: document.getElementById("shipCountry").value.trim(),
          },
        };
        const res = await api("/api/orders", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        updateBadge("navCartCount", 0);
        workspace.style.display = "none";
        emptyBox.style.display = "none";
        confirmBox.style.display = "block";
        document.getElementById("confirmOrderTitle").textContent = `Order ${res.order.order_id} Confirmed`;
        document.getElementById("confirmOrderDesc").textContent =
          `Total ${fmtCurrency(res.order.total)} · ${res.order.delivery_label} (${res.order.delivery_eta}).`;
        document.getElementById("confirmSnsBox").innerHTML = `
          <strong>SNS Notification Event:</strong> ${esc(res.notification.event_type)}<br>
          <span class="text-sm">${esc(res.notification.message)}</span><br>
          <span class="text-xs mono text-muted">Channel: ${esc(res.notification.channel)} · Message ID: ${esc(res.notification.aws_message_id)}</span>
        `;
        toast(res.message, "success");
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "Place Order & Notify";
      }
    });

    loadCart();
  }

  /* Orders & Wishlist Page */
  async function loadWishlist() {
    const grid = document.getElementById("wishlistGrid");
    const empty = document.getElementById("wishlistEmpty");
    if (!grid) return;
    try {
      const res = await api("/api/wishlist");
      const set = new Set(res.wishlist_ids || []);
      if (!res.products.length) {
        grid.innerHTML = "";
        empty.style.display = "block";
      } else {
        empty.style.display = "none";
        grid.innerHTML = res.products.map((p, idx) => renderProductCard(p, set, idx)).join("");
      }
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function initOrdersPage() {
    const listEl = document.getElementById("ordersList");
    const flow = ["Pending", "Confirmed", "Crafted & Packed", "Out for Delivery", "Delivered"];

    async function loadOrders() {
      try {
        const res = await api("/api/orders");
        if (!res.orders.length) {
          listEl.innerHTML = `
            <div class="empty-state">
              <h3>No orders yet</h3>
              <p>Once you place an order, its fulfillment timeline and SNS confirmation details will appear here.</p>
              <a href="/catalog" class="btn btn-primary">Explore Collection</a>
            </div>
          `;
          return;
        }
        listEl.innerHTML = res.orders
          .map((o) => {
            const idx = flow.indexOf(o.status);
            const timelineHtml =
              o.status === "Cancelled"
                ? `<div class="alert alert-danger mt-2 mb-1">This order was cancelled and inventory has been restored.</div>`
                : `<div class="timeline">${flow
                    .map((step, i) => {
                      const cls = i < idx ? "done" : i === idx ? "current" : "";
                      return `<div class="timeline-step ${cls}">${esc(step)}</div>`;
                    })
                    .join("")}</div>`;

            const itemsHtml = (o.items || [])
              .map(
                (i) => `
              <div class="flex-between" style="padding:0.5rem 0;border-bottom:1px solid var(--border);">
                <div class="flex-gap">
                  <img src="${esc(i.image)}" alt="${esc(i.name)}" class="table-thumb">
                  <div>
                    <strong>${esc(i.name)}</strong>
                    <div class="text-xs text-muted">${esc(i.finish)} · Qty ${i.quantity}</div>
                  </div>
                </div>
                <strong>${fmtCurrency(i.price * i.quantity)}</strong>
              </div>
            `
              )
              .join("");

            const canCancel = o.status === "Pending" || o.status === "Confirmed";
            return `
            <div class="card mb-3">
              <div class="flex-between">
                <div>
                  <span class="mono text-muted text-xs">${esc(o.created_at.slice(0, 10))}</span>
                  <h3 class="mt-1">Order ${esc(o.order_id)}</h3>
                </div>
                <div class="flex-gap">
                  <span class="badge ${statusBadgeClass(o.status)}">${esc(o.status)}</span>
                  <strong style="font-size:1.12rem;">${fmtCurrency(o.total)}</strong>
                </div>
              </div>
              ${timelineHtml}
              <div class="mt-2">${itemsHtml}</div>
              <div class="flex-between mt-2">
                <span class="text-xs text-muted">
                  ${esc(o.delivery_label || "Standard Delivery")} → ${esc(o.shipping_address?.city || "")}, ${esc(o.shipping_address?.state || "")}
                </span>
                ${canCancel ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-order="${esc(o.order_id)}">Cancel Order</button>` : ""}
              </div>
            </div>
          `;
          })
          .join("");
      } catch (err) {
        toast(err.message, "error");
      }
    }

    listEl.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-cancel-order]");
      if (!btn) return;
      const oid = btn.dataset.cancelOrder;
      if (!confirm(`Cancel order ${oid}? Stock will be restored automatically.`)) return;
      btn.disabled = true;
      try {
        const res = await api(`/api/orders/${encodeURIComponent(oid)}/cancel`, { method: "POST" });
        toast(res.message, "success");
        loadOrders();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
      }
    });

    loadOrders();
    loadWishlist();

    if (window.location.hash === "#wishlist") {
      document.querySelector('[data-tab="wishlistTab"]')?.click();
    }
  }

  /* About & Consultation Page */
  function initAboutPage() {
    const form = document.getElementById("inquiryForm");
    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector("button[type='submit']");
      btn.disabled = true;
      try {
        const res = await api("/api/inquiries", {
          method: "POST",
          body: JSON.stringify({
            name: document.getElementById("inqName").value.trim(),
            email: document.getElementById("inqEmail").value.trim(),
            phone: document.getElementById("inqPhone").value.trim(),
            room_type: document.getElementById("inqRoom").value,
            budget: document.getElementById("inqBudget").value,
            message: document.getElementById("inqMessage").value.trim(),
          }),
        });
        const box = document.getElementById("inquirySuccess");
        box.style.display = "block";
        box.innerHTML = `<strong>Reference ${esc(res.inquiry.inquiry_id)}:</strong> ${esc(res.message)}<br><span class="text-xs mono">SNS Event: ${esc(res.notification.channel)} · ${esc(res.notification.aws_message_id)}</span>`;
        form.reset();
        toast("Consultation request submitted.", "success");
      } catch (err) {
        toast(err.message, "error");
      } finally {
        btn.disabled = false;
      }
    });
  }

  /* Auth Page */
  function initAuthPage() {
    const showErr = (id, msg) => {
      const box = document.getElementById(id);
      if (!box) return;
      if (msg) {
        box.textContent = msg;
        box.style.display = "block";
      } else {
        box.style.display = "none";
      }
    };

    // Show / Hide password toggles
    document.querySelectorAll("[data-toggle-pw]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.togglePw);
        if (!input) return;
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        btn.textContent = showing ? "Show" : "Hide";
        btn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
      });
    });

    // Live password strength indicator
    const pwInput = document.getElementById("regPassword");
    const pwBar = document.getElementById("regStrengthBar");
    const pwText = document.getElementById("regStrengthText");
    pwInput?.addEventListener("input", () => {
      const val = pwInput.value;
      let score = 0;
      if (val.length >= 6) score++;
      if (val.length >= 10) score++;
      if (/[A-Z]/.test(val) && /[0-9]/.test(val)) score++;
      if (/[^A-Za-z0-9]/.test(val)) score++;
      const labels = ["Too short", "Weak", "Fair", "Good", "Strong"];
      const colors = ["#9f3932", "#c95b45", "#c78b35", "#5f7c63", "#4a5d4e"];
      const pct = val.length === 0 ? 0 : Math.max(15, (score / 4) * 100);
      if (pwBar) {
        pwBar.style.width = `${pct}%`;
        pwBar.style.backgroundColor = colors[score];
      }
      if (pwText) {
        pwText.textContent = val.length === 0 ? "Use 6+ characters with letters & numbers" : `Strength: ${labels[score]}`;
      }
    });

    // Quick Demo Accounts fill
    document.querySelectorAll("[data-fill-email]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.getElementById("loginEmail").value = btn.dataset.fillEmail;
        document.getElementById("loginPassword").value = btn.dataset.fillPass;
        showErr("loginError", "");
        toast("Demo credentials filled — click Sign In.", "info");
      });
    });

    // Forgot password panel
    const forgotToggle = document.getElementById("forgotToggleBtn");
    const forgotForm = document.getElementById("forgotForm");
    forgotToggle?.addEventListener("click", () => {
      const showing = forgotForm.style.display !== "none";
      forgotForm.style.display = showing ? "none" : "block";
      if (!showing) {
        document.getElementById("forgotEmail").value = document.getElementById("loginEmail").value.trim();
      }
    });
    forgotForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const status = document.getElementById("forgotStatus");
      try {
        const res = await api("/api/auth/forgot", {
          method: "POST",
          body: JSON.stringify({ email: document.getElementById("forgotEmail").value.trim() }),
        });
        status.style.color = "var(--sage)";
        status.textContent = res.message;
        toast("Password reset link dispatched (simulated).", "success");
      } catch (err) {
        status.style.color = "var(--danger)";
        status.textContent = err.message;
      }
    });

    // Sign In submit
    document.getElementById("loginForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      showErr("loginError", "");
      const btn = document.getElementById("loginSubmitBtn");
      btn.disabled = true;
      btn.textContent = "Signing in...";
      try {
        const res = await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({
            email: document.getElementById("loginEmail").value.trim(),
            password: document.getElementById("loginPassword").value,
            remember_me: Boolean(document.getElementById("loginRemember")?.checked),
          }),
        });
        toast(res.message, "success");
        const dest = res.user.role === "admin" ? "/admin" : "/";
        setTimeout(() => (window.location.href = dest), 400);
      } catch (err) {
        showErr("loginError", err.message);
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "Sign In";
      }
    });

    // Create Account submit
    document.getElementById("registerForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      showErr("registerError", "");
      const password = document.getElementById("regPassword").value;
      const confirmPw = document.getElementById("regPasswordConfirm")?.value ?? password;
      if (password !== confirmPw) {
        showErr("registerError", "Passwords do not match.");
        return;
      }
      const btn = document.getElementById("registerSubmitBtn");
      btn.disabled = true;
      btn.textContent = "Creating account...";
      try {
        const res = await api("/api/auth/register", {
          method: "POST",
          body: JSON.stringify({
            name: document.getElementById("regName").value.trim(),
            email: document.getElementById("regEmail").value.trim(),
            password,
            remember_me: true,
          }),
        });
        toast(res.message, "success");
        setTimeout(() => (window.location.href = "/"), 400);
      } catch (err) {
        showErr("registerError", err.message);
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "Create Account";
      }
    });
  }

  /* Studio Admin Console */
  function initAdminPage(orderStatuses = []) {
    const quickLoginBtn = document.getElementById("quickAdminLoginBtn");
    if (quickLoginBtn) {
      quickLoginBtn.addEventListener("click", async () => {
        quickLoginBtn.disabled = true;
        try {
          await api("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({
              email: "admin@furnishfusion.studio",
              password: "Admin@2026",
            }),
          });
          toast("Signed in as Curator Admin.", "success");
          setTimeout(() => window.location.reload(), 350);
        } catch (err) {
          toast(err.message, "error");
          quickLoginBtn.disabled = false;
        }
      });
      return;
    }

    if (!document.getElementById("adminProductsBody")) return;

    let cachedProducts = [];
    const modal = document.getElementById("productModal");
    const form = document.getElementById("productForm");

    const openModal = (product = null) => {
      document.getElementById("productModalTitle").textContent = product ? `Edit: ${product.name}` : "Add Furniture Piece";
      document.getElementById("prodId").value = product?.product_id || "";
      document.getElementById("prodName").value = product?.name || "";
      document.getElementById("prodSku").value = product?.sku || "";
      document.getElementById("prodSubtitle").value = product?.subtitle || "";
      document.getElementById("prodCategory").value = product?.category || "Living Room";
      document.getElementById("prodStyle").value = product?.style || "Scandinavian";
      document.getElementById("prodMaterial").value = product?.primary_material || "White Oak";
      document.getElementById("prodImage").value = product?.image || "/static/images/sofa_boucle.jpg";
      document.getElementById("prodPrice").value = product?.price || "";
      document.getElementById("prodStock").value = product?.stock ?? 5;
      document.getElementById("prodDescription").value = product?.description || "";
      document.getElementById("prodFeatured").checked = Boolean(product?.featured);
      document.getElementById("prodBestseller").checked = Boolean(product?.bestseller);
      modal.classList.add("open");
      modal.setAttribute("aria-hidden", "false");
    };

    const closeModal = () => {
      modal.classList.remove("open");
      modal.setAttribute("aria-hidden", "true");
    };

    document.getElementById("addProductBtn").addEventListener("click", () => openModal(null));
    document.getElementById("closeProductModal").addEventListener("click", closeModal);
    document.getElementById("cancelProductModal").addEventListener("click", closeModal);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });

    async function loadOverview() {
      const res = await api("/api/admin/overview");
      const m = res.metrics;
      document.getElementById("kpiRevenue").textContent = fmtCurrency(m.total_revenue);
      document.getElementById("kpiActiveOrders").textContent = String(m.active_order_count);
      document.getElementById("kpiProducts").textContent = String(m.product_count);
      document.getElementById("kpiLowStock").textContent = String(m.low_stock_count);
      document.getElementById("kpiInquiries").textContent = String(m.inquiry_count);
      document.getElementById("kpiPendingInq").textContent = String(m.pending_inquiries);
      document.getElementById("kpiNotifications").textContent = String(m.notification_count);
      document.getElementById("kpiSnsChannel").textContent = res.system.sns_channel;
    }

    async function loadProducts() {
      const res = await api("/api/products");
      cachedProducts = res.products;
      const tbody = document.getElementById("adminProductsBody");
      tbody.innerHTML = res.products
        .map((p) => {
          const stockCls = p.stock <= 0 ? "badge-danger" : p.stock <= 3 ? "badge-amber" : "badge-sage";
          return `
          <tr>
            <td>
              <div class="flex-gap" style="flex-wrap:nowrap;">
                <img src="${esc(p.image)}" alt="${esc(p.name)}" class="table-thumb">
                <div>
                  <strong>${esc(p.name)}</strong>
                  <div class="text-xs text-muted">${esc(p.maker)}</div>
                </div>
              </div>
            </td>
            <td class="mono">${esc(p.sku)}</td>
            <td>${esc(p.category)}</td>
            <td><strong>${fmtCurrency(p.price)}</strong></td>
            <td><span class="badge ${stockCls}">${p.stock} units</span></td>
            <td>${Number(p.rating || 5).toFixed(1)} (${p.review_count || 0})</td>
            <td>
              <div class="flex-gap" style="flex-wrap:nowrap;">
                <button type="button" class="btn btn-ghost btn-sm" data-edit-prod="${esc(p.product_id)}">Edit</button>
                <button type="button" class="btn btn-danger btn-sm" data-del-prod="${esc(p.product_id)}">Delete</button>
              </div>
            </td>
          </tr>
        `;
        })
        .join("");
    }

    async function loadOrders() {
      const res = await api("/api/orders?scope=all");
      const tbody = document.getElementById("adminOrdersBody");
      tbody.innerHTML = res.orders
        .map((o) => {
          const options = orderStatuses
            .map((s) => `<option value="${esc(s)}" ${s === o.status ? "selected" : ""}>${esc(s)}</option>`)
            .join("");
          return `
          <tr>
            <td class="mono"><strong>${esc(o.order_id)}</strong><div class="text-xs text-muted">${esc(o.created_at.slice(0, 10))}</div></td>
            <td>${esc(o.customer_name)}<div class="text-xs text-muted">${esc(o.customer_email)}</div></td>
            <td>${(o.items || []).reduce((sum, i) => sum + Number(i.quantity || 1), 0)} item(s)</td>
            <td><strong>${fmtCurrency(o.total)}</strong></td>
            <td><span class="badge ${statusBadgeClass(o.status)}">${esc(o.status)}</span></td>
            <td>
              <div class="flex-gap" style="flex-wrap:nowrap;">
                <select class="form-select" style="width:170px;padding:0.42rem 0.65rem;font-size:0.82rem;" data-order-status="${esc(o.order_id)}">${options}</select>
                <button type="button" class="btn btn-primary btn-sm" data-save-order-status="${esc(o.order_id)}">Update</button>
              </div>
            </td>
          </tr>
        `;
        })
        .join("");
    }

    async function loadInquiries() {
      const res = await api("/api/inquiries");
      const box = document.getElementById("adminInquiriesList");
      if (!res.inquiries.length) {
        box.innerHTML = `<p class="text-muted">No consultation inquiries yet.</p>`;
        return;
      }
      box.innerHTML = res.inquiries
        .map(
          (i) => `
        <div class="card mb-2">
          <div class="flex-between">
            <div>
              <span class="mono text-xs text-muted">${esc(i.inquiry_id)} · ${esc(i.created_at.slice(0, 10))}</span>
              <h4 class="mt-1">${esc(i.name)} — ${esc(i.room_type)} (${esc(i.budget)})</h4>
              <span class="text-xs text-muted">${esc(i.email)} ${i.phone ? "· " + esc(i.phone) : ""}</span>
            </div>
            <span class="badge ${statusBadgeClass(i.status)}">${esc(i.status)}</span>
          </div>
          <p class="mt-2 text-sm">${esc(i.message)}</p>
          <div class="flex-gap mt-2">
            <input type="text" class="form-control" style="flex:1 1 260px;padding:0.5rem 0.8rem;" data-inq-note="${esc(i.inquiry_id)}" value="${esc(i.curator_note || "")}" placeholder="Curator response note...">
            <select class="form-select" style="width:140px;padding:0.5rem 0.65rem;" data-inq-status="${esc(i.inquiry_id)}">
              <option value="New" ${i.status === "New" ? "selected" : ""}>New</option>
              <option value="Reviewed" ${i.status === "Reviewed" ? "selected" : ""}>Reviewed</option>
              <option value="Scheduled" ${i.status === "Scheduled" ? "selected" : ""}>Scheduled</option>
              <option value="Closed" ${i.status === "Closed" ? "selected" : ""}>Closed</option>
            </select>
            <button type="button" class="btn btn-primary btn-sm" data-save-inq="${esc(i.inquiry_id)}">Save</button>
          </div>
        </div>
      `
        )
        .join("");
    }

    async function loadSnsLogs() {
      const res = await api("/api/notifications?limit=40");
      const tbody = document.getElementById("adminSnsBody");
      tbody.innerHTML = res.notifications
        .map(
          (n) => `
        <tr>
          <td class="mono text-xs">${esc((n.timestamp || "").replace("T", " ").slice(0, 19))}</td>
          <td><span class="badge badge-neutral">${esc(n.event_type)}</span></td>
          <td><strong>${esc(n.subject)}</strong><div class="text-xs text-muted">${esc(n.message)}</div></td>
          <td><span class="badge ${statusBadgeClass(n.status)}">${esc(n.status)}</span></td>
          <td class="mono text-xs">${esc(n.aws_message_id || "—")}</td>
        </tr>
      `
        )
        .join("");
    }

    async function refreshAll() {
      try {
        await Promise.all([loadOverview(), loadProducts(), loadOrders(), loadInquiries(), loadSnsLogs()]);
      } catch (err) {
        toast(err.message, "error");
      }
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const id = document.getElementById("prodId").value;
      const payload = {
        name: document.getElementById("prodName").value.trim(),
        sku: document.getElementById("prodSku").value.trim(),
        subtitle: document.getElementById("prodSubtitle").value.trim(),
        category: document.getElementById("prodCategory").value,
        style: document.getElementById("prodStyle").value,
        primary_material: document.getElementById("prodMaterial").value,
        image: document.getElementById("prodImage").value,
        price: Number(document.getElementById("prodPrice").value),
        stock: Number(document.getElementById("prodStock").value),
        description: document.getElementById("prodDescription").value.trim(),
        featured: document.getElementById("prodFeatured").checked,
        bestseller: document.getElementById("prodBestseller").checked,
      };
      try {
        if (id) {
          const res = await api(`/api/products/${encodeURIComponent(id)}`, {
            method: "PUT",
            body: JSON.stringify(payload),
          });
          toast(res.message, "success");
        } else {
          const res = await api("/api/products", {
            method: "POST",
            body: JSON.stringify(payload),
          });
          toast(res.message, "success");
        }
        closeModal();
        refreshAll();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    document.getElementById("adminProductsBody").addEventListener("click", async (e) => {
      const editBtn = e.target.closest("[data-edit-prod]");
      if (editBtn) {
        const prod = cachedProducts.find((p) => p.product_id === editBtn.dataset.editProd);
        if (prod) openModal(prod);
        return;
      }
      const delBtn = e.target.closest("[data-del-prod]");
      if (delBtn) {
        const pid = delBtn.dataset.delProd;
        if (!confirm("Permanently remove this furniture piece from the marketplace?")) return;
        try {
          const res = await api(`/api/products/${encodeURIComponent(pid)}`, { method: "DELETE" });
          toast(res.message, "success");
          refreshAll();
        } catch (err) {
          toast(err.message, "error");
        }
      }
    });

    document.getElementById("adminOrdersBody").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-save-order-status]");
      if (!btn) return;
      const oid = btn.dataset.saveOrderStatus;
      const sel = document.querySelector(`[data-order-status="${oid}"]`);
      try {
        const res = await api(`/api/orders/${encodeURIComponent(oid)}/status`, {
          method: "PUT",
          body: JSON.stringify({ status: sel.value }),
        });
        toast(`${res.message} (SNS dispatched)`, "success");
        refreshAll();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    document.getElementById("adminInquiriesList").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-save-inq]");
      if (!btn) return;
      const id = btn.dataset.saveInq;
      const note = document.querySelector(`[data-inq-note="${id}"]`).value.trim();
      const status = document.querySelector(`[data-inq-status="${id}"]`).value;
      try {
        const res = await api(`/api/inquiries/${encodeURIComponent(id)}`, {
          method: "PUT",
          body: JSON.stringify({ status, curator_note: note }),
        });
        toast(res.message, "success");
        refreshAll();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    document.getElementById("sendTestSnsBtn")?.addEventListener("click", async () => {
      try {
        const res = await api("/api/notifications/test", {
          method: "POST",
          body: JSON.stringify({ message: "Verification event from FurnishFusion Studio Console." }),
        });
        toast(res.message, "success");
        refreshAll();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    refreshAll();
  }

  document.addEventListener("DOMContentLoaded", initGlobals);

  window.FFApp = {
    initCatalogPage,
    initProductPage,
    initCartPage,
    initOrdersPage,
    initAboutPage,
    initAuthPage,
    initAdminPage,
  };
})();
