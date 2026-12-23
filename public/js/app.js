const state = {
  config: null,
  icons: [],
  status: {},
  query: "",
  picker: null,
  editing: false,
  drag: null,
};

const els = {
  title: document.getElementById("site-title"),
  subtitle: document.getElementById("site-subtitle"),
  search: document.getElementById("search"),
  scheme: document.getElementById("scheme"),
  groups: document.getElementById("groups"),
  empty: document.getElementById("empty-state"),
  clockDate: document.getElementById("clock-date"),
  clockTime: document.getElementById("clock-time"),
  picker: document.getElementById("icon-picker"),
  pickerFilter: document.getElementById("picker-filter"),
  pickerGrid: document.getElementById("picker-grid"),
  pickerClose: document.getElementById("picker-close"),
  editToggle: document.getElementById("edit-toggle"),
  editToggleLabel: document.getElementById("edit-toggle-label"),
  editBanner: document.getElementById("edit-banner"),
  siteEdit: document.getElementById("site-edit"),
  editSiteTitle: document.getElementById("edit-site-title"),
  editSiteSubtitle: document.getElementById("edit-site-subtitle"),
  addGroup: document.getElementById("add-group"),
  editError: document.getElementById("edit-error"),
};

function iconEl(name) {
  const span = document.createElement("span");
  span.className = "icon";
  span.dataset.icon = name || "link";
  span.style.setProperty("--icon", `url("/icons/lucide/${name || "link"}.svg")`);
  span.setAttribute("aria-hidden", "true");
  return span;
}

function applyIcons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((node) => {
    const name = node.getAttribute("data-icon") || "link";
    node.style.setProperty("--icon", `url("/icons/lucide/${name}.svg")`);
  });
}

function applyScheme(config) {
  const key = config.settings?.color_scheme;
  const scheme = config.color_schemes?.[key] || Object.values(config.color_schemes || {})[0];
  if (!scheme) return;
  const root = document.documentElement;
  const map = {
    background: "--background",
    surface: "--surface",
    surface_alt: "--surface-alt",
    text: "--text",
    text_muted: "--text-muted",
    accent: "--accent",
    accent_text: "--accent-text",
    border: "--border",
    danger: "--danger",
    success: "--success",
    shadow: "--shadow",
  };
  Object.entries(map).forEach(([from, to]) => {
    if (scheme[from]) root.style.setProperty(to, scheme[from]);
  });
}

function fillSchemes(config) {
  const current = config.settings?.color_scheme;
  els.scheme.innerHTML = "";
  Object.entries(config.color_schemes || {}).forEach(([key, scheme]) => {
    const option = document.createElement("option");
    option.value = key;
    option.textContent = scheme.name || key;
    option.selected = key === current;
    els.scheme.appendChild(option);
  });
}

function tickClock() {
  const now = new Date();
  els.clockDate.textContent = now.toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  els.clockTime.textContent = now.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function showError(message) {
  els.editError.textContent = message || "";
  els.editError.classList.toggle("hidden", !message);
}

function moveItem(list, index, direction) {
  const next = index + direction;
  if (!Array.isArray(list) || next < 0 || next >= list.length) return false;
  const [item] = list.splice(index, 1);
  list.splice(next, 0, item);
  return true;
}

function dragHandle(title) {
  const handle = document.createElement("span");
  handle.className = "drag-handle";
  handle.title = title;
  handle.setAttribute("role", "button");
  handle.setAttribute("aria-label", title);
  handle.appendChild(iconEl("grip-vertical"));
  return handle;
}

function dropTargetFromPoint(x, y, drag) {
  const node = document.elementFromPoint(x, y);
  if (!node) return {};
  const row = node.closest(".link-row");
  const group = node.closest("section.group");
  if (drag?.type === "link" && row) {
    const section = row.closest("section.group");
    const rows = [...section.querySelectorAll(".link-row")];
    return { groupId: section.dataset.groupId, index: rows.indexOf(row), row, group: section };
  }
  if (group) return { groupId: group.dataset.groupId, group };
  return {};
}

function startPointerDrag(event, payload, sourceEl) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget;
  state.drag = payload;
  sourceEl.classList.add("dragging");
  try {
    handle.setPointerCapture(event.pointerId);
  } catch {
    // Capture is optional; window listeners still complete the drop.
  }

  const onMove = (moveEvent) => {
    document.querySelectorAll(".drop-target").forEach((node) => node.classList.remove("drop-target"));
    const target = dropTargetFromPoint(moveEvent.clientX, moveEvent.clientY, payload);
    if (payload.type === "link" && target.row) target.row.classList.add("drop-target");
    else if (target.group) target.group.classList.add("drop-target");
  };

  let finished = false;
  const stopDrag = () => {
    handle.removeEventListener("pointermove", onMove);
    handle.removeEventListener("pointerup", onUp);
    handle.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
  };

  const onCancel = () => {
    if (finished) return;
    finished = true;
    stopDrag();
    state.drag = null;
    clearDropTargets();
  };

  const onUp = async (upEvent) => {
    if (finished) return;
    finished = true;
    stopDrag();
    const target = dropTargetFromPoint(upEvent.clientX, upEvent.clientY, payload);
    let moved = false;
    if (payload.type === "group" && target.groupId) {
      moved = reorderGroup(payload.groupId, target.groupId);
    } else if (payload.type === "link" && target.groupId) {
      const toIndex = Number.isInteger(target.index) ? target.index : (findGroup(target.groupId)?.links || []).length;
      moved = moveLink(payload.groupId, payload.index, target.groupId, toIndex);
    }
    if (moved) {
      await finishDrag();
      return;
    }
    state.drag = null;
    clearDropTargets();
  };

  handle.addEventListener("pointermove", onMove);
  handle.addEventListener("pointerup", onUp);
  handle.addEventListener("pointercancel", onCancel);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
}

function clearDropTargets() {
  document.querySelectorAll(".drop-target, .dragging").forEach((node) => {
    node.classList.remove("drop-target", "dragging");
  });
}

function findGroup(groupId) {
  return (state.config.groups || []).find((group) => group.id === groupId) || null;
}

function reorderGroup(fromId, toId) {
  const groups = state.config.groups || [];
  const from = groups.findIndex((group) => group.id === fromId);
  const to = groups.findIndex((group) => group.id === toId);
  if (from < 0 || to < 0 || from === to) return false;
  const [item] = groups.splice(from, 1);
  groups.splice(to, 0, item);
  return true;
}

function moveLink(fromGroupId, fromIndex, toGroupId, toIndex) {
  const fromGroup = findGroup(fromGroupId);
  const toGroup = findGroup(toGroupId);
  if (!fromGroup || !toGroup) return false;
  const links = fromGroup.links || [];
  if (fromIndex < 0 || fromIndex >= links.length) return false;
  if (fromGroup === toGroup && fromIndex === toIndex) return false;
  const [link] = links.splice(fromIndex, 1);
  toGroup.links = toGroup.links || [];
  const insertAt = Math.max(0, Math.min(toIndex, toGroup.links.length));
  toGroup.links.splice(insertAt, 0, link);
  return true;
}

async function finishDrag() {
  state.drag = null;
  clearDropTargets();
  await saveMenu();
  render();
}

function bindGroupDrag(section, group) {
  const handle = section.querySelector(".drag-handle");
  if (!handle) return;
  handle.addEventListener("pointerdown", (event) => {
    startPointerDrag(event, { type: "group", groupId: group.id }, section);
  });
}

function bindLinkDrag(row, group, index) {
  const handle = row.querySelector(".drag-handle");
  if (!handle) return;
  handle.addEventListener("pointerdown", (event) => {
    startPointerDrag(event, { type: "link", groupId: group.id, index }, row);
  });
}

function moveButton(title, icon, disabled, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-btn";
  button.title = title;
  button.disabled = disabled;
  button.appendChild(iconEl(icon));
  button.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (button.disabled) return;
    await onClick();
  });
  return button;
}

function matchesQuery(group, link, query) {
  if (!query) return true;
  const hay = `${group.title} ${link.name} ${link.url}`.toLowerCase();
  return hay.includes(query);
}

function applySiteText() {
  document.title = state.config.site?.title || "Web Menu";
  els.title.textContent = state.config.site?.title || "Web Menu";
  els.subtitle.textContent = state.config.site?.subtitle || "";
}

function setEditing(editing) {
  state.editing = editing;
  document.body.classList.toggle("editing", editing);
  els.editToggle.classList.toggle("active", editing);
  els.editToggleLabel.textContent = editing ? "Done" : "Edit";
  els.editToggle.querySelector("[data-icon]")?.setAttribute("data-icon", editing ? "check" : "pencil");
  applyIcons(els.editToggle);
  els.editBanner.classList.toggle("hidden", !editing);
  els.siteEdit.classList.toggle("hidden", !editing);
  els.addGroup.classList.toggle("hidden", !editing);
  if (editing) {
    els.editSiteTitle.value = state.config.site?.title || "";
    els.editSiteSubtitle.value = state.config.site?.subtitle || "";
  }
  showError("");
  render();
}

function render() {
  const config = state.config;
  if (!config) return;
  const query = state.query.trim().toLowerCase();
  const openInNewTab = config.settings?.open_links_in_new_tab !== false;
  els.groups.innerHTML = "";
  let visibleLinks = 0;
  let visibleGroups = 0;

  (config.groups || []).forEach((group, groupIndex) => {
    const links = (group.links || [])
      .map((link, index) => ({ link, index }))
      .filter(({ link }) => matchesQuery(group, link, query));
    const groupMatches = !query || group.title.toLowerCase().includes(query) || links.length > 0;
    if (!groupMatches) return;
    if (query && links.length === 0 && !state.editing) return;

    visibleLinks += links.length;
    visibleGroups += 1;
    const collapsed = query ? false : Boolean(group.collapsed);
    const section = document.createElement("section");
    section.className = `group${collapsed ? " collapsed" : ""}`;
    section.dataset.groupId = group.id;

    const head = document.createElement("div");
    head.className = "group-head";

    if (state.editing) {
      head.appendChild(dragHandle("Drag to reorder group"));
    }

    const iconBtn = document.createElement("button");
    iconBtn.type = "button";
    iconBtn.className = "group-icon-btn";
    iconBtn.title = state.editing ? "Change group icon" : group.title;
    iconBtn.appendChild(iconEl(group.icon || "folder"));
    if (state.editing) {
      iconBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        openPicker({ type: "group", groupId: group.id, current: group.icon || "folder" });
      });
    } else {
      iconBtn.disabled = true;
    }

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "group-head";
    toggle.style.padding = "0";
    toggle.style.flex = "1";
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.appendChild(iconEl(collapsed ? "chevron-right" : "chevron-down"));

    if (state.editing) {
      const titleInput = document.createElement("input");
      titleInput.className = "group-title-input";
      titleInput.value = group.title;
      titleInput.setAttribute("aria-label", "Group title");
      titleInput.addEventListener("click", (event) => event.stopPropagation());
      titleInput.addEventListener("change", async () => {
        group.title = titleInput.value.trim() || group.title;
        titleInput.value = group.title;
        await saveMenu();
      });
      toggle.appendChild(titleInput);
    } else {
      const title = document.createElement("span");
      title.className = "group-title";
      title.textContent = group.title;
      toggle.appendChild(title);
    }

    const count = document.createElement("span");
    count.className = "group-count";
    count.textContent = `${links.length} site${links.length === 1 ? "" : "s"}`;
    toggle.append(count);
    toggle.addEventListener("click", (event) => {
      if (event.target.closest("input")) return;
      toggleGroup(group);
    });

    head.append(iconBtn, toggle);

    if (state.editing) {
      const minimiseLabel = document.createElement("label");
      minimiseLabel.className = "minimise-toggle";
      minimiseLabel.title = "Start this group minimised";
      const minimiseInput = document.createElement("input");
      minimiseInput.type = "checkbox";
      minimiseInput.checked = Boolean(group.collapsed);
      minimiseInput.addEventListener("click", (event) => event.stopPropagation());
      minimiseInput.addEventListener("change", async () => {
        group.collapsed = minimiseInput.checked;
        await saveMenu();
        render();
      });
      minimiseLabel.append(minimiseInput, document.createTextNode("Minimised"));
      head.appendChild(minimiseLabel);

      const actions = document.createElement("div");
      actions.className = "group-actions";
      const groupCount = (state.config.groups || []).length;
      actions.append(
        moveButton("Move group up", "arrow-up", groupIndex === 0, async () => {
          if (!moveItem(state.config.groups, groupIndex, -1)) return;
          await saveMenu();
          render();
        }),
        moveButton("Move group down", "arrow-down", groupIndex === groupCount - 1, async () => {
          if (!moveItem(state.config.groups, groupIndex, 1)) return;
          await saveMenu();
          render();
        })
      );
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "icon-btn danger";
      remove.title = "Delete group";
      remove.appendChild(iconEl("trash-2"));
      remove.addEventListener("click", async (event) => {
        event.stopPropagation();
        if (!window.confirm(`Delete the group "${group.title}"?`)) return;
        state.config.groups = state.config.groups.filter((item) => item.id !== group.id);
        await saveMenu();
        render();
      });
      actions.appendChild(remove);
      head.appendChild(actions);
    }

    const body = document.createElement("div");
    body.className = "group-body";
    links.forEach(({ link, index }) => {
      body.appendChild(renderLink(group, link, index, openInNewTab));
    });

    section.append(head, body);
    if (state.editing) bindGroupDrag(section, group);

    if (state.editing) {
      const addLink = document.createElement("button");
      addLink.type = "button";
      addLink.className = "add-btn add-link";
      addLink.append(iconEl("plus"), document.createTextNode("Add site"));
      addLink.addEventListener("click", async () => {
        group.collapsed = false;
        group.links = group.links || [];
        group.links.push({
          name: "New site",
          url: "https://example.com",
          icon: "globe",
        });
        await saveMenu();
        render();
      });
      section.appendChild(addLink);
    }

    els.groups.appendChild(section);
  });

  const showEmpty = state.editing ? visibleGroups === 0 && Boolean(query) : visibleLinks === 0;
  els.empty.classList.toggle("hidden", !showEmpty);
}

function renderLink(group, link, index, openInNewTab) {
  const row = document.createElement("div");
  const status = state.status[link.url];
  const offline = status && status.online === false;
  row.className = `link-row${offline ? " offline" : ""}${state.editing ? " editing" : ""}`;

  const iconBtn = document.createElement("button");
  iconBtn.type = "button";
  iconBtn.className = "link-icon-btn";
  iconBtn.title = state.editing ? "Change site icon" : link.name;
  const visual = document.createElement("span");
  visual.className = "site-visual";
  const fallback = iconEl(link.icon || "globe");
  const img = document.createElement("img");
  img.alt = "";
  img.src = `/api/favicon?url=${encodeURIComponent(link.url)}`;
  img.addEventListener("error", () => {
    img.replaceWith(fallback);
  });
  visual.appendChild(img);
  iconBtn.appendChild(visual);
  if (state.editing) {
    iconBtn.addEventListener("click", () => {
      openPicker({ type: "link", groupId: group.id, index, current: link.icon || "globe" });
    });
  } else {
    iconBtn.disabled = true;
  }

  if (state.editing) {
    row.appendChild(dragHandle("Drag to reorder site"));
    const fields = document.createElement("div");
    fields.className = "edit-fields";
    const nameLabel = document.createElement("label");
    nameLabel.textContent = "Name";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.value = link.name;
    nameInput.addEventListener("change", async () => {
      link.name = nameInput.value.trim() || link.name;
      nameInput.value = link.name;
      await saveMenu();
    });
    nameLabel.appendChild(nameInput);

    const urlLabel = document.createElement("label");
    urlLabel.textContent = "URL";
    const urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.value = link.url;
    urlInput.addEventListener("change", async () => {
      const next = urlInput.value.trim();
      if (!/^https?:\/\//i.test(next)) {
        showError("Site URLs must start with http:// or https://");
        urlInput.value = link.url;
        return;
      }
      link.url = next;
      await saveMenu();
      await loadStatus(true);
    });
    urlLabel.appendChild(urlInput);
    fields.append(nameLabel, urlLabel);

    const actions = document.createElement("div");
    actions.className = "row-actions";
    const linkCount = (group.links || []).length;
    actions.append(
      moveButton("Move site up", "arrow-up", index === 0, async () => {
        if (!moveItem(group.links, index, -1)) return;
        await saveMenu();
        render();
      }),
      moveButton("Move site down", "arrow-down", index === linkCount - 1, async () => {
        if (!moveItem(group.links, index, 1)) return;
        await saveMenu();
        render();
      })
    );

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-btn danger";
    remove.title = "Delete site";
    remove.appendChild(iconEl("trash-2"));
    remove.addEventListener("click", async () => {
      if (!window.confirm(`Delete "${link.name}"?`)) return;
      group.links.splice(index, 1);
      await saveMenu();
      render();
    });
    actions.appendChild(remove);

    row.append(iconBtn, fields, actions);
    bindLinkDrag(row, group, index);
    return row;
  }

  const anchor = document.createElement("a");
  anchor.href = link.url;
  if (openInNewTab) {
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
  }
  const name = document.createElement("span");
  name.className = "link-name";
  name.textContent = link.name;
  anchor.append(name);

  const badge = document.createElement("span");
  badge.className = "offline-badge";
  badge.title = "Site appears offline";
  badge.appendChild(iconEl("wifi-off"));

  row.append(iconBtn, anchor, badge);
  return row;
}

async function saveMenu() {
  showError("");
  const response = await fetch("/api/menu", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: state.config.site?.title || "Web Menu",
      subtitle: state.config.site?.subtitle || "",
      groups: state.config.groups || [],
    }),
  });
  const payload = await response.json();
  if (!response.ok) {
    showError(payload.error || "Could not save changes");
    state.config = await (await fetch("/api/config")).json();
    applySiteText();
    render();
    return false;
  }
  state.config = payload.config;
  applySiteText();
  return true;
}

async function toggleGroup(group) {
  group.collapsed = !group.collapsed;
  render();
  await fetch("/api/group", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: group.id, collapsed: group.collapsed }),
  });
}

function openPicker(target) {
  state.picker = target;
  els.picker.classList.remove("hidden");
  els.pickerFilter.value = "";
  renderPickerGrid("");
  els.pickerFilter.focus();
}

function closePicker() {
  state.picker = null;
  els.picker.classList.add("hidden");
}

function renderPickerGrid(filter) {
  const query = filter.trim().toLowerCase();
  const names = state.icons.filter((name) => !query || name.includes(query)).slice(0, 400);
  els.pickerGrid.innerHTML = "";
  names.forEach((name) => {
    const button = document.createElement("button");
    button.type = "button";
    button.title = name;
    button.classList.toggle("selected", state.picker?.current === name);
    button.appendChild(iconEl(name));
    button.addEventListener("click", () => chooseIcon(name));
    els.pickerGrid.appendChild(button);
  });
}

async function chooseIcon(name) {
  const target = state.picker;
  if (!target) return;
  if (target.type === "group") {
    const group = state.config.groups.find((item) => item.id === target.groupId);
    if (group) group.icon = name;
  } else {
    const group = state.config.groups.find((item) => item.id === target.groupId);
    if (group?.links?.[target.index]) group.links[target.index].icon = name;
  }
  closePicker();
  await saveMenu();
  render();
}

async function loadStatus(refresh = false) {
  const response = await fetch(`/api/status${refresh ? "?refresh=1" : ""}`);
  const payload = await response.json();
  state.status = payload.sites || {};
  render();
}

async function boot() {
  applyIcons();
  tickClock();
  setInterval(tickClock, 1000);

  const [configRes, iconsRes] = await Promise.all([fetch("/api/config"), fetch("/api/icons")]);
  state.config = await configRes.json();
  state.icons = (await iconsRes.json()).icons || [];

  applySiteText();
  applyScheme(state.config);
  fillSchemes(state.config);
  render();
  await loadStatus(true);

  const interval = Math.max(10, Number(state.config.settings?.check_interval_seconds) || 45) * 1000;
  setInterval(() => loadStatus(true), interval);

  els.search.addEventListener("input", () => {
    state.query = els.search.value;
    render();
  });

  els.scheme.addEventListener("change", async () => {
    const color_scheme = els.scheme.value;
    state.config.settings.color_scheme = color_scheme;
    applyScheme(state.config);
    await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ color_scheme }),
    });
  });

  els.editToggle.addEventListener("click", async () => {
    if (state.editing) {
      state.config.site = state.config.site || {};
      state.config.site.title = els.editSiteTitle.value.trim() || state.config.site.title;
      state.config.site.subtitle = els.editSiteSubtitle.value.trim();
      const saved = await saveMenu();
      if (!saved) return;
      setEditing(false);
      await loadStatus(true);
      return;
    }
    setEditing(true);
  });

  els.editSiteTitle.addEventListener("change", async () => {
    state.config.site = state.config.site || {};
    state.config.site.title = els.editSiteTitle.value.trim() || state.config.site.title;
    els.editSiteTitle.value = state.config.site.title;
    await saveMenu();
  });

  els.editSiteSubtitle.addEventListener("change", async () => {
    state.config.site = state.config.site || {};
    state.config.site.subtitle = els.editSiteSubtitle.value.trim();
    await saveMenu();
  });

  els.addGroup.addEventListener("click", async () => {
    state.config.groups = state.config.groups || [];
    state.config.groups.push({
      id: `group-${Date.now()}`,
      title: "New group",
      icon: "folder",
      collapsed: false,
      links: [],
    });
    await saveMenu();
    render();
  });

  els.pickerClose.addEventListener("click", closePicker);
  els.picker.addEventListener("click", (event) => {
    if (event.target === els.picker) closePicker();
  });
  els.pickerFilter.addEventListener("input", () => renderPickerGrid(els.pickerFilter.value));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePicker();
    if (
      event.key === "/" &&
      document.activeElement !== els.search &&
      document.activeElement !== els.pickerFilter &&
      document.activeElement?.tagName !== "INPUT"
    ) {
      event.preventDefault();
      els.search.focus();
    }
  });
}

boot().catch((error) => {
  els.groups.innerHTML = `<p class="empty-state">Could not load the menu: ${error.message}</p>`;
});
