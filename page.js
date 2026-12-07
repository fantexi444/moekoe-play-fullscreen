/**
 * 页面主世界脚本（page.js）
 * 由 content.js 以 <script src> 方式注入，运行在页面自身环境里，
 * 这样才能调用 HTML5 Fullscreen API，并且能访问 window.electron。
 */
(() => {
  if (window.__mkfsPageReady) return;
  window.__mkfsPageReady = true;

  const doc = document;
  const root = doc.documentElement;

  const isFullscreen = () => !!(doc.fullscreenElement || doc.webkitFullscreenElement);
  let busy = false;

  const broadcast = () => {
    root.classList.toggle('mkfs-fs', isFullscreen());
    doc.dispatchEvent(new CustomEvent('mkfs:changed'));
  };

  async function enterFullscreen() {
    const req = root.requestFullscreen || root.webkitRequestFullscreen;
    if (typeof req === 'function') {
      try {
        await req.call(root, { navigationUI: 'hide' });
        return;
      } catch (err) {
        console.warn('[播放页全屏] requestFullscreen 失败，回退到窗口最大化：', err);
      }
    }
    // 兜底：走应用自己的窗口控制通道（最大化）
    try {
      window.electron?.ipcRenderer?.send('window-control', 'maximize');
    } catch (err) {
      console.warn('[播放页全屏] 最大化回退也失败了：', err);
    }
  }

  async function exitFullscreen() {
    const ex = doc.exitFullscreen || doc.webkitExitFullscreen;
    if (typeof ex === 'function') {
      try {
        await ex.call(doc);
        return;
      } catch (err) {
        console.warn('[播放页全屏] exitFullscreen 失败：', err);
      }
    }
    try {
      window.electron?.ipcRenderer?.send('window-control', 'maximize');
    } catch (err) {
      /* 忽略 */
    }
  }

  doc.addEventListener('mkfs:toggle', async () => {
    if (busy) return;
    busy = true;
    try {
      if (isFullscreen()) await exitFullscreen();
      else await enterFullscreen();
    } finally {
      setTimeout(() => { busy = false; broadcast(); }, 350);
    }
  });

  doc.addEventListener('fullscreenchange', broadcast);
  doc.addEventListener('webkitfullscreenchange', broadcast);

  // 启动时同步一次状态
  window.addEventListener('load', broadcast, { once: true });
  broadcast();
})();