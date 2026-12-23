// Page changes: the new page blooms out of the point that was clicked.
// Loaded in <head> because `pagereveal` fires before the first paint.
// Browsers without cross-document view transitions just navigate normally.
(function () {
  const KEY = "bloom";
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  document.addEventListener("click", (e) => {
    const link = e.target.closest("a[href]");
    // getAttribute: links inside an SVG have no plain .href or .origin
    if (!link || new URL(link.getAttribute("href"), location.href).origin !== location.origin) return;
    // Keyboard clicks have no position, so use the middle of the link
    const r = link.getBoundingClientRect();
    const x = e.detail ? e.clientX : r.left + r.width / 2;
    const y = e.detail ? e.clientY : r.top + r.height / 2;
    try { sessionStorage.setItem(KEY, JSON.stringify({ x, y })); } catch {}

    // A post card's title flies into the heading of the post
    document.querySelectorAll(".card-title").forEach((t) => (t.style.viewTransitionName = ""));
    const title = link.matches("[data-category]") && link.querySelector(".card-title");
    if (title) title.style.viewTransitionName = "post-title";
  });

  window.addEventListener("pagereveal", (e) => {
    let from = null;
    try {
      from = JSON.parse(sessionStorage.getItem(KEY));
      sessionStorage.removeItem(KEY);
    } catch {}
    if (!e.viewTransition || reduced.matches) return;

    const x = from ? from.x : innerWidth / 2;
    const y = from ? from.y : innerHeight / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    e.viewTransition.ready
      .then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
          { duration: 800, easing: "cubic-bezier(0.65, 0, 0.2, 1)", fill: "both", pseudoElement: "::view-transition-new(root)" }
        );
        if (window.leafBurst) window.leafBurst(x, y, 26);
      })
      .catch(() => {}); // transition skipped, e.g. the tab was hidden
  });
})();
