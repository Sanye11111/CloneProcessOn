/**
 * Configuration hook based on draw.io v32.8.2.
 * Copyright (c) 2006-2024, JGraph Holdings Ltd
 * Copyright (c) 2006-2024, draw.io AG
 * Modified for the CloneProcessOn host. Licensed under Apache-2.0.
 */
window.ICONSEARCH_PATH = null;
window.ICON_SERVICE_PATH = null;

const hostStyles = document.createElement('link');
hostStyles.rel = 'stylesheet';
hostStyles.href = '/host.css';
document.head.appendChild(hostStyles);

if (urlParams.embed === '1' && urlParams.ui === 'kennedy') {
    mxResources.parse('canvas=画布');
    Menus.prototype.defaultMenuItems = ['file', 'edit', 'select', 'view', 'insert', 'canvas', 'arrange'];
    const initializeMenus = Menus.prototype.init;
    Menus.prototype.init = function () {
        initializeMenus.apply(this, arguments);
        this.put('select', new Menu(mxUtils.bind(this, function (menu, parent) {
            this.addMenuItems(menu, ['selectAll', 'selectVertices', 'selectEdges', 'selectNone', '-', 'lockUnlock'], parent);
        })));
        this.put('canvas', new Menu(mxUtils.bind(this, function (menu, parent) {
            this.addMenuItems(menu, ['pageView', 'pageScale', 'grid', 'guides', 'connectionArrows', 'connectionPoints', '-', 'pageSetup'], parent);
        })));
    };
    const getLibraryTitle = StorageLibrary.prototype.getTitle;
    StorageLibrary.prototype.getTitle = function () {
        return this.title === '.scratchpad' ? '我的组件' : getLibraryTitle.apply(this, arguments);
    };
    const initialize = EditorUi.prototype.init;
    EditorUi.prototype.init = function () {
        const result = initialize.apply(this, arguments);
        const openPanels = () => {
            this.removeListener(openPanels);
            if (innerWidth < 800) return;
            if (!this.isShapesPanelVisible()) this.toggleShapesPanel(true, true);
            const sidebar = this.sidebarContainer;
            if (!sidebar || sidebar.querySelector('.cpo-panel-tabs')) return;
            const tabs = document.createElement('div');
            tabs.className = 'cpo-panel-tabs';
            const shapes = document.createElement('button');
            shapes.type = 'button';
            shapes.textContent = '图形库';
            shapes.setAttribute('aria-pressed', 'true');
            const components = document.createElement('button');
            components.type = 'button';
            components.textContent = '我的组件';
            components.setAttribute('aria-pressed', 'false');
            const setPanel = showComponents => {
                shapes.setAttribute('aria-pressed', String(!showComponents));
                components.setAttribute('aria-pressed', String(showComponents));
                if (!showComponents && this.scratchpad != null) this.closeLibrary(this.scratchpad);
                if (showComponents && this.scratchpad == null) this.toggleScratchpad();
                if (showComponents) {
                    for (const [id, elements] of Object.entries(this.sidebar?.palettes ?? {})) {
                        if (id === 'L.scratchpad') continue;
                        for (const element of elements) element.style.display = 'none';
                    }
                }
                const updatePalettes = () => {
                    for (const [id, elements] of Object.entries(this.sidebar?.palettes ?? {})) {
                        const visible = showComponents ? id === 'L.scratchpad' : id !== 'L.scratchpad';
                        for (const element of elements) element.style.display = visible ? '' : 'none';
                    }
                    if (showComponents) this.sidebar?.palettes?.['L.scratchpad']?.[0]?.scrollIntoView({ block: 'start' });
                };
                window.setTimeout(updatePalettes, 120);
                window.setTimeout(updatePalettes, 450);
            };
            shapes.addEventListener('click', () => setPanel(false));
            components.addEventListener('click', () => setPanel(true));
            this.actions.addAction('cpoShapesPanel', () => setPanel(false));
            this.actions.addAction('cpoComponentsPanel', () => setPanel(!components.getAttribute('aria-pressed') ||
                components.getAttribute('aria-pressed') !== 'true'));
            tabs.append(shapes, components);
            sidebar.insertBefore(tabs, sidebar.firstChild);
        };
        this.addListener('embedLoaded', openPanels);
        return result;
    };
}

document.addEventListener('click', event => {
    const anchor = event.target.closest?.('a[href]');
    if (anchor && /^https?:/.test(anchor.href) && new URL(anchor.href).origin !== location.origin) {
        event.preventDefault();
        event.stopImmediatePropagation();
    }
}, true);
