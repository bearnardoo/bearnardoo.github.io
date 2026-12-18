// Background leaves: scroll parallax, reveal-on-scroll, footer year.
(function () {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Parallax: leaves read --scroll
  if (!reduced) {
    const root = document.documentElement;
    let ticking = false;
    window.addEventListener(
      "scroll",
      () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
          root.style.setProperty("--scroll", Math.min(window.scrollY, 1500));
          ticking = false;
        });
      },
      { passive: true }
    );
  }

  // Reveal on scroll
  const items = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && !reduced) {
    const io = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add("is-visible");
            io.unobserve(e.target);
          }
        }),
      { threshold: 0.12 }
    );
    items.forEach((el, i) => {
      el.style.transitionDelay = `${(i % 3) * 80}ms`;
      io.observe(el);
    });
  } else {
    items.forEach((el) => el.classList.add("is-visible"));
  }

  const year = document.getElementById("year");
  if (year) year.textContent = new Date().getFullYear();
})();
