/* ============================================================
   IBSEN FEST · app.js
   Lógica del torneo. Cómo se organiza este archivo:
     1. Estructura del torneo     6. Ventanas (overlays)
     2. Estado                    7. Empezar combate
     3. Lógica del bracket        8. Guardar en la base de datos
     4. Utilidad para crear HTML  9. Editores
     5. Sonido (siempre activo)  10. Dibujar la página
                                 11. Datos en vivo
   Los jugadores (nombre, foto, canción) están en jugadores.json.
   ============================================================ */
(function () {
  "use strict";

  /* =====================================================
     1. ESTRUCTURA DEL TORNEO
     Cada combate tiene: id, ronda, título, formato y
     "entradas" (de dónde sale cada jugador):
       { slot: 'A1' }  → jugador fijo del sorteo
       { win: 'A' }    → ganador del combate A
       { lose: 'A' }   → perdedor del combate A
     ===================================================== */
  var FIGHT_SECONDS = 12; // segundos que suena la canción de cada jugador en "Empezar combate"
  var SONG_MS = FIGHT_SECONDS * 1000;

  // Llaves de 12vos: [letra, cantidad de jugadores]
  var CELLS = [
    ["A", 2],
    ["B", 2],
    ["C", 2],
    ["D", 2],
    ["E", 2],
    ["F", 3],
    ["G", 2],
    ["H", 2],
    ["I", 2],
    ["J", 2],
    ["K", 2],
    ["L", 3],
  ];
  var MATCHES = [],
    M = {},
    ALL_SLOTS = [];

  function addMatch(m) {
    MATCHES.push(m);
    M[m.id] = m;
  }

  // Ronda 1
  CELLS.forEach(function (c) {
    var id = c[0],
      n = c[1],
      entries = [];
    for (var i = 1; i <= n; i++) {
      entries.push({ slot: id + i });
      ALL_SLOTS.push(id + i);
    }
    addMatch({
      id: id,
      round: "r1",
      title: "Llave " + id,
      fmt: n === 3 ? "Triple amenaza" : "1 vs 1",
      entries: entries,
    });
  });

  // Repechajes: 'F:0' = primer perdedor de la llave F, 'F:1' = segundo
  [
    ["RP1", ["A", "B", "C", "D"], "A, B, C, D"],
    ["RP2", ["E", "F:0", "L:1", "G", "H"], "E, F, G, H, L"],
    ["RP3", ["I", "J", "F:1", "K", "L:0"], "F, I, J, K, L"],
  ].forEach(function (r, i) {
    addMatch({
      id: r[0],
      round: "rp",
      title: "Repechaje " + (i + 1),
      fmt: "Perdedores de " + r[2],
      entries: r[1].map(function (x) {
        var p = x.split(":");
        return { lose: p[0], n: p[1] ? Number(p[1]) : null };
      }),
    });
  });

  // Triple amenaza entre los 3 ganadores de repechaje
  addMatch({
    id: "TT",
    round: "tt",
    title: "Triple amenaza",
    fmt: "Ganadores de repechaje",
    entries: [{ win: "RP1" }, { win: "RP2" }, { win: "RP3" }],
  });

  // Función auxiliar para crear combates 1 vs 1 a partir de dos combates previos
  function addDuel(id, round, title, a, b) {
    addMatch({
      id: id,
      round: round,
      title: title,
      fmt: "1 vs 1",
      entries: [{ win: a }, { win: b }],
    });
  }
  addDuel("M1", "r2", "Ronda 2 · 1", "A", "B");
  addDuel("M2", "r2", "Ronda 2 · 2", "C", "D");
  addDuel("M3", "r2", "Ronda 2 · 3", "E", "F");
  addDuel("M4", "r2", "Ronda 2 · 4", "G", "H");
  addDuel("M5", "r2", "Ronda 2 · 5", "I", "J");
  addDuel("M6", "r2", "Ronda 2 · 6", "K", "L");
  addDuel("Q1", "r3", "Ronda 3 · 1", "M1", "M2");
  addDuel("Q2", "r3", "Ronda 3 · 2", "M3", "M4");
  addDuel("Q3", "r3", "Ronda 3 · 3", "M5", "M6");
  addDuel("SF1", "sf", "Semifinal 1", "Q1", "Q2");
  addDuel("SF2", "sf", "Semifinal 2", "Q3", "TT");
  addDuel("FIN", "fin", "Final", "SF1", "SF2");

  /* =====================================================
     2. ESTADO
     ===================================================== */
  var JSON_PLAYERS = {}; // se llena leyendo jugadores.json

  // Lee jugadores.json (si no existe o falla, se empieza vacío)
  function loadPlayersJson() {
    return fetch("jugadores.json")
      .then(function (r) {
        return r.json();
      })
      .catch(function () {
        return {};
      })
      .then(function (data) {
        JSON_PLAYERS = data;
      });
  }

  var S = { players: {}, winners: {}, perfect: {}, info: "", lastWin: null }; // datos del torneo
  var cacheEntries = {},
    cacheWinner = {}; // cachés (se vacían en cada render)

  var canEdit = false,
    adminOn = true;
  var assets = null,
    dref = null,
    docExists = false,
    baseline = false,
    seenTs = null,
    connected = false;
  var nowSlot = null; // jugador cuya canción suena ahora

  var $ = function (s) {
    return document.querySelector(s);
  };
  var bgm = $("#bgm"),
    overlays = $("#overlays");

  /* =====================================================
     3. LÓGICA DEL BRACKET
     ===================================================== */
  // Jugadores de un combate (resuelve ganadores/perdedores de combates previos)
  function entriesOf(id) {
    if (cacheEntries[id]) return cacheEntries[id];
    var out = [];
    M[id].entries.forEach(function (e) {
      if (e.slot) {
        out.push({ slot: e.slot });
      } else if (e.win) {
        var w = winnerOf(e.win);
        out.push(
          w
            ? { slot: w }
            : { slot: null, label: "Ganador de " + M[e.win].title },
        );
      } else if (e.lose) {
        var winner = winnerOf(e.lose);
        if (winner) {
          var caidos = entriesOf(e.lose).filter(function (x) {
            return x.slot !== winner;
          });
          (e.n === null ? caidos : [caidos[e.n]]).forEach(function (x) {
            out.push({ slot: x.slot });
          });
        } else {
          var numero = e.n === null ? "" : e.n + 1 + " ";
          out.push({
            slot: null,
            label: "Perdedor " + numero + "de " + M[e.lose].title,
          });
        }
      }
    });
    return (cacheEntries[id] = out);
  }

  // Ganador de un combate (o null si aún no está definido o ya no es válido)
  function winnerOf(id) {
    if (id in cacheWinner) return cacheWinner[id];
    var es = entriesOf(id),
      ready = es.every(function (x) {
        return x.slot;
      }),
      w = S.winners[id];
    var valid =
      ready &&
      w &&
      es.some(function (x) {
        return x.slot === w;
      });
    return (cacheWinner[id] = valid ? w : null);
  }

  function player(slot) {
    return S.players[slot] || {};
  }
  function nameOf(slot) {
    return player(slot).name || "Jugador " + slot;
  }
  function initial(slot) {
    var p = player(slot);
    return p.name ? p.name.trim().charAt(0).toUpperCase() : slot;
  }

  // Convierte lo guardado en foto/canción a una URL usable.
  // Acepta rutas (/…), http(s), data: o un id de archivo subido.
  function mediaUrl(value) {
    if (!value) return "";
    return /[\/.:]/.test(value) ? value : "/_blob/" + value; // rutas (fotos/a1.jpg, https://…) se usan tal cual
  }

  /* =====================================================
     4. UTILIDAD PARA CREAR HTML
     h('div', { class: 'x', onclick: fn }, hijo1, hijo2)
     ===================================================== */
  function h(tag, props) {
    var el = document.createElement(tag);
    for (var k in props || {}) {
      var v = props[k];
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      (Array.isArray(c) ? c : [c]).forEach(function (x) {
        if (x != null && x !== false)
          el.append(x.nodeType ? x : document.createTextNode(x));
      });
    }
    return el;
  }

  function avatar(slot) {
    var a = h("span", { class: "avatar" }),
      p = player(slot);
    if (p.photo)
      a.append(h("img", { src: mediaUrl(p.photo), alt: "", loading: "lazy" }));
    else a.textContent = initial(slot);
    return a;
  }

  /* =====================================================
     5. SONIDO
     ===================================================== */
  function playSong(slot) {
    stopSong();
    var p = player(slot);
    if (!p.song) return;
    var url = mediaUrl(p.song);
    if (bgm.getAttribute("src") !== url) bgm.src = url;
    try {
      bgm.currentTime = 0;
    } catch (e) {}
    bgm.play().catch(function () {});
    nowSlot = slot;
    updateNow();
  }
  // Carga la canción en el reproductor SIN sonar, para que arranque al instante
  function prepareSong(slot) {
    var p = player(slot);
    if (!p.song) return;
    var url = mediaUrl(p.song);
    if (bgm.getAttribute("src") !== url) {
      bgm.src = url;
      bgm.load();
    }
  }
  // Descarga en segundo plano (caché del navegador) las canciones de una lista de jugadores
  var preloaded = {};
  function preloadSongs(slots) {
    slots.forEach(function (s) {
      var p = player(s);
      if (!p.song && !p.voz) return;
      if (preloaded[s + p.song] || preloaded[s + p.voz]) return;
      if (p.song) {
        var a = new Audio();
        a.preload = "auto";
        a.src = mediaUrl(p.song);
        preloaded[s + p.song] = a;
      }
      if (p.voz && !preloaded[s + p.voz]) {
        var v = new Audio();
        v.preload = "auto";
        v.src = p.voz;
        preloaded[s + p.voz] = v;
      }
    });
  }
  function stopSong() {
    bgm.pause();
    nowSlot = null;
    updateNow();
  }
  function updateNow() {
    $("#now").classList.toggle("on", !!nowSlot);
    $("#nowtxt").textContent = nowSlot ? "♪ " + nameOf(nowSlot) : "";
  }
  $("#nowstop").addEventListener("click", stopSong);

  /* =====================================================
     6. VENTANAS (OVERLAYS)
     ===================================================== */
  function closeTop() {
    var l = overlays.lastElementChild;
    if (l) l.remove();
  }
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") closeTop();
  });

  function overlay(cls, child, label) {
    var o = h("div", {
      class: "overlay " + cls,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": label,
    });
    o.append(child);
    overlays.append(o);
    var first = o.querySelector("button,input");
    if (first) first.focus();
    return o;
  }

  // Ficha grande de un jugador: foto, nombre y botones
  function buildSpot(slot, kicker, buttons, subtitle) {
    var p = player(slot),
      big = h("div", { class: "big" });
    if (p.photo)
      big.append(h("img", { src: mediaUrl(p.photo), alt: nameOf(slot) }));
    else big.textContent = initial(slot);
    var txt = h(
      "div",
      { class: "txt" },
      h("div", { class: "k", text: kicker }),
      h("h2", { text: nameOf(slot) }),
      h("p", {
        class: "s",
        text:
          subtitle ||
          (p.song ? "Su canción suena de fondo." : "Aún no tiene canción."),
      }),
      buttons || null,
    );
    return h("div", { class: "spot" }, big, txt);
  }

  // Ficha de un jugador (al tocarlo, o al anunciar un ganador)
  function showSpot(slot, kicker, champion) {
    var o,
      btns = h("div", { class: "btns" });
    if (player(slot).song)
      btns.append(
        h(
          "button",
          {
            class: "btn gold",
            type: "button",
            onclick: function () {
              playSong(slot);
            },
          },
          "▶ Escuchar canción",
        ),
      );
    btns.append(
      h(
        "button",
        {
          class: "btn",
          type: "button",
          onclick: function () {
            o.remove();
          },
        },
        "Cerrar",
      ),
    );
    var isWinner = champion || /^ganador/i.test(kicker);
    o = overlay(
      isWinner ? "rays" : "",
      buildSpot(slot, kicker, btns),
      nameOf(slot),
    );
  }

  function announce(matchId, slot, perfect) {
    if (nowSlot !== slot) playSong(slot); // el sonido siempre está activo
    var kicker =
      matchId === "FIN"
        ? "Campeón del Ibsen Fest"
        : "Ganador · " + M[matchId].title + (perfect ? " · 3-0" : "");
    showSpot(slot, kicker, matchId === "FIN");
  }

  /* =====================================================
     7. EMPEZAR COMBATE (pantalla de VERSUS)
     Los rivales quedan frente a frente. Primero se presenta a
     cada uno (foto + su canción FIGHT_SECONDS segundos) y la
     pantalla SE QUEDA abierta para elegir al ganador:
       · "Ganó"      → victoria normal
       · "Ganó 3-0"  → victoria perfecta: animación de dominio
     ===================================================== */
  var PERFECT_MS = 4200; // duración de la animación de victoria perfecta

  function startFight(matchId) {
    var m = M[matchId];
    var slots = entriesOf(matchId).map(function (x) {
      return x.slot;
    });
    var timer,
      o,
      decided = false,
      cards = {},
      decideBtns = [];

    function clearOn() {
      slots.forEach(function (s) {
        cards[s].classList.remove("on");
      });
    }

    // Presentación: resalta a cada rival con su canción, sin cerrar la pantalla
    function intro(i) {
      if (!o.isConnected) {
        stopSong();
        return;
      } // se cerró con Esc
      clearOn();
      if (decided) return;
      if (i >= slots.length) {
        stopSong();
        return;
      }
      cards[slots[i]].classList.add("on");
      stopSong();
      prepareSong(slots[i]); // se carga mientras se hace la presentación
      presentar(player(slots[i]), nameOf(slots[i]), function () {
        if (decided || !o.isConnected) return;
        playSong(slots[i]);
        timer = setTimeout(function () {
          intro(i + 1);
        }, SONG_MS);
      });
    }

    function decide(winSlot, perfect) {
      if (decided) return;
      decided = true;
      clearTimeout(timer);
      clearOn();
      decideBtns.forEach(function (b) {
        b.disabled = true;
      });

      if (!perfect) {
        // victoria normal
        o.remove();
        declareWinner(matchId, winSlot, false);
        return;
      }

      // Victoria perfecta 3-0: se guarda ya, y se anuncia al terminar la animación
      declareWinner(matchId, winSlot, true, true);
      slots.forEach(function (s) {
        cards[s].classList.add(s === winSlot ? "win" : "lose");
      });
      o.querySelector(".vs").classList.add("finish");
      o.append(
        h("div", { class: "flash", "aria-hidden": "true" }),
        h(
          "div",
          { class: "perfect", role: "status" },
          h("b", { text: "3-0" }),
          h("span", { text: "Victoria perfecta" }),
          h("small", { text: nameOf(winSlot) + " no dejó ni una vida" }),
        ),
      );
      playSong(winSlot);
      timer = setTimeout(function () {
        if (!o.isConnected) return;
        o.remove();
        announce(matchId, winSlot, true);
      }, PERFECT_MS);
    }

    // ---- Construcción de la pantalla ----
    var row = h("div", { class: "vs-row n" + slots.length });
    slots.forEach(function (slot, i) {
      var p = player(slot),
        photo = h("div", { class: "vs-photo" });
      if (p.photo)
        photo.append(h("img", { src: mediaUrl(p.photo), alt: nameOf(slot) }));
      else photo.textContent = initial(slot);

      var bWin = h(
        "button",
        {
          class: "btn gold",
          type: "button",
          onclick: function () {
            decide(slot, false);
          },
        },
        "Ganó",
      );
      var bPerfect = h(
        "button",
        {
          class: "btn fight",
          type: "button",
          onclick: function () {
            decide(slot, true);
          },
        },
        "Ganó 3-0",
      );
      decideBtns.push(bWin, bPerfect);

      cards[slot] = h(
        "div",
        { class: "fighter" },
        photo,
        h("h3", { text: nameOf(slot) }),
        h("div", { class: "vs-btns" }, bWin, bPerfect),
        h("div", { class: "ko-stamp", "aria-hidden": "true", text: "KO" }),
      );
      row.append(cards[slot]);
      if (i < slots.length - 1)
        row.append(
          h("div", { class: "vs-badge", "aria-hidden": "true", text: "VS" }),
        );
    });

    var vs = h(
      "div",
      { class: "vs" },
      h(
        "div",
        { class: "vs-head" },
        h("div", { class: "k", text: m.title + " · " + m.fmt }),
        h("p", {
          class: "s",
          text: "Cuando termine el combate, elige al ganador. «Ganó 3-0» es para una victoria sin perder ninguna vida.",
        }),
      ),
      row,
      h(
        "div",
        { class: "btns vs-foot" },
        h(
          "button",
          {
            class: "btn",
            type: "button",
            onclick: function () {
              clearTimeout(timer);
              decided = true;
              stopSong();
              o.remove();
            },
          },
          "Cerrar sin elegir",
        ),
      ),
    );

    o = overlay("rays versus", vs, m.title);
    preloadSongs(slots); // todas las canciones se descargan desde el inicio
    intro(0);
  }

  /* =====================================================
     8. GUARDAR EN LA BASE DE DATOS
     ===================================================== */
  var chain = Promise.resolve(); // cola para que las escrituras vayan en orden

  function write(patch) {
    var r = chain.then(function () {
      if (!dref) throw new Error("No hay conexión con la base de datos.");
      if (docExists) return dref.update(patch);
      return dref.set(patch).then(function () {
        docExists = true;
      });
    });
    chain = r.catch(function () {});
    return r;
  }
  function showError(msg) {
    $("#net").textContent = msg;
  }

  // perfect = victoria 3-0 · quiet = guardar sin abrir la ficha (la abre la animación)
  function declareWinner(matchId, slot, perfect, quiet) {
    var ts = Date.now();
    seenTs = ts;
    var patch = {
      winners: {},
      perfect: {},
      lastWin: { m: matchId, slot: slot, ts: ts, perfect: !!perfect },
    };
    patch.winners[matchId] = slot;
    patch.perfect[matchId] = perfect ? true : null;
    write(patch).catch(function (e) {
      showError("No se pudo guardar el ganador: " + ((e && e.message) || e));
    });
    S.winners[matchId] = slot;
    S.perfect[matchId] = perfect ? true : null;
    S.lastWin = { m: matchId, slot: slot, ts: ts, perfect: !!perfect };
    render();
    if (!quiet) announce(matchId, slot, perfect);
  }

  function undoWinner(matchId) {
    var patch = { winners: {}, perfect: {} };
    patch.winners[matchId] = null;
    patch.perfect[matchId] = null;
    S.winners[matchId] = null;
    S.perfect[matchId] = null;
    render();
    write(patch).catch(function (e) {
      showError("No se pudo deshacer: " + ((e && e.message) || e));
    });
  }

  /* =====================================================
     9. EDITORES (jugador y texto de fecha/sede)
     ===================================================== */
  // Reduce la foto a máx. 720 px para que pese poco
  function shrinkPhoto(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image(),
        url = URL.createObjectURL(file);
      img.onload = function () {
        var scale = Math.min(1, 720 / Math.max(img.width, img.height)),
          c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(
          function (b) {
            b ? resolve(b) : reject(new Error("No se pudo leer la foto."));
          },
          "image/jpeg",
          0.86,
        );
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("Ese archivo no es una imagen válida."));
      };
      img.src = url;
    });
  }

  function openPlayerEditor(slot) {
    var p = player(slot),
      removePhoto = false,
      removeSong = false,
      o;
    var nameIn = h("input", {
      id: "ed-name",
      type: "text",
      maxlength: "40",
      value: p.name || "",
      placeholder: "Nombre o tag",
    });
    var photoIn = h("input", {
      id: "ed-photo",
      type: "file",
      accept: "image/*",
    });
    var songIn = h("input", {
      id: "ed-song",
      type: "file",
      accept: "audio/*,.mp3",
    });
    var msg = h("p", { id: "emsg", role: "status" });
    var curPhoto = h("div", { class: "cur" }),
      curSong = h("div", { class: "cur" });

    function showCurrent() {
      curPhoto.replaceChildren();
      curSong.replaceChildren();
      if (p.photo && !removePhoto)
        curPhoto.append(
          h("span", { text: "Foto cargada" }),
          h(
            "button",
            {
              class: "btn small",
              type: "button",
              onclick: function () {
                removePhoto = true;
                showCurrent();
              },
            },
            "Quitar",
          ),
        );
      if (p.song && !removeSong)
        curSong.append(
          h("span", { text: "Canción cargada" }),
          h(
            "button",
            {
              class: "btn small",
              type: "button",
              onclick: function () {
                removeSong = true;
                showCurrent();
              },
            },
            "Quitar",
          ),
        );
    }
    showCurrent();

    var save = h("button", { class: "btn primary", type: "button" }, "Guardar");
    save.addEventListener("click", async function () {
      save.disabled = true;
      msg.textContent = "Guardando…";
      try {
        var patch = { name: nameIn.value.trim() };

        if (photoIn.files[0]) {
          if (!assets)
            throw new Error("Subir archivos no está disponible en esta vista.");
          msg.textContent = "Subiendo foto…";
          patch.photo = (
            await assets.upload(await shrinkPhoto(photoIn.files[0]))
          ).id;
        } else if (removePhoto) patch.photo = null;

        if (songIn.files[0]) {
          if (!assets)
            throw new Error("Subir archivos no está disponible en esta vista.");
          msg.textContent = "Subiendo canción…";
          patch.song = (await assets.upload(songIn.files[0])).id;
        } else if (removeSong) patch.song = null;

        var players = {};
        players[slot] = patch;
        await write({ players: players });
        S.players[slot] = Object.assign({}, S.players[slot] || {}, patch);
        render();
        o.remove();
      } catch (e) {
        msg.textContent = "No se pudo guardar: " + ((e && e.message) || e);
        save.disabled = false;
      }
    });

    var box = h(
      "div",
      { class: "modal" },
      h("h2", { text: "Jugador " + slot }),
      h(
        "div",
        { class: "field" },
        h("label", { for: "ed-name", text: "Nombre" }),
        nameIn,
      ),
      h(
        "div",
        { class: "field" },
        h("label", { for: "ed-photo", text: "Foto" }),
        photoIn,
        curPhoto,
      ),
      h(
        "div",
        { class: "field" },
        h("label", { for: "ed-song", text: "Canción (mp3)" }),
        songIn,
        curSong,
      ),
      msg,
      h(
        "div",
        { class: "btns" },
        h(
          "button",
          {
            class: "btn",
            type: "button",
            onclick: function () {
              o.remove();
            },
          },
          "Cancelar",
        ),
        save,
      ),
    );
    o = overlay("", box, "Editar jugador");
    nameIn.focus();
  }

  function openInfoEditor() {
    var o,
      input = h("input", {
        id: "info-in",
        type: "text",
        maxlength: "120",
        value: S.info || "",
        placeholder: "Ej. fecha, hora y lugar",
      });
    var msg = h("p", { id: "emsg", role: "status" });
    var save = h(
      "button",
      {
        class: "btn primary",
        type: "button",
        onclick: function () {
          save.disabled = true;
          write({ info: input.value.trim() })
            .then(function () {
              S.info = input.value.trim();
              render();
              o.remove();
            })
            .catch(function (e) {
              msg.textContent =
                "No se pudo guardar: " + ((e && e.message) || e);
              save.disabled = false;
            });
        },
      },
      "Guardar",
    );
    var box = h(
      "div",
      { class: "modal" },
      h("h2", { text: "Fecha y sede" }),
      h(
        "div",
        { class: "field" },
        h("label", { for: "info-in", text: "Texto que se muestra arriba" }),
        input,
      ),
      msg,
      h(
        "div",
        { class: "btns" },
        h(
          "button",
          {
            class: "btn",
            type: "button",
            onclick: function () {
              o.remove();
            },
          },
          "Cancelar",
        ),
        save,
      ),
    );
    o = overlay("", box, "Fecha y sede");
    input.focus();
  }

  /* =====================================================
     10. DIBUJAR LA PÁGINA
     ===================================================== */
  // Una fila de jugador dentro de una tarjeta
  function playerRow(matchId, slot, winner, ready) {
    var m = M[matchId],
      p = player(slot);
    var isWinner = winner === slot,
      isLoser = winner && !isWinner;
    var admin = canEdit && adminOn;
    var act = h("span", { class: "act" });

    if (p.song)
      act.append(
        h("span", {
          class: "song",
          title: "Tiene canción",
          "aria-label": "Tiene canción",
          text: "♪",
        }),
      );
    if (isWinner) act.append(h("span", { class: "pill w", text: "GANADOR" }));
    if (isWinner && S.perfect[matchId])
      act.append(
        h("span", { class: "pill p", title: "Victoria perfecta", text: "3-0" }),
      );
    if (isLoser) act.append(h("span", { class: "pill k", text: "KO" }));
    if (admin) {
      if (m.round === "r1")
        act.append(
          h(
            "button",
            {
              class: "btn small",
              type: "button",
              "aria-label": "Editar " + nameOf(slot),
              onclick: function (e) {
                e.stopPropagation();
                openPlayerEditor(slot);
              },
            },
            "✎",
          ),
        );
      if (ready && !winner)
        act.append(
          h(
            "button",
            {
              class: "btn small gold",
              type: "button",
              onclick: function (e) {
                e.stopPropagation();
                declareWinner(matchId, slot);
              },
            },
            "Ganó",
          ),
        );
      if (isWinner)
        act.append(
          h(
            "button",
            {
              class: "btn small",
              type: "button",
              onclick: function (e) {
                e.stopPropagation();
                undoWinner(matchId);
              },
            },
            "Deshacer",
          ),
        );
    }

    var openCard = function () {
      if (!(canEdit && adminOn) && p.song && nowSlot !== slot) playSong(slot);
      var kicker = isWinner
        ? matchId === "FIN"
          ? "Campeón del Ibsen Fest"
          : "Ganador · " + m.title
        : "Jugador " + slot;
      showSpot(slot, kicker, matchId === "FIN" && isWinner);
    };
    return h(
      "div",
      {
        class: "row" + (isWinner ? " win" : "") + (isLoser ? " ko" : ""),
        tabindex: "0",
        role: "button",
        "aria-label": "Ver ficha de " + nameOf(slot),
        onclick: openCard,
        onkeydown: function (e) {
          if (
            e.target === e.currentTarget &&
            (e.key === "Enter" || e.key === " ")
          ) {
            e.preventDefault();
            openCard();
          }
        },
      },
      avatar(slot),
      h(
        "span",
        { class: "nm" },
        h("strong", { text: nameOf(slot) }),
        h("small", { text: slot }),
      ),
      act,
    );
  }

  // Tarjeta completa de un combate
  function matchCard(id) {
    var m = M[id],
      es = entriesOf(id),
      winner = winnerOf(id);
    var ready = es.every(function (x) {
      return x.slot;
    });
    var card = h("article", {
      class: "match r-" + m.round + (winner ? " done" : ""),
    });

    card.append(
      h(
        "header",
        { class: "mh" },
        h("span", { class: "mt", text: m.title }),
        h("span", { class: "mf", text: m.fmt }),
      ),
    );

    es.forEach(function (x) {
      if (!x.slot) {
        // todavía no se sabe quién juega
        card.append(
          h(
            "div",
            { class: "row ph" },
            h("span", { class: "avatar" }),
            h("span", { class: "nm" }, h("strong", { text: x.label })),
            h("span"),
          ),
        );
      } else {
        card.append(playerRow(id, x.slot, winner, ready));
      }
    });

    // Botón "Empezar combate": solo para el organizador, con rivales listos y sin ganador
    if (canEdit && adminOn && ready && !winner) {
      card.append(
        h(
          "div",
          { class: "fightbar" },
          h(
            "button",
            {
              class: "btn fight",
              type: "button",
              onclick: function () {
                startFight(id);
              },
            },
            "▶ Empezar combate",
          ),
        ),
      );
    }
    return card;
  }

  function statBox(label, value) {
    return h(
      "div",
      { class: "stat" },
      h("b", { text: value }),
      h("span", { text: label }),
    );
  }

  function render() {
    cacheEntries = {};
    cacheWinner = {};

    // Estadísticas y cabecera
    var resolved = 0,
      named = 0;
    CELLS.forEach(function (c) {
      if (winnerOf(c[0])) resolved++;
    });
    ALL_SLOTS.forEach(function (s) {
      if (S.players[s] && S.players[s].name) named++;
    });
    $("#stats").replaceChildren(
      statBox("Llaves resueltas", resolved + "/12"),
      statBox("Jugadores con nombre", named + "/" + ALL_SLOTS.length),
    );
    $("#info").textContent = S.info || "Fecha y sede por anunciar";
    $("#infoedit").hidden = !(canEdit && adminOn);
    var adminBtn = $("#adminbtn");
    adminBtn.hidden = !canEdit;
    adminBtn.textContent = "Modo organizador: " + (adminOn ? "sí" : "no");

    // Ronda 1, repechaje y triple amenaza
    $("#r1").replaceChildren.apply(
      $("#r1"),
      CELLS.map(function (c) {
        return matchCard(c[0]);
      }),
    );
    $("#rp").replaceChildren.apply(
      $("#rp"),
      ["RP1", "RP2", "RP3", "TT"].map(matchCard),
    );

    // Rondas siguientes
    var columns = [
      ["Ronda 2", ["M1", "M2", "M3", "M4", "M5", "M6"]],
      ["Ronda 3", ["Q1", "Q2", "Q3"]],
      ["Semifinales", ["SF1", "SF2"]],
      ["Final", ["FIN"]],
    ];
    $("#tree").replaceChildren.apply(
      $("#tree"),
      columns.map(function (c) {
        return h(
          "div",
          { class: "col" },
          h("h3", { text: c[0] }),
          h("div", { class: "stack" }, c[1].map(matchCard)),
        );
      }),
    );

    // Campeón
    var champ = winnerOf("FIN"),
      box = $("#champ");
    box.replaceChildren();
    if (champ) {
      var openChamp = function () {
        if (!(canEdit && adminOn) && player(champ).song && nowSlot !== champ)
          playSong(champ);
        showSpot(champ, "Campeón del Ibsen Fest", true);
      };
      box.append(
        h(
          "div",
          {
            class: "champ",
            role: "button",
            tabindex: "0",
            onclick: openChamp,
            onkeydown: function (e) {
              if (e.key === "Enter") openChamp();
            },
          },
          avatar(champ),
          h(
            "div",
            {},
            h("div", { class: "k", text: "Campeón del Ibsen Fest" }),
            h("h3", { text: nameOf(champ) }),
          ),
        ),
      );
    } else {
      box.append(
        h(
          "div",
          { class: "champ empty" },
          h("span", { class: "avatar" }, "?"),
          h(
            "div",
            {},
            h("div", { class: "k", text: "Campeón" }),
            h("h3", { text: "Por definir" }),
          ),
        ),
      );
    }
    votacion(
      MATCHES.filter(function (m) {
        return entriesOf(m.id).every(function (x) {
          return x.slot;
        });
      }).map(function (m) {
        return {
          id: m.id,
          titulo: m.title,
          ganador: winnerOf(m.id),
          jugadores: entriesOf(m.id).map(function (x) {
            return { slot: x.slot, nombre: nameOf(x.slot) };
          }),
        };
      }),
    );
    updateNow();
  }

  $("#adminbtn").addEventListener("click", function () {
    adminOn = !adminOn;
    render();
  });
  $("#infoedit").addEventListener("click", openInfoEditor);

  /* =====================================================
     11. DATOS EN VIVO
     ===================================================== */
  // Une el JSON de jugadores con lo guardado en la base (la base manda)
  function mergePlayers(saved) {
    var out = {};
    Object.keys(JSON_PLAYERS).forEach(function (s) {
      out[s] = Object.assign({}, JSON_PLAYERS[s]);
    });
    Object.keys(saved || {}).forEach(function (s) {
      out[s] = Object.assign(out[s] || {}, saved[s]);
    });
    return out;
  }

  function onData(snap) {
    docExists = snap.exists;
    var d = snap.exists ? snap.data() : {};
    S = {
      players: mergePlayers(d.players),
      winners: d.winners || {},
      perfect: d.perfect || {},
      info: d.info || "",
      lastWin: d.lastWin || null,
    };

    var lw = S.lastWin;
    if (!snap.metadata.fromCache) {
      if (!baseline) {
        // primera carga: no anunciar nada
        baseline = true;
        seenTs = lw ? lw.ts : null;
        connected = true;
        $("#net").textContent = "";
      } else if (lw && lw.ts !== seenTs) {
        // otro dispositivo declaró un ganador
        seenTs = lw.ts;
        render();
        if (lw.slot && M[lw.m]) announce(lw.m, lw.slot, lw.perfect);
        return;
      }
    }
    render();
  }

  // Arranque: primero el JSON de jugadores, luego la conexión
  loadPlayersJson().then(function () {
    S.players = mergePlayers({});
    render();
    connect();
  });

  async function connect() {
    var c = window.claude;
    if (!c || !c.use) {
      // fuera de Claude: modo local (sin base de datos)
      canEdit = true;
      $("#net").textContent =
        "Modo local: los ganadores no se guardan al recargar.";
      render();
      return;
    }
    var timer = setTimeout(function () {
      if (!connected)
        $("#net").textContent =
          "No se pudo conectar todavía; los datos pueden estar desactualizados.";
    }, 10000);
    try {
      var user = await c.use("user");
      if (user) {
        try {
          canEdit = !!(await user.canEdit());
        } catch (e) {}
      }
      if (canEdit) {
        try {
          assets = await c.use("assets");
        } catch (e) {}
      }
      var db = await c.use("db");
      if (!db) {
        clearTimeout(timer);
        $("#net").textContent = "Inicia sesión para ver el torneo en vivo.";
        render();
        return;
      }
      dref = db.doc("torneo/estado");
      dref.onSnapshot(onData, function () {
        $("#net").textContent = "Se perdió la conexión con el torneo.";
      });
      render();
    } catch (e) {
      $("#net").textContent = "No se pudo conectar con el torneo.";
    }
  }
})();
