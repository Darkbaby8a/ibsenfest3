/* IBSEN FEST · vivo.js: conexión en vivo, votación y voz de presentación.
   Se carga ANTES de app.js. */
(function () {
  "use strict";
  // Sin base de datos: el navegador del organizador guarda el torneo y los teléfonos se conectan a él (PeerJS)
  var admin = /[?&]admin/.test(location.search);
  var miId,
    partidos = [],
    error = "",
    conectado = false;
  var estado = {},
    clientes = [],
    host = null,
    avisar = null;
  try {
    miId = localStorage.getItem("ibsen-id");
    if (!miId) {
      miId = Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem("ibsen-id", miId);
    }
    if (admin) estado = JSON.parse(localStorage.getItem("ibsen-estado")) || {};
  } catch (e) {
    miId = miId || Math.random().toString(36).slice(2);
  }

  function copia() {
    return JSON.parse(JSON.stringify(estado));
  }
  function entregar() {
    if (avisar)
      avisar({ exists: true, data: copia, metadata: { fromCache: false } });
    pintar();
  }
  function difundir() {
    try {
      localStorage.setItem("ibsen-estado", JSON.stringify(estado));
    } catch (e) {}
    clientes.forEach(function (c) {
      if (c.open) c.send(estado);
    });
    entregar();
  }
  function unir(destino, cambios) {
    Object.keys(cambios).forEach(function (k) {
      var v = cambios[k];
      if (v && typeof v === "object") destino[k] = unir(destino[k] || {}, v);
      else destino[k] = v;
    });
    return destino;
  }
  // Solo el organizador acepta votos: combate abierto, rival válido y un voto por dispositivo
  function recibirVoto(x) {
    var m =
      x &&
      partidos.filter(function (p) {
        return p.id === x.combate;
      })[0];
    if (
      !m ||
      m.ganador ||
      m.cerrado ||
      typeof x.id !== "string" ||
      !m.jugadores.some(function (j) {
        return j.slot === x.slot;
      })
    )
      return;
    estado.votos = estado.votos || {};
    var v = (estado.votos[m.id] = estado.votos[m.id] || {});
    if (!v[x.id]) {
      v[x.id] = x.slot;
      difundir();
    }
  }

  function organizar(sala) {
    var peer = new Peer(sala);
    peer.on("open", function () {
      conectado = true;
      error = "";
      pintar();
    });
    peer.on("connection", function (c) {
      c.on("open", function () {
        clientes.push(c);
        c.send(estado);
      });
      c.on("data", recibirVoto);
      c.on("close", function () {
        clientes = clientes.filter(function (x) {
          return x !== c;
        });
      });
    });
    peer.on("disconnected", function () {
      setTimeout(function () {
        if (!peer.destroyed) peer.reconnect();
      }, 3000);
    });
    peer.on("error", function (e) {
      if (e.type === "unavailable-id") {
        error = "Ya hay otra pestaña de organizador abierta.";
        pintar();
      }
    });
  }
  function seguir(sala) {
    var peer = new Peer(),
      espera;
    function reintentar() {
      conectado = false;
      host = null;
      pintar();
      clearTimeout(espera);
      espera = setTimeout(entrar, 4000);
    }
    function entrar() {
      if (peer.disconnected) peer.reconnect();
      host = peer.connect(sala, { reliable: true });
      host.on("data", function (d) {
        clearTimeout(espera);
        conectado = true;
        estado = d;
        entregar();
      });
      host.on("close", reintentar);
    }
    peer.on("open", function () {
      if (!conectado) {
        entrar();
      }
    });
    peer.on("error", reintentar);
  }

  // app.js usa la interfaz window.claude; aquí la conectamos sin base de datos
  window.claude = {
    use: function (cual) {
      if (cual === "user")
        return Promise.resolve({
          canEdit: function () {
            return admin;
          },
        });
      if (cual !== "db") return Promise.resolve(null);
      var escribir = function (p) {
        if (admin) {
          unir(estado, p);
          difundir();
        }
        return Promise.resolve();
      };
      return Promise.resolve({
        doc: function () {
          return {
            set: escribir,
            update: escribir,
            onSnapshot: function (ok) {
              avisar = ok;
              if (admin || conectado) entregar();
            },
          };
        },
      });
    },
  };

  fetch("jugadores.json")
    .then(function (r) {
      return r.json();
    })
    .then(function (j) {
      (admin ? organizar : seguir)(j._config.sala);
    })
    .catch(function () {
      error = "No se pudo conectar. Revisa jugadores.json y tu internet.";
      pintar();
    });

  /* ---------- Voz de presentación ---------- */
  var audio = new Audio(),
    terminar = null,
    reloj;
  function fin() {
    clearTimeout(reloj);
    var f = terminar;
    terminar = null;
    if (f) f();
  }
  function callar() {
    terminar = null;
    clearTimeout(reloj);
    audio.pause();
    if (
      window.speechSynthesis &&
      (speechSynthesis.speaking || speechSynthesis.pending)
    )
      speechSynthesis.cancel();
  }
  // Usa el archivo "voz" del JSON; si no existe, el navegador dice el nombre
  window.presentar = function (jugador, nombre, despues) {
    callar();
    terminar = despues;
    var hablado = false;
    function decir() {
      if (hablado || !terminar) return;
      hablado = true;
      if (!window.speechSynthesis) return fin();
      var t = new SpeechSynthesisUtterance(nombre + "!");
      t.lang = "es-MX";
      t.onend = t.onerror = fin;
      window.__ibsenUtt = t; // referencia viva: si no, Chrome puede descartarla y onend nunca llega
      // pequeña pausa: hablar justo después de cancel() a veces se queda mudo y se espera al reloj de 6 s
      setTimeout(function () {
        if (!terminar) return;
        speechSynthesis.resume();
        speechSynthesis.speak(t);
      }, 80);
    }
    reloj = setTimeout(fin, 3500);
    if (!jugador.voz) return decir();
    audio.src = jugador.voz;
    audio.onended = fin;
    audio.onerror = decir;
    audio.play().catch(decir);
  };
  document.addEventListener(
    "click",
    function (e) {
      if (e.target.closest(".vs button")) callar();
    },
    true,
  );
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") callar();
  });

  /* ---------- Votación ---------- */
  function el(tag, clase, texto) {
    var x = document.createElement(tag);
    if (clase) x.className = clase;
    if (texto) x.textContent = texto;
    return x;
  }

  var css = el(
    "style",
    "",
    "#votar{display:none;padding-top:24px;padding-bottom:24px}body.votando #votar{display:block}body.votando main .blk:first-child,body.votando .hero{display:none}" +
      ".voto{background:var(--panel);padding:14px;border-top:3px solid var(--cyan)}.voto h3{font-size:24px;margin-bottom:8px}" +
      ".opc{display:block;width:100%;margin-top:8px;text-align:left;background:linear-gradient(90deg,rgba(34,211,238,.25) var(--p),transparent var(--p))}.opc.mio{border-color:var(--gold);color:var(--gold)}",
  );
  document.head.append(css);

  var seccion = el("section", "wrap");
  seccion.id = "votar";
  var aviso = el("p", "sub"),
    lista = el("div", "grid");
  seccion.append(el("h2", "", "Votación en vivo"), aviso, lista);
  document.querySelector("main").prepend(seccion);

  var barra = document.querySelector(".bar .wrap");
  var pestana = el("button", "btn gold");
  pestana.type = "button";
  function vista() {
    var v = location.hash === "#votar";
    document.body.classList.toggle("votando", v);
    pestana.textContent = v ? "Ver torneo" : "Votar";
  }
  pestana.onclick = function () {
    location.hash = location.hash === "#votar" ? "torneo" : "votar";
  };
  window.addEventListener("hashchange", vista);

  if (admin) {
    var borrar = el("button", "btn", "Reiniciar votaciones");
    borrar.type = "button";
    borrar.onclick = function () {
      if (!confirm("¿Borrar todos los votos? No se puede deshacer.")) return;
      delete estado.votos;
      difundir();
    };
    barra.append(borrar);
  }
  barra.append(pestana);
  vista();

  // Agrega la votación de campeón: se cierra con el primer resultado
  window.votacion = function (lista_) {
    var todos = [];
    lista_.forEach(function (m) {
      if (m.id.length === 1) todos = todos.concat(m.jugadores);
    });
    var fin = lista_.filter(function (m) {
      return m.id === "FIN";
    })[0];
    var campeon = {
      id: "CAMPEON",
      titulo: "¿Quién ganará el torneo?",
      jugadores: todos,
      ganador: fin ? fin.ganador : null,
      cerrado: lista_.some(function (m) {
        return m.ganador;
      }),
    };
    partidos = [campeon].concat(lista_);
    pintar();
  };

  function pintar() {
    if (!lista) return;
    aviso.textContent =
      error ||
      (conectado
        ? "Un voto por dispositivo en cada combate. No se puede cambiar."
        : "Esperando al organizador…");
    var orden = partidos.slice().sort(function (a, b) {
      return !!(a.ganador || a.cerrado) - !!(b.ganador || b.cerrado);
    });
    lista.replaceChildren.apply(
      lista,
      orden.map(function (m) {
        var v = (estado.votos || {})[m.id] || {},
          mio = v[miId],
          caja = el("article", "voto");
        var validos = Object.keys(v)
          .map(function (k) {
            return v[k];
          })
          .filter(function (s) {
            return m.jugadores.some(function (j) {
              return j.slot === s;
            });
          });
        caja.append(
          el("h3", "", m.titulo),
          el(
            "small",
            "",
            (m.ganador || m.cerrado ? "Votación cerrada" : "Votación abierta") +
              ", " +
              validos.length +
              " votos",
          ),
        );
        m.jugadores.forEach(function (j) {
          var n = validos.filter(function (s) {
            return s === j.slot;
          }).length;
          var p = validos.length ? Math.round((n * 100) / validos.length) : 0;
          var b = el(
            "button",
            "btn opc" + (mio === j.slot ? " mio" : ""),
            j.nombre +
              ": " +
              p +
              "%" +
              (m.ganador === j.slot ? " (ganó)" : "") +
              (mio === j.slot ? " (tu voto)" : ""),
          );
          b.type = "button";
          b.style.setProperty("--p", p + "%");
          b.disabled = !conectado || !!mio || !!m.ganador || !!m.cerrado;
          b.onclick = function () {
            var voto = { combate: m.id, slot: j.slot, id: miId };
            if (admin) recibirVoto(voto);
            else if (host && host.open) host.send(voto);
          };
          caja.append(b);
        });
        return caja;
      }),
    );
  }
  pintar();
})();
