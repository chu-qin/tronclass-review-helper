// Shared extension appearance. Apply the cached preference before the first paint.
(() => {
  const root = document.documentElement;
  const key = "appearance";
  const system = matchMedia("(prefers-color-scheme: dark)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const labels = {system: "跟随系统", light: "白天", dark: "夜间"};
  let mode = "system", transition, revision = 0;
  try { mode = localStorage.getItem(key) || mode; } catch {}
  const valid = value => Object.hasOwn(labels, value) ? value : "system";
  const theme = () => mode === "system" ? (system.matches ? "dark" : "light") : mode;
  mode = valid(mode);
  root.dataset.theme = theme();

  function syncWidgets() {
    for (const widget of document.querySelectorAll(".appearance")) {
      const trigger = widget.querySelector(".theme-trigger");
      trigger.dataset.icon = mode;
      trigger.title = trigger.ariaLabel = "外观 · " + labels[mode];
      for (const option of widget.querySelectorAll("[data-mode]"))
        option.setAttribute("aria-pressed", String(option.dataset.mode === mode));
    }
  }
  function apply(value, origin, animate = true) {
    mode = valid(value);
    const next = theme();
    const token = ++revision;
    transition?.skipTransition();
    transition = null;
    try { localStorage.setItem(key, mode); } catch {}
    syncWidgets();
    const commit = () => { if (token === revision) root.dataset.theme = next; };
    if (next === root.dataset.theme || !animate || document.hidden || reduced.matches || !document.startViewTransition) {
      commit(); return;
    }
    const current = document.startViewTransition(commit);
    transition = current;
    current.ready.then(() => {
      if (token !== revision) return;
      const animation = origin ? {clipPath: [
        `circle(0px at ${origin.x}px ${origin.y}px)`,
        `circle(${Math.hypot(Math.max(origin.x, innerWidth-origin.x), Math.max(origin.y, innerHeight-origin.y))+2}px at ${origin.x}px ${origin.y}px)`
      ]} : {opacity:[0,1]};
      root.animate(animation, {duration:origin ? (document.body.classList.contains("popup") ? 300 : 420) : 160,
        easing:"cubic-bezier(.22,.72,.18,1)", fill:"both", pseudoElement:"::view-transition-new(root)"});
    }).catch(() => {});
    current.finished.finally(() => { if (transition === current) transition = null; });
  }
  const icons = {
    system: "M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM8 21h8m-4-3v3",
    light: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19",
    dark: "M21 14A9.5 9.5 0 0 1 10 3a9.4 9.4 0 1 0 11 11Z"
  };
  function mount(widget) {
    const trigger = document.createElement("button"), panel = document.createElement("div");
    trigger.className = "theme-trigger"; trigger.type = "button"; trigger.setAttribute("aria-expanded","false");
    panel.className = "theme-menu"; panel.hidden = true;
    const close = () => { panel.hidden = true; trigger.setAttribute("aria-expanded","false"); };
    for (const [value,label] of Object.entries(labels)) {
      const option = document.createElement("button");
      const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
      const path = document.createElementNS(svg.namespaceURI,"path");
      svg.setAttribute("viewBox","0 0 24 24"); svg.setAttribute("aria-hidden","true");
      path.setAttribute("d",icons[value]); svg.append(path);
      option.append(svg,label); option.dataset.mode = value;
      option.onclick = event => {
        const box = trigger.getBoundingClientRect();
        const origin = event.detail ? {x:event.clientX,y:event.clientY} : {x:box.x+box.width/2,y:box.y+box.height/2};
        close(); trigger.focus({preventScroll:true}); apply(value,origin);
        if (!reduced.matches) trigger.animate([{transform:"rotate(-16deg)",opacity:.6},{transform:"rotate(0)",opacity:1}],180);
        globalThis.chrome?.storage?.local?.set({[key]:value}).catch(() => {});
      };
      panel.append(option);
    }
    trigger.onclick = () => {
      panel.hidden = !panel.hidden; trigger.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) panel.querySelector('[aria-pressed="true"]').focus();
    };
    widget.onkeydown = event => {
      if (panel.hidden) return;
      if (event.key === "Escape") { event.stopPropagation(); close(); trigger.focus(); }
      if (["ArrowUp","ArrowDown"].includes(event.key)) {
        event.preventDefault();
        const options = [...panel.children], delta = event.key === "ArrowUp" ? -1 : 1;
        options[(options.indexOf(document.activeElement)+options.length+delta)%options.length].focus();
      }
    };
    document.addEventListener("pointerdown",event => { if (!widget.contains(event.target)) close(); });
    widget.addEventListener("focusout",event => { if (!widget.contains(event.relatedTarget)) close(); });
    widget.append(trigger,panel);
  }
  document.addEventListener("DOMContentLoaded",() => {
    document.querySelectorAll(".appearance").forEach(mount); syncWidgets();
  });
  system.addEventListener("change",() => { if (mode === "system") apply(mode); });
  const storage = globalThis.chrome?.storage;
  const initialRevision = revision;
  storage?.local?.get(key).then(data => {
    if (initialRevision === revision && mode !== valid(data[key])) apply(data[key],null,false);
  }).catch(() => {});
  storage?.onChanged?.addListener((changes,area) => {
    if (area === "local" && changes[key] && mode !== valid(changes[key].newValue)) apply(changes[key].newValue);
  });
})();
