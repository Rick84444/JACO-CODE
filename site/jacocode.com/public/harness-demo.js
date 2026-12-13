// Shows the Chat Harness demo only when a recording has been published at /demo/chat-harness.mp4.
(() => {
  const figure = document.getElementById('harness-demo');
  const video = figure && figure.querySelector('video');
  if (!video) return;
  const src = '/demo/chat-harness.mp4';
  fetch(src, { method: 'HEAD' }).then(response => {
    if (!response.ok || !/^video\//.test(response.headers.get('content-type') || '')) return;
    video.src = src;
    figure.hidden = false;
  }).catch(() => {});
})();
