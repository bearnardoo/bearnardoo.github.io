// Hiding header, drifting leaves, leaf bursts, card tilt, magnetic buttons, reading progress.
(function () {
  const post = document.querySelector(".post-body");

  // Header: slides away on the way down, comes back on the way up
  const header = document.querySelector(".site-header");
  let lastY = scrollY;
  addEventListener("scroll", () => {
    // Clamped, so the rubber-band bounce on Apple devices does not count
    const y = Math.max(0, Math.min(scrollY, document.documentElement.scrollHeight - innerHeight));
    if (y < 100) header.classList.remove("is-hidden");
    else if (Math.abs(y - lastY) < 6) return; // ignore jitter
    else header.classList.toggle("is-hidden", y > lastY);
    lastY = y;
  }, { passive: true });

  // Reading progress is information, not decoration: keep it with reduced motion
  if (post) {
    const bar = document.createElement("div");
    bar.className = "progress";
    bar.setAttribute("aria-hidden", "true");
    document.body.append(bar);
    const update = () => {
      const r = post.getBoundingClientRect();
      const done = (innerHeight - r.top) / r.height;
      bar.style.setProperty("--p", Math.min(1, Math.max(0, scrollY ? done : 0)));
    };
    addEventListener("scroll", update, { passive: true });
    addEventListener("resize", update);
    update();
  }

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const finePointer = matchMedia("(hover: hover) and (pointer: fine)").matches;

  /* ---------- Headline: words rise one by one ---------- */
  const title = document.querySelector(".display, .statement");
  if (title) {
    [...title.childNodes].forEach((node) => {
      if (node.nodeType !== Node.TEXT_NODE) return;
      const parts = node.textContent.split(/(\s+)/).filter(Boolean).map((part) => {
        if (!part.trim()) return " ";
        const s = document.createElement("span");
        s.textContent = part;
        return s;
      });
      node.replaceWith(...parts);
    });
    [...title.querySelectorAll("span, em")].forEach((el, i) => {
      el.classList.add("rise");
      el.style.setProperty("--i", i);
    });
  }

  /* ---------- Canvas leaves ---------- */
  const COLORS = ["#7f9a3a", "#2e6b3f", "#a5bd5c", "#b8d45a", "#d9821f"];
  const LEAF = new Path2D("M0 -10C7 -5 7 5 0 10C-7 5 -7 -5 0 -10Z");
  const rand = (a, b) => a + Math.random() * (b - a);
  const layer = (name) => {
    const c = document.createElement("canvas");
    c.className = name;
    c.setAttribute("aria-hidden", "true");
    document.body.append(c);
    return c.getContext("2d");
  };
  const back = layer("leaves-back");   // drifts behind the content
  const front = layer("leaves-front"); // bursts fly over it
  const mouse = { x: -999, y: -999 };
  let W, H, drift = [], burst = [], last = 0, frontDirty = false;

  const newLeaf = (y) => ({
    x: rand(0, W), y, s: rand(0.6, 1.4), a: rand(0, 6.3), spin: rand(-0.6, 0.6),
    vx: 0, vy: 0, fall: rand(14, 34), sway: rand(0, 6.3), color: COLORS[Math.floor(rand(0, COLORS.length))],
  });

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    [back, front].forEach((ctx) => {
      ctx.canvas.width = W * dpr;
      ctx.canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    });
    // Fewer leaves on small screens, none behind the text of a post
    const count = post ? 0 : Math.min(26, Math.round(W / 55));
    drift = Array.from({ length: count }, () => newLeaf(rand(0, H)));
  }

  function draw(ctx, p, alpha) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.a);
    ctx.scale(p.s * (0.45 + 0.55 * Math.abs(Math.cos(p.a * 1.3))), p.s); // flutter
    ctx.globalAlpha = alpha;
    ctx.fillStyle = p.color;
    ctx.fill(LEAF);
    ctx.restore();
  }

  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;

    back.clearRect(0, 0, W, H);
    drift.forEach((p, i) => {
      // Leaves blow away from the cursor
      const dx = p.x - mouse.x, dy = p.y - mouse.y, d = Math.hypot(dx, dy) || 1;
      if (d < 140) {
        const push = (1 - d / 140) * 900 * dt;
        p.vx += (dx / d) * push;
        p.vy += (dy / d) * push;
      }
      p.vx *= 1 - 1.8 * dt;
      p.vy *= 1 - 1.8 * dt;
      p.x += (p.vx + Math.sin(now / 1400 + p.sway) * 18) * dt;
      p.y += (p.vy + p.fall) * dt;
      p.a += (p.spin + p.vx * 0.01) * dt;
      if (p.y > H + 20 || p.x < -40 || p.x > W + 40) drift[i] = newLeaf(-20);
      draw(back, p, 0.5);
    });

    if (burst.length || frontDirty) {
      front.clearRect(0, 0, W, H);
      burst = burst.filter((p) => (p.life -= dt) > 0);
      burst.forEach((p) => {
        p.vx *= 1 - 1.5 * dt;
        p.vy = p.vy * (1 - 1.5 * dt) + 420 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.a += p.spin * 8 * dt;
        draw(front, p, Math.min(1, p.life * 1.6));
      });
      frontDirty = burst.length > 0;
    }
    requestAnimationFrame(frame); // the browser pauses this in hidden tabs
  }

  window.leafBurst = (x, y, n = 18) => {
    for (let i = 0; i < n; i++) {
      const dir = rand(0, 6.3), speed = rand(160, 620);
      burst.push({ ...newLeaf(y), x, vx: Math.cos(dir) * speed, vy: Math.sin(dir) * speed - 140, s: rand(0.8, 2), life: rand(0.8, 1.7) });
    }
  };

  resize();
  addEventListener("resize", () => {
    // Mobile browsers fire resize when the address bar hides: ignore those
    if (innerWidth !== W || Math.abs(innerHeight - H) > 120) resize();
  });
  requestAnimationFrame((t) => { last = t; frame(t); });

  if (!finePointer) return;

  /* ---------- Cursor: big leaves lean, cards tilt, buttons pull ---------- */
  const root = document.documentElement;
  addEventListener("pointermove", (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    root.style.setProperty("--mx", (e.clientX / W - 0.5).toFixed(3));
    root.style.setProperty("--my", (e.clientY / H - 0.5).toFixed(3));
  }, { passive: true });
  root.addEventListener("pointerleave", () => { mouse.x = mouse.y = -999; });

  document.querySelectorAll(".card, .tile").forEach((el) => {
    el.classList.add("tilt");
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      el.style.setProperty("--ry", `${(x - 0.5) * 10}deg`);
      el.style.setProperty("--rx", `${(0.5 - y) * 10}deg`);
      el.style.setProperty("--gx", `${x * 100}%`);
      el.style.setProperty("--gy", `${y * 100}%`);
    });
  });

  document.querySelectorAll(".btn").forEach((el) => {
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      el.style.translate = `${(e.clientX - r.left - r.width / 2) * 0.25}px ${(e.clientY - r.top - r.height / 2) * 0.35}px`;
    });
    el.addEventListener("pointerleave", () => { el.style.translate = ""; });
  });
})();
