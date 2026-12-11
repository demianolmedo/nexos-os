// Idioma: el del navegador por defecto, con el botón ES/EN (se recuerda en este navegador).
(function () {
  var raiz = document.documentElement;
  function guardado() { try { return localStorage.getItem("nexos-idioma"); } catch (e) { return null; } }
  function poner(idioma, recordar) {
    raiz.setAttribute("data-lang", idioma);
    raiz.setAttribute("lang", idioma);
    document.querySelectorAll("[data-idioma]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-idioma") === idioma ? "true" : "false");
    });
    if (recordar) { try { localStorage.setItem("nexos-idioma", idioma); } catch (e) {} }
  }
  var nav = (navigator.languages && navigator.languages[0]) || navigator.language || "es";
  poner(guardado() || (/^es\b/i.test(nav) ? "es" : "en"), false);
  document.querySelectorAll("[data-idioma]").forEach(function (b) {
    b.addEventListener("click", function () { poner(b.getAttribute("data-idioma"), true); });
  });

  var copiar = document.getElementById("copiar");
  if (copiar && navigator.clipboard) {
    copiar.addEventListener("click", function () {
      navigator.clipboard.writeText(document.getElementById("sha").textContent.trim()).then(function () {
        copiar.setAttribute("data-copiado", "1");
        var es = copiar.querySelector(".es"), en = copiar.querySelector(".en");
        es.textContent = "Copiado"; en.textContent = "Copied";
        setTimeout(function () { es.textContent = "Copiar"; en.textContent = "Copy"; }, 1600);
      });
    });
  }
})();
