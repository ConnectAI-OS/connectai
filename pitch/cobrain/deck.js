(function () {
  const slides = Array.from(document.querySelectorAll(".slide"));
  const current = document.querySelector("[data-current]");
  const total = document.querySelector("[data-total]");
  const prev = document.querySelector("[data-prev]");
  const next = document.querySelector("[data-next]");

  if (!slides.length) return;
  if (total) total.textContent = String(slides.length);

  function clamp(index) {
    return Math.max(0, Math.min(slides.length - 1, index));
  }

  function show(index) {
    const nextIndex = clamp(index);
    slides.forEach((slide, i) => {
      slide.classList.toggle("active", i === nextIndex);
      slide.setAttribute("aria-hidden", i === nextIndex ? "false" : "true");
    });
    if (current) current.textContent = String(nextIndex + 1);
    const hash = `slide-${nextIndex + 1}`;
    if (location.hash !== `#${hash}`) {
      history.replaceState(null, "", `#${hash}`);
    }
  }

  function indexFromHash() {
    const match = location.hash.match(/slide-(\d+)/);
    return match ? Number(match[1]) - 1 : 0;
  }

  prev?.addEventListener("click", () => show(activeIndex() - 1));
  next?.addEventListener("click", () => show(activeIndex() + 1));

  function activeIndex() {
    return Math.max(0, slides.findIndex((slide) => slide.classList.contains("active")));
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") {
      event.preventDefault();
      show(activeIndex() + 1);
    }
    if (event.key === "ArrowLeft" || event.key === "PageUp") {
      event.preventDefault();
      show(activeIndex() - 1);
    }
    if (event.key === "Home") show(0);
    if (event.key === "End") show(slides.length - 1);
  });

  window.addEventListener("hashchange", () => show(indexFromHash()));
  show(indexFromHash());
})();
