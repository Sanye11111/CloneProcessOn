import { siteOrigin } from '/workbench-origin.js';

window.addEventListener('message', event => {
    if (event.origin !== siteOrigin || event.source !== parent ||
        event.data?.action !== 'preview' || typeof event.data.xml !== 'string') return;
    const stage = document.querySelector('#stage');
    const graph = document.createElement('div');
    graph.className = 'mxgraph';
    graph.setAttribute('data-mxgraph', JSON.stringify({
        xml: event.data.xml, lightbox: false, nav: true, resize: true,
        toolbar: 'pages zoom', 'toolbar-nohide': true, highlight: 'none'
    }));
    stage.replaceChildren(graph);
    try { GraphViewer.processElements(); }
    catch { stage.textContent = '此文件无法预览。'; }
});

document.addEventListener('click', event => {
    if (event.target.closest('a')) event.preventDefault();
}, true);
