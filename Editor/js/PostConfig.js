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
