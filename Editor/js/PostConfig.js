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
    EditorUi.prototype.isScratchpadEnabled = () => false;
    const initialize = EditorUi.prototype.init;
    EditorUi.prototype.init = function () {
        const result = initialize.apply(this, arguments);
        const openPanels = () => {
            this.removeListener(openPanels);
            if (innerWidth < 1024) return;
            if (!this.isShapesPanelVisible()) this.toggleShapesPanel(true, true);
            if (!this.isFormatPanelVisible()) this.toggleFormatPanel(true);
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
