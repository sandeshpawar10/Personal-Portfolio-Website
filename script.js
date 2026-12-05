document.addEventListener("DOMContentLoaded", () => {
    const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

    // ===== APPLE FLUID INTERFACE PHYSICS HELPERS =====

    /**
     * Apple momentum projection (WWDC Designing Fluid Interfaces).
     * Projects where an element will rest given release velocity in px/s.
     */
    function project(initialVelocity, decelerationRate = 0.998) {
        return (initialVelocity / 1000) * decelerationRate / (1 - decelerationRate);
    }

    /**
     * Progressive edge resistance for overscroll / overdrag beyond a boundary.
     */
    function rubberband(overshoot, dimension, constant = 0.55) {
        const safeDim = Math.max(1, dimension);
        return (overshoot * safeDim * constant) / (safeDim + constant * Math.abs(overshoot));
    }

    function clamp(val, min, max) {
        return Math.min(max, Math.max(min, val));
    }

    /**
     * Interruptible spring parameterized by Apple's (dampingRatio, response).
     * Calling setTarget() mid-flight preserves the current value and blends velocity.
     */
    function createSpring({
        value = 0,
        damping = 1.0,
        response = 0.35,
        precision = 0.001,
        onUpdate,
        onRest
    }) {
        let current = value;
        let target = value;
        let velocity = 0;
        let rafId = null;
        let lastTime = null;
        let currentDamping = damping;
        let currentResponse = response;

        function step(now) {
            if (lastTime === null) {
                lastTime = now;
                rafId = requestAnimationFrame(step);
                return;
            }

            const rawDt = (now - lastTime) / 1000;
            lastTime = now;
            const dt = Math.min(rawDt, 0.032);

            const omega = (2 * Math.PI) / Math.max(0.05, currentResponse);
            const stiffness = omega * omega;
            const dampingCoeff = 2 * currentDamping * omega;

            // Sub-step integration for stability across 60Hz-144Hz displays
            const substeps = 2;
            const subDt = dt / substeps;
            for (let i = 0; i < substeps; i++) {
                const displacement = current - target;
                const acceleration = -stiffness * displacement - dampingCoeff * velocity;
                velocity += acceleration * subDt;
                current += velocity * subDt;
            }

            onUpdate?.(current, velocity);

            const isSettled =
                Math.abs(current - target) < precision &&
                Math.abs(velocity) < precision * 10;

            if (isSettled) {
                current = target;
                velocity = 0;
                rafId = null;
                lastTime = null;
                onUpdate?.(current, 0);
                onRest?.();
                return;
            }

            rafId = requestAnimationFrame(step);
        }

        return {
            get value() {
                return current;
            },
            get velocity() {
                return velocity;
            },
            setImmediate(nextValue) {
                if (rafId !== null) {
                    cancelAnimationFrame(rafId);
                    rafId = null;
                }
                lastTime = null;
                current = nextValue;
                target = nextValue;
                velocity = 0;
                onUpdate?.(current, 0);
            },
            setTarget(nextTarget, options = {}) {
                target = nextTarget;
                if (typeof options.damping === "number") currentDamping = options.damping;
                if (typeof options.response === "number") currentResponse = options.response;
                if (typeof options.velocity === "number") velocity = options.velocity;

                if (reducedMotionQuery.matches) {
                    this.setImmediate(target);
                    onRest?.();
                    return;
                }

                if (rafId === null) {
                    lastTime = null;
                    rafId = requestAnimationFrame(step);
                }
            },
            stop() {
                if (rafId !== null) {
                    cancelAnimationFrame(rafId);
                    rafId = null;
                }
                lastTime = null;
                velocity = 0;
            }
        };
    }

    /**
     * Tracks a rolling ~100ms window of pointer samples for accurate release velocity (px/s).
     */
    function createVelocityTracker() {
        const samples = [];
        return {
            add(x, y) {
                const now = performance.now();
                samples.push({ x, y, t: now });
                while (samples.length > 2 && now - samples[0].t > 100) {
                    samples.shift();
                }
            },
            getVelocity() {
                if (samples.length < 2) return { vx: 0, vy: 0 };
                const first = samples[0];
                const last = samples[samples.length - 1];
                const dt = (last.t - first.t) / 1000;
                if (dt <= 0.001) return { vx: 0, vy: 0 };
                return {
                    vx: (last.x - first.x) / dt,
                    vy: (last.y - first.y) / dt
                };
            },
            reset() {
                samples.length = 0;
            }
        };
    }

    // ===== SCROLL REVEAL ENTRANCE =====
    const animatedEls = document.querySelectorAll(".animate");
    if (reducedMotionQuery.matches) {
        animatedEls.forEach((el) => el.classList.add("reveal"));
    } else {
        const revealObserver = new IntersectionObserver(
            (entries, observer) => {
                entries.forEach((entry) => {
                    if (entry.isIntersecting) {
                        entry.target.classList.add("reveal");
                        observer.unobserve(entry.target);
                    }
                });
            },
            { threshold: 0.05, rootMargin: "0px 0px -20px 0px" }
        );
        animatedEls.forEach((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.top < window.innerHeight * 0.95) {
                el.classList.add("reveal");
            } else {
                revealObserver.observe(el);
            }
        });
    }

    // ===== SPRING-DRIVEN SEGMENTED NAV PILL =====
    const navLinksWrap = document.querySelector(".nav-links");
    const navIndicator = document.querySelector(".nav-indicator");
    const navLinks = Array.from(document.querySelectorAll(".nav-links a"));
    const trackedSections = navLinks
        .map((link) => document.getElementById(link.getAttribute("href").slice(1)))
        .filter(Boolean);

    if (navLinksWrap && navIndicator && navLinks.length > 0) {
        let indicatorState = { x: 0, y: 0, w: 0, h: 0, initialized: false };

        function renderIndicator() {
            navIndicator.style.transform = `translate3d(${indicatorState.x}px, ${indicatorState.y}px, 0)`;
            navIndicator.style.width = `${indicatorState.w}px`;
            navIndicator.style.height = `${indicatorState.h}px`;
        }

        const xSpring = createSpring({
            damping: 1.0,
            response: 0.32,
            precision: 0.2,
            onUpdate: (v) => {
                indicatorState.x = v;
                renderIndicator();
            }
        });
        const ySpring = createSpring({
            damping: 1.0,
            response: 0.32,
            precision: 0.2,
            onUpdate: (v) => {
                indicatorState.y = v;
                renderIndicator();
            }
        });
        const wSpring = createSpring({
            damping: 1.0,
            response: 0.32,
            precision: 0.2,
            onUpdate: (v) => {
                indicatorState.w = v;
                renderIndicator();
            }
        });

        function moveIndicatorTo(link, immediate = false) {
            if (!link) return;
            const x = link.offsetLeft;
            const y = link.offsetTop;
            const w = link.offsetWidth;
            const h = link.offsetHeight;
            indicatorState.h = h;

            if (!indicatorState.initialized || immediate) {
                indicatorState.initialized = true;
                navIndicator.style.opacity = "1";
                xSpring.setImmediate(x);
                ySpring.setImmediate(y);
                wSpring.setImmediate(w);
                renderIndicator();
                return;
            }

            xSpring.setTarget(x);
            ySpring.setTarget(y);
            wSpring.setTarget(w);
        }

        function setActiveLink(link, immediate = false) {
            navLinks.forEach((a) => a.classList.toggle("active", a === link));
            moveIndicatorTo(link, immediate);
        }

        // Initial placement
        const initialActive = navLinks.find((a) => a.classList.contains("active")) || navLinks[0];
        requestAnimationFrame(() => setActiveLink(initialActive, true));

        navLinks.forEach((anchor) => {
            anchor.addEventListener("click", (e) => {
                e.preventDefault();
                setActiveLink(anchor);
                const targetId = anchor.getAttribute("href").slice(1);
                const targetElement = document.getElementById(targetId);
                if (targetElement) {
                    const top = Math.max(0, targetElement.offsetTop - 84);
                    window.scrollTo({
                        top,
                        behavior: reducedMotionQuery.matches ? "auto" : "smooth"
                    });
                }
            });
        });

        function syncActiveFromScroll() {
            const scrollY = window.scrollY;
            const nearBottom =
                window.innerHeight + scrollY >= document.documentElement.scrollHeight - 24;
            let activeSection = trackedSections[0];

            if (nearBottom) {
                activeSection = trackedSections[trackedSections.length - 1];
            } else {
                for (const section of trackedSections) {
                    if (scrollY >= section.offsetTop - 160) {
                        activeSection = section;
                    }
                }
            }

            if (activeSection) {
                const match = navLinks.find(
                    (a) => a.getAttribute("href") === `#${activeSection.id}`
                );
                if (match && !match.classList.contains("active")) {
                    setActiveLink(match);
                }
            }
        }

        window.addEventListener("scroll", syncActiveFromScroll, { passive: true });
        window.addEventListener("resize", () => {
            const active = navLinks.find((a) => a.classList.contains("active")) || navLinks[0];
            moveIndicatorTo(active, true);
        });
    }

    // ===== PROJECT INDEXING FOR SKILL INSPECTOR =====
    const projectIndex = Array.from(document.querySelectorAll(".project-card")).map((card) => ({
        title: card.querySelector(".project-name")?.textContent.trim() || "Project",
        url: card.querySelector(".check-it-btn")?.getAttribute("href") || "#",
        tags: Array.from(card.querySelectorAll(".skill-tags")).map((t) =>
            t.textContent.trim().toLowerCase()
        )
    }));

    function normalizeSkillKey(label) {
        const lower = label.trim().toLowerCase();
        if (lower === "node js") return "node";
        if (lower === "sql") return "postgresql";
        return lower;
    }

    function findRelatedProjects(skillLabel) {
        const key = normalizeSkillKey(skillLabel);
        return projectIndex.filter((proj) =>
            proj.tags.some((tag) => {
                if (key === "node") return tag.includes("node");
                if (key === "postgresql") return tag.includes("postgres") || tag.includes("sql");
                if (key === "mongodb") return tag.includes("mongo");
                if (key === "c") return tag === "c";
                return tag === key;
            })
        );
    }

    // ===== SKILL POPOVER (DESKTOP HOVER) + DRAGGABLE SHEET (TAP / CLICK) =====
    const appContainer = document.getElementById("app-container");
    const skillTags = document.querySelectorAll(".skill-tag");
    const popover = document.getElementById("skill-popover");
    const popoverCategory = popover?.querySelector(".popover-category");
    const popoverText = popover?.querySelector(".popover-text");

    const sheetBackdrop = document.getElementById("skill-sheet-backdrop");
    const sheet = document.getElementById("skill-sheet");
    const sheetTitle = document.getElementById("sheet-title");
    const sheetCategory = document.getElementById("sheet-category");
    const sheetDescription = document.getElementById("sheet-description");
    const sheetProjectsWrap = document.getElementById("sheet-projects-wrap");
    const sheetProjectsList = document.getElementById("sheet-projects-list");
    const sheetCloseBtn = document.getElementById("sheet-close");

    // Desktop origin-anchored popover spring
    let popoverProgress = 0;
    const popoverSpring = createSpring({
        value: 0,
        damping: 1.0,
        response: 0.24,
        onUpdate: (v) => {
            popoverProgress = v;
            if (!popover) return;
            const scale = 0.92 + 0.08 * v;
            const blur = (1 - clamp(v, 0, 1)) * 4;
            popover.style.opacity = String(clamp(v, 0, 1));
            popover.style.transform = `scale(${scale})`;
            popover.style.filter = blur > 0.1 ? `blur(${blur.toFixed(1)}px)` : "none";
        },
        onRest: () => {
            if (popover && popoverProgress <= 0.01) {
                popover.hidden = true;
            }
        }
    });

    function showPopoverForTag(tag) {
        if (!popover || !sheet?.hidden) return;
        const info = tag.getAttribute("data-info");
        const category = tag.getAttribute("data-category") || "Skill";
        if (!info) return;

        popoverCategory.textContent = category;
        popoverText.textContent = info;
        popover.hidden = false;

        const rect = tag.getBoundingClientRect();
        const popW = popover.offsetWidth || 288;
        const popH = popover.offsetHeight || 120;

        let left = rect.left + rect.width / 2 - popW / 2;
        left = clamp(left, 16, window.innerWidth - popW - 16);

        let top = rect.top - popH - 12;
        let originY = "100%";
        if (top < 96) {
            top = rect.bottom + 12;
            originY = "0%";
        }

        const originX = clamp(rect.left + rect.width / 2 - left, 16, popW - 16);
        popover.style.left = `${left}px`;
        popover.style.top = `${top}px`;
        popover.style.transformOrigin = `${originX}px ${originY}`;

        popoverSpring.setTarget(1);
    }

    function hidePopover() {
        if (!popover || popover.hidden) return;
        popoverSpring.setTarget(0);
    }

    // Bottom sheet spring & 1:1 drag state
    let sheetOpen = false;
    let sheetY = 0;
    let sheetHeight = 360;
    let lastTriggerEl = null;

    function applySheetFrame(y) {
        sheetY = y;
        if (!sheet || !sheetBackdrop) return;
        sheet.style.transform = `translate3d(-50%, ${y}px, 0)`;

        const progress = 1 - clamp(y / Math.max(1, sheetHeight), 0, 1);
        sheetBackdrop.style.opacity = String(progress);

        if (appContainer && !reducedMotionQuery.matches) {
            const bgScale = 1 - 0.025 * progress;
            appContainer.style.transform = progress > 0.002 ? `scale(${bgScale.toFixed(4)})` : "";
        }
    }

    const sheetSpring = createSpring({
        value: 400,
        damping: 0.88,
        response: 0.34,
        precision: 0.5,
        onUpdate: (y) => applySheetFrame(y),
        onRest: () => {
            if (!sheetOpen && sheet && sheetBackdrop) {
                sheet.hidden = true;
                sheetBackdrop.hidden = true;
                if (appContainer) appContainer.style.transform = "";
                lastTriggerEl?.focus?.({ preventScroll: true });
            }
        }
    });

    function openSkillSheet(tag) {
        if (!sheet || !sheetBackdrop) return;
        hidePopover();
        lastTriggerEl = tag;

        const name = tag.textContent.trim();
        const category = tag.getAttribute("data-category") || "Technical Skill";
        const info = tag.getAttribute("data-info") || "";
        const related = findRelatedProjects(name);

        sheetCategory.textContent = category;
        sheetTitle.textContent = name;
        sheetDescription.textContent = info;

        sheetProjectsList.innerHTML = "";
        if (related.length > 0) {
            related.forEach((proj) => {
                const link = document.createElement("a");
                link.href = proj.url;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                link.className = "sheet-project-chip";
                link.innerHTML = `<span>${proj.title}</span><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>`;
                sheetProjectsList.appendChild(link);
            });
            sheetProjectsWrap.hidden = false;
        } else {
            sheetProjectsWrap.hidden = true;
        }

        sheetBackdrop.hidden = false;
        sheet.hidden = false;
        sheetHeight = sheet.offsetHeight || 360;

        if (!sheetOpen) {
            sheetSpring.setImmediate(sheetHeight);
        }
        sheetOpen = true;
        sheetSpring.setTarget(0, { damping: 0.88, response: 0.34 });
        sheetCloseBtn?.focus({ preventScroll: true });
    }

    function closeSkillSheet(velocity = 0) {
        if (!sheetOpen) return;
        sheetOpen = false;
        sheetHeight = sheet?.offsetHeight || 360;
        sheetSpring.setTarget(sheetHeight, {
            damping: 0.96,
            response: 0.3,
            velocity
        });
    }

    if (sheet) {
        const dragTracker = createVelocityTracker();
        let dragging = false;
        let pointerId = null;
        let startPointerY = 0;
        let startSheetY = 0;

        sheet.addEventListener("pointerdown", (e) => {
            if (e.target.closest("button, a")) return;
            dragging = true;
            pointerId = e.pointerId;
            sheet.setPointerCapture(pointerId);
            sheetSpring.stop();
            sheetHeight = sheet.offsetHeight || 360;
            startPointerY = e.clientY;
            startSheetY = sheetY;
            dragTracker.reset();
            dragTracker.add(e.clientX, e.clientY);
        });

        sheet.addEventListener("pointermove", (e) => {
            if (!dragging || e.pointerId !== pointerId) return;
            dragTracker.add(e.clientX, e.clientY);
            const rawY = startSheetY + (e.clientY - startPointerY);
            const nextY = rawY < 0 ? rubberband(rawY, sheetHeight, 0.55) : rawY;
            applySheetFrame(nextY);
        });

        function endSheetDrag(e) {
            if (!dragging || e.pointerId !== pointerId) return;
            dragging = false;
            if (sheet.hasPointerCapture(pointerId)) {
                sheet.releasePointerCapture(pointerId);
            }

            const { vy } = dragTracker.getVelocity();
            const projectedY = sheetY + project(vy, 0.998);
            const shouldDismiss = projectedY > sheetHeight * 0.38;

            if (shouldDismiss) {
                closeSkillSheet(Math.max(0, vy));
            } else {
                sheetOpen = true;
                sheetSpring.setTarget(0, {
                    damping: 0.82,
                    response: 0.32,
                    velocity: vy
                });
            }
        }

        sheet.addEventListener("pointerup", endSheetDrag);
        sheet.addEventListener("pointercancel", endSheetDrag);
    }

    sheetBackdrop?.addEventListener("click", () => closeSkillSheet());
    sheetCloseBtn?.addEventListener("click", () => closeSkillSheet());

    skillTags.forEach((tag) => {
        tag.addEventListener("pointerenter", (e) => {
            if (e.pointerType === "mouse") {
                showPopoverForTag(tag);
            }
        });
        tag.addEventListener("pointerleave", (e) => {
            if (e.pointerType === "mouse") {
                hidePopover();
            }
        });
        tag.addEventListener("click", () => {
            openSkillSheet(tag);
        });
    });

    // ===== ORIGIN-ANCHORED SWIPEABLE MARATHON LIGHTBOX =====
    const galleryButtons = Array.from(document.querySelectorAll(".gallery-item"));
    const lightbox = document.getElementById("photo-lightbox");
    const lightboxBackdrop = lightbox?.querySelector(".lightbox-backdrop");
    const lightboxFrame = document.getElementById("lightbox-frame");
    const lightboxImg = document.getElementById("lightbox-img");
    const lightboxCaption = document.getElementById("lightbox-caption");
    const lightboxCounter = document.getElementById("lightbox-counter");
    const lightboxCloseBtn = document.getElementById("lightbox-close");
    const lightboxPrevBtn = document.getElementById("lightbox-prev");
    const lightboxNextBtn = document.getElementById("lightbox-next");

    if (lightbox && lightboxFrame && lightboxImg && galleryButtons.length > 0) {
        let currentIndex = 0;
        let isLightboxOpen = false;
        let isClosingLightbox = false;
        let frameState = { x: 0, y: 0, scale: 1, opacity: 1 };

        function renderLightboxFrame() {
            const { x, y, scale, opacity } = frameState;
            lightboxFrame.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
            lightboxFrame.style.opacity = String(opacity);
            if (lightboxBackdrop) {
                const dragFade = clamp(1 - Math.abs(y) / (window.innerHeight * 0.45), 0, 1);
                lightboxBackdrop.style.opacity = String(opacity * dragFade);
            }
        }

        const lbX = createSpring({
            damping: 1.0,
            response: 0.36,
            precision: 0.3,
            onUpdate: (v) => {
                frameState.x = v;
                renderLightboxFrame();
            }
        });
        const lbY = createSpring({
            damping: 1.0,
            response: 0.36,
            precision: 0.3,
            onUpdate: (v) => {
                frameState.y = v;
                renderLightboxFrame();
            }
        });
        const lbScale = createSpring({
            value: 1,
            damping: 1.0,
            response: 0.36,
            precision: 0.002,
            onUpdate: (v) => {
                frameState.scale = v;
                renderLightboxFrame();
            }
        });
        function finalizeLightboxClose() {
            if (!isClosingLightbox) return;
            lightbox.hidden = true;
            isLightboxOpen = false;
            isClosingLightbox = false;
            lbX.stop();
            lbY.stop();
            lbScale.stop();
            galleryButtons[currentIndex]?.focus?.({ preventScroll: true });
        }

        const lbOpacity = createSpring({
            value: 0,
            damping: 1.0,
            response: 0.22,
            precision: 0.01,
            onUpdate: (v) => {
                frameState.opacity = clamp(v, 0, 1);
                renderLightboxFrame();
                if (isClosingLightbox && frameState.opacity <= 0.015) {
                    finalizeLightboxClose();
                }
            },
            onRest: () => {
                if (isClosingLightbox) {
                    finalizeLightboxClose();
                }
            }
        });

        function updateLightboxContent(index) {
            currentIndex = index;
            const sourceImg = galleryButtons[index].querySelector("img");
            if (!sourceImg) return;
            lightboxImg.src = sourceImg.getAttribute("src") || "";
            lightboxImg.alt = sourceImg.getAttribute("alt") || "";
            if (lightboxCaption) lightboxCaption.textContent = lightboxImg.alt;
            if (lightboxCounter) lightboxCounter.textContent = `${index + 1} / ${galleryButtons.length}`;
        }

        function getOriginDelta(index) {
            const thumb = galleryButtons[index]?.getBoundingClientRect();
            const target = lightboxFrame.getBoundingClientRect();
            if (!thumb || !target || target.width === 0) {
                return { dx: 0, dy: 24, scale: 0.92 };
            }
            const dx = thumb.left + thumb.width / 2 - (target.left + target.width / 2);
            const dy = thumb.top + thumb.height / 2 - (target.top + target.height / 2);
            const scale = clamp(thumb.width / target.width, 0.2, 0.95);
            return { dx, dy, scale };
        }

        function openLightbox(index) {
            updateLightboxContent(index);
            lightbox.hidden = false;
            isLightboxOpen = true;
            isClosingLightbox = false;

            // Measure target frame centered before computing thumbnail origin delta
            lbX.setImmediate(0);
            lbY.setImmediate(0);
            lbScale.setImmediate(1);
            lbOpacity.setImmediate(0);

            if (!reducedMotionQuery.matches) {
                const { dx, dy, scale } = getOriginDelta(index);
                lbX.setImmediate(dx);
                lbY.setImmediate(dy);
                lbScale.setImmediate(scale);
            }

            lbX.setTarget(0, { damping: 1.0, response: 0.38 });
            lbY.setTarget(0, { damping: 1.0, response: 0.38 });
            lbScale.setTarget(1, { damping: 1.0, response: 0.38 });
            lbOpacity.setTarget(1, { damping: 1.0, response: 0.22 });
            lightboxCloseBtn?.focus({ preventScroll: true });
        }

        function closeLightbox(vx = 0, vy = 0) {
            if (!isLightboxOpen || isClosingLightbox) return;
            isClosingLightbox = true;

            if (reducedMotionQuery.matches) {
                lbOpacity.setTarget(0);
                return;
            }

            // Reset to centered rect momentarily? Use current offsets toward thumbnail origin
            const thumb = galleryButtons[currentIndex]?.getBoundingClientRect();
            const stageCx = window.innerWidth / 2;
            const stageCy = window.innerHeight / 2;
            const dx = thumb ? thumb.left + thumb.width / 2 - stageCx : 0;
            const dy = thumb ? thumb.top + thumb.height / 2 - stageCy : 40;

            lbX.setTarget(dx, { damping: 1.0, response: 0.32, velocity: vx });
            lbY.setTarget(dy, { damping: 1.0, response: 0.32, velocity: vy });
            lbScale.setTarget(0.28, { damping: 1.0, response: 0.32 });
            lbOpacity.setTarget(0, { damping: 1.0, response: 0.24 });
        }

        function stepPhoto(delta, entryOffset = 0, velocityX = 0) {
            const next = clamp(currentIndex + delta, 0, galleryButtons.length - 1);
            if (next === currentIndex) {
                lbX.setTarget(0, { damping: 0.85, response: 0.3, velocity: velocityX });
                return;
            }
            updateLightboxContent(next);
            if (!reducedMotionQuery.matches) {
                lbX.setImmediate(entryOffset || (delta > 0 ? 140 : -140));
            }
            lbX.setTarget(0, { damping: 0.9, response: 0.32, velocity: velocityX });
            lbY.setTarget(0);
            lbScale.setTarget(1);
        }

        galleryButtons.forEach((btn, idx) => {
            btn.addEventListener("click", () => openLightbox(idx));
        });

        lightboxCloseBtn?.addEventListener("click", () => closeLightbox());
        lightboxBackdrop?.addEventListener("click", () => closeLightbox());
        lightboxPrevBtn?.addEventListener("click", () => stepPhoto(-1, -120));
        lightboxNextBtn?.addEventListener("click", () => stepPhoto(1, 120));

        // 1:1 Gesture Handling (axis-locked after 10px threshold)
        const lbTracker = createVelocityTracker();
        let lbDragging = false;
        let lbPointerId = null;
        let lbStartX = 0;
        let lbStartY = 0;
        let lbAxis = null; // "x" | "y" | null

        lightboxFrame.addEventListener("pointerdown", (e) => {
            if (!isLightboxOpen || isClosingLightbox) return;
            lbDragging = true;
            lbAxis = null;
            lbPointerId = e.pointerId;
            lightboxFrame.setPointerCapture(lbPointerId);
            lbX.stop();
            lbY.stop();
            lbScale.stop();
            lbStartX = e.clientX - frameState.x;
            lbStartY = e.clientY - frameState.y;
            lbTracker.reset();
            lbTracker.add(e.clientX, e.clientY);
        });

        lightboxFrame.addEventListener("pointermove", (e) => {
            if (!lbDragging || e.pointerId !== lbPointerId) return;
            lbTracker.add(e.clientX, e.clientY);
            const dx = e.clientX - lbStartX;
            const dy = e.clientY - lbStartY;

            if (!lbAxis && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
                lbAxis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
            }

            if (lbAxis === "x") {
                const atStartEdge = currentIndex === 0 && dx > 0;
                const atEndEdge = currentIndex === galleryButtons.length - 1 && dx < 0;
                frameState.x =
                    atStartEdge || atEndEdge
                        ? rubberband(dx, window.innerWidth * 0.5, 0.55)
                        : dx;
                frameState.y = 0;
                frameState.scale = 1;
            } else if (lbAxis === "y") {
                frameState.y = dy;
                frameState.x = dx * 0.25;
                frameState.scale = clamp(1 - Math.abs(dy) / 1400, 0.78, 1);
            }
            renderLightboxFrame();
        });

        function endLightboxDrag(e) {
            if (!lbDragging || e.pointerId !== lbPointerId) return;
            lbDragging = false;
            if (lightboxFrame.hasPointerCapture(lbPointerId)) {
                lightboxFrame.releasePointerCapture(lbPointerId);
            }

            const { vx, vy } = lbTracker.getVelocity();

            if (lbAxis === "x") {
                const projectedX = frameState.x + project(vx, 0.99);
                if (projectedX < -120 && currentIndex < galleryButtons.length - 1) {
                    stepPhoto(1, 160, vx * 0.35);
                } else if (projectedX > 120 && currentIndex > 0) {
                    stepPhoto(-1, -160, vx * 0.35);
                } else {
                    lbX.setTarget(0, { damping: 0.85, response: 0.3, velocity: vx });
                }
            } else {
                const projectedY = frameState.y + project(vy, 0.998);
                if (Math.abs(projectedY) > 160) {
                    closeLightbox(vx, vy);
                } else {
                    lbX.setTarget(0, { damping: 0.85, response: 0.32, velocity: vx });
                    lbY.setTarget(0, { damping: 0.85, response: 0.32, velocity: vy });
                    lbScale.setTarget(1, { damping: 0.85, response: 0.32 });
                }
            }
        }

        lightboxFrame.addEventListener("pointerup", endLightboxDrag);
        lightboxFrame.addEventListener("pointercancel", endLightboxDrag);

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                if (sheetOpen) closeSkillSheet();
                if (isLightboxOpen) closeLightbox();
            } else if (isLightboxOpen) {
                if (e.key === "ArrowLeft") stepPhoto(-1, -120);
                if (e.key === "ArrowRight") stepPhoto(1, 120);
            }
        });
    } else {
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && sheetOpen) closeSkillSheet();
        });
    }
});
