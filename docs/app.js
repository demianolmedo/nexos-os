// nexos.agentesnexo.com: idioma, la isla de la página, la demostración, copiar el SHA-256 y lo que aparece al bajar.
(function () {
  "use strict";
  var raiz = document.documentElement;
  raiz.classList.add("js");
  var reducido = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var $ = function (id) { return document.getElementById(id); };
  var todos = function (sel, base) { return Array.prototype.slice.call((base || document).querySelectorAll(sel)); };
  var esperar = function (ms) { return new Promise(function (ok) { setTimeout(ok, reducido ? 0 : ms); }); };

  // ---------- Idioma: el del navegador, o el elegido (se recuerda en este navegador) ----------
  function guardado() { try { return localStorage.getItem("nexos-idioma"); } catch (e) { return null; } }
  var pastilla = document.querySelector(".idioma-pastilla");
  function moverPastilla(animar) {
    var b = document.querySelector('[data-idioma][aria-pressed="true"]');
    if (!b || !pastilla) return;
    if (!animar) pastilla.style.transition = "none";
    pastilla.style.transform = "translateX(" + b.offsetLeft + "px)";
    pastilla.style.width = b.offsetWidth + "px";
    if (!animar) { void pastilla.offsetWidth; pastilla.style.transition = ""; }
  }
  function idioma() { return raiz.getAttribute("data-lang") || "es"; }
  function ponerIdioma(i, recordar) {
    raiz.setAttribute("data-lang", i);
    raiz.setAttribute("lang", i);
    todos("[data-idioma]").forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-idioma") === i ? "true" : "false"); });
    todos("[data-alt-" + i + "]").forEach(function (img) { img.setAttribute("alt", img.getAttribute("data-alt-" + i)); });
    document.title = i === "es" ? "NexOS · El sistema operativo que se maneja pidiendo" : "NexOS · The operating system you run by asking";
    moverPastilla(recordar);
    rotularIsla(true);
    if (recordar) { try { localStorage.setItem("nexos-idioma", i); } catch (e) { /* sin almacenamiento */ } }
  }
  var nav = (navigator.languages && navigator.languages[0]) || navigator.language || "es";
  todos("[data-idioma]").forEach(function (b) {
    b.addEventListener("click", function () { ponerIdioma(b.getAttribute("data-idioma"), true); });
  });
  window.addEventListener("resize", function () { moverPastilla(false); });

  // ---------- La isla de la página: dice en qué sección estás ----------
  var islaTexto = $("isla-nav-texto");
  var seccionActual = null;
  function rotularIsla(inmediato) {
    if (!islaTexto || !seccionActual) return;
    var nuevo = seccionActual.getAttribute("data-" + idioma()) || "NexOS";
    if (islaTexto.textContent === nuevo) return;
    if (inmediato || reducido) { islaTexto.textContent = nuevo; return; }
    islaTexto.classList.add("cambiando");
    setTimeout(function () { islaTexto.textContent = nuevo; islaTexto.classList.remove("cambiando"); }, 150);
  }
  var secciones = todos("main > section, .bloque");
  var vistaSecciones = new IntersectionObserver(function (entradas) {
    entradas.forEach(function (e) {
      if (!e.isIntersecting) return;
      // La más interna gana: un bloque de la ficha antes que la ficha entera.
      seccionActual = e.target;
      rotularIsla(false);
      if (e.target.classList.contains("bloque")) marcarIndice(e.target.id);
      else if (e.target.id !== "ficha") marcarIndice(null);
    });
  }, { rootMargin: "-45% 0px -50% 0px" });
  secciones.forEach(function (s) { vistaSecciones.observe(s); });
  seccionActual = $("inicio");

  // ---------- Índice de la ficha ----------
  var enlacesIndice = todos(".indice a");
  function marcarIndice(id) {
    enlacesIndice.forEach(function (a) {
      var activo = id && a.getAttribute("href") === "#" + id;
      if (activo) {
        a.setAttribute("aria-current", "true");
        var riel = a.closest("ol");
        if (riel && riel.scrollWidth > riel.clientWidth) {
          riel.scrollTo({ left: a.offsetLeft - 16, behavior: reducido ? "auto" : "smooth" });
        }
      } else a.removeAttribute("aria-current");
    });
  }

  // ---------- Lo que aparece al bajar (un solo gesto: sube 14 px y se enfoca) ----------
  var revelar = todos(".titulo-seccion, .linea-seccion, .ventana, .bloque > header, .bloque > .visual, .bloque > .filas, .pasos-instalar, .boton.grande, .filas-claras, .wordmark-pie");
  revelar.forEach(function (el) { el.classList.add("revelar"); });
  var vistaRevelar = new IntersectionObserver(function (entradas) {
    entradas.forEach(function (e) {
      if (e.isIntersecting) { e.target.classList.add("visto"); vistaRevelar.unobserve(e.target); }
    });
  }, { rootMargin: "0px 0px -8% 0px" });
  todos(".revelar").forEach(function (el) { vistaRevelar.observe(el); });

  // ---------- Gestos: los videos corren solo a la vista ----------
  var videos = todos(".gestos video");
  if (!reducido) {
    var vistaVideos = new IntersectionObserver(function (entradas) {
      entradas.forEach(function (e) {
        var v = e.target;
        if (e.isIntersecting) { if (v.preload === "none") v.preload = "auto"; var p = v.play(); if (p && p.catch) p.catch(function () {}); }
        else v.pause();
      });
    }, { threshold: 0.25 });
    videos.forEach(function (v) { vistaVideos.observe(v); });
  }

  // ---------- Copiar el SHA-256 ----------
  var copiar = $("copiar");
  if (copiar) {
    copiar.addEventListener("click", function () {
      var texto = $("sha").textContent.trim();
      var listo = function () {
        var t = $("copiar-texto");
        t.classList.add("cambiando");
        setTimeout(function () {
          t.innerHTML = '<span class="es">Copiado</span><span class="en">Copied</span>';
          t.classList.remove("cambiando");
          setTimeout(function () {
            t.classList.add("cambiando");
            setTimeout(function () { t.innerHTML = '<span class="es">Copiar</span><span class="en">Copy</span>'; t.classList.remove("cambiando"); }, 150);
          }, 1800);
        }, 150);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(texto).then(listo, function () {});
      else {
        var r = document.createRange(); r.selectNodeContents($("sha"));
        var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      }
    });
  }

  // ---------- La demostración: los mismos títulos de paso que usa NexOS ----------
  var isla = $("isla-demo");
  if (!isla) { ponerIdioma(guardado() || (/^es\b/i.test(nav) ? "es" : "en"), false); return; }
  var GUIONES = [
    { pedido: "Bajá el volumen a 30", pasos: [{ t: "Volumen al 30 %", ms: 300 }],
      respuesta: "Listo: el volumen quedó en 30 %.", comprobado: "Comprobado: El volumen quedó en 30 %." },
    { pedido: "Abrí el gestor de archivos", pasos: [{ t: "Abriendo Archivos", ms: 900 }],
      respuesta: "Listo: abrí Archivos en tu carpeta personal.", comprobado: "Comprobado: Abrí Archivos: ventana «Carpeta personal»." },
    { pedido: "Instalá GIMP", tarjeta: "Instalar GIMP", pasos: [{ t: "Instalando GIMP", ms: 2600 }],
      respuesta: "Listo: GIMP quedó instalado. Lo encontrás en Aplicaciones.", comprobado: "Comprobado: GIMP quedó instalado." },
    { pedido: "Poné música en YouTube", pasos: [{ t: "Poniendo «música» en YouTube", ms: 1600 }],
      respuesta: "Listo: suena el primer video de la búsqueda.", comprobado: "Comprobado: Suena el primer video de «música» en el navegador de NexOS." }
  ];
  var ICONO = '<svg class="ico-ok" aria-hidden="true"><use href="#i-ok"/></svg>';
  var chips = todos(".pedido-chip");
  var turno = 0;
  var tocado = false;

  function estado(texto, clave) {
    isla.setAttribute("data-estado", clave);
    var caja = $("demo-estado");
    var vieja = caja.querySelector(".t-think-text:not(.is-exit)");
    if (vieja && vieja.textContent === texto) return;
    if (reducido || !vieja) { if (vieja) vieja.remove(); var s = document.createElement("span"); s.className = "t-think-text"; s.textContent = texto; s.setAttribute("data-text", texto); caja.appendChild(s); return; }
    vieja.classList.add("is-exit");
    var nueva = document.createElement("span");
    nueva.className = "t-think-text is-enter-start";
    nueva.textContent = texto;
    nueva.setAttribute("data-text", texto);
    caja.appendChild(nueva);
    setTimeout(function () { void nueva.offsetWidth; nueva.classList.remove("is-enter-start"); }, 50);
    setTimeout(function () { vieja.remove(); }, 220);
  }
  // La isla crece o se achica con su contenido (transitions-dev: card resize).
  function redimensionar(cambio) {
    var antes = isla.offsetHeight;
    cambio();
    if (reducido) return;
    var despues = isla.scrollHeight;
    if (antes === despues) return;
    isla.style.height = antes + "px";
    void isla.offsetHeight;
    isla.style.height = despues + "px";
    clearTimeout(isla._fin);
    isla._fin = setTimeout(function () { isla.style.height = ""; }, 280);
  }
  function dur(ms) { return (ms / 1000).toFixed(1).replace(".", ",") + " s"; }

  var corriendo = 0;
  async function correr(i) {
    var id = ++corriendo;
    var g = GUIONES[i];
    var vigente = function () { return id === corriendo; };
    chips.forEach(function (c, k) { c.setAttribute("aria-pressed", k === i ? "true" : "false"); });
    redimensionar(function () {
      $("demo-pedido").textContent = g.pedido;
      $("demo-pasos").innerHTML = "";
      $("demo-tarjeta").hidden = true;
      $("demo-texto").hidden = true;
      $("demo-comprobado").hidden = true;
      $("demo-deshacer").parentNode.hidden = true;
    });
    estado("Pensando", "trabajando");
    await esperar(800); if (!vigente()) return;
    if (g.tarjeta) {
      estado("Esperando tu respuesta", "esperando");
      redimensionar(function () { $("demo-tarjeta-titulo").textContent = g.tarjeta; $("demo-tarjeta").hidden = false; });
      await esperar(1400); if (!vigente()) return;
      $("demo-si").classList.add("apretado");
      await esperar(180); if (!vigente()) return;
      $("demo-si").classList.remove("apretado");
      redimensionar(function () { $("demo-tarjeta").hidden = true; });
    }
    for (var k = 0; k < g.pasos.length; k++) {
      var p = g.pasos[k];
      estado("Ejecutando: " + p.t, "trabajando");
      var li = document.createElement("li");
      li.className = "paso";
      li.setAttribute("data-estado", "corriendo");
      li.innerHTML = ICONO + "<span></span><span class=\"est\"></span>";
      li.children[1].textContent = p.t;
      redimensionar(function () { $("demo-pasos").appendChild(li); });
      await esperar(Math.min(p.ms, 1800) + 500); if (!vigente()) return;
      li.setAttribute("data-estado", "hecho");
      li.querySelector(".est").textContent = "hecho " + dur(p.ms);
    }
    await esperar(300); if (!vigente()) return;
    redimensionar(function () {
      $("demo-texto").textContent = g.respuesta; $("demo-texto").hidden = false;
      $("demo-comprobado-texto").textContent = g.comprobado; $("demo-comprobado").hidden = false;
      $("demo-deshacer").parentNode.hidden = false;
    });
    estado("Listo", "listo");
    await esperar(4200); if (!vigente() || tocado || reducido) return;
    turno = (i + 1) % GUIONES.length;
    if (demoVisible) correr(turno);
  }
  chips.forEach(function (c, k) {
    c.addEventListener("click", function () { tocado = true; correr(k); });
  });
  var demoVisible = false;
  var vistaDemo = new IntersectionObserver(function (entradas) {
    entradas.forEach(function (e) {
      var antes = demoVisible;
      demoVisible = e.isIntersecting;
      if (demoVisible && !antes && !tocado && !reducido) correr(turno);
    });
  }, { threshold: 0.5 });
  vistaDemo.observe(isla);

  ponerIdioma(guardado() || (/^es\b/i.test(nav) ? "es" : "en"), false);
})();
