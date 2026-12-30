// FuturoFood — menu button for phones and tablets (styles in mobile-nav.css).
// Adds a "Menu" button next to the EN/ES switch that shows the header links,
// which are hidden on small screens. Closes on a link tap, Escape or a tap
// outside the header.
(function () {
  var header = document.querySelector(".masthead");
  var nav = header && header.querySelector(".mast-nav");
  var langs = header && header.querySelector(".lang-switch");
  if (!nav || !langs || header.querySelector(".mnav-btn")) return;

  var es = (document.documentElement.lang || "").toLowerCase().indexOf("es") === 0;
  if (!nav.id) nav.id = "mast-nav";

  var wrap = document.createElement("div");
  wrap.className = "mnav-top";
  langs.parentNode.insertBefore(wrap, langs);
  wrap.appendChild(langs);

  var btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mnav-btn";
  btn.setAttribute("aria-controls", nav.id);
  btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = '<span class="mnav-icon" aria-hidden="true"><span></span></span><span>' + (es ? "Menú" : "Menu") + "</span>";
  wrap.appendChild(btn);

  function setOpen(open) {
    header.classList.toggle("mnav-open", open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  }
  btn.addEventListener("click", function () { setOpen(!header.classList.contains("mnav-open")); });
  nav.addEventListener("click", function (e) { if (e.target.closest("a")) setOpen(false); });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && header.classList.contains("mnav-open")) { setOpen(false); btn.focus(); }
  });
  document.addEventListener("click", function (e) {
    if (header.classList.contains("mnav-open") && !header.contains(e.target)) setOpen(false);
  });
})();
