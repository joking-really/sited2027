// Runs in <head> before first paint: only hide elements for the scroll reveal when it can actually play.
if (window.IntersectionObserver && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  document.documentElement.classList.add('js-motion');
}
