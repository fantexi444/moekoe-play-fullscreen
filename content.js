/**
 * 隔离世界脚本（content.js）
 *
 * 设计原则：不碰应用的组件树，不监听全页 DOM 变化。
 * - 按钮挂在 <body> 上，用 fixed 定位，和应用内部结构完全解耦
 * - 只有播放页（.lyrics-screen）出现时才创建，离开就移除
 * - 全脚本只有 1 个 700ms 心跳 + 几个原始事件监听，开销可忽略
 */
(() => {
  if (window.__mkfsContentReady) return;
  window.__mkfsContentReady = true;

  const BTN_ID = 'mkfs-fullscreen-btn';
  const IDLE_DELAY = 2000;
  const TICK = 700;

  const ICON_EXPAND =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3H5a2 2 0 0 0-2 2v4"/><path d="M15 3h4a2 2 0 0 1 2 2v4"/><path d="M9 21H5a2 2 0 0 1-2-2v-4"/><path d="M15 21h4a2 2 0 0 0 2-2v-4"/></svg>';
  const ICON_COMPRESS =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9h4a2 2 0 0 0 2-2V3"/><path d="M21 9h-4a2 2 0 0 1-2-2V3"/><path d="M3 15h4a2 2 0 0 1 2 2v4"/><path d="M21 15h-4a2 2 0 0 0-2 2v4"/></svg>';
  const ICON_VOL =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6.5 9H3v6h3.5L11 19V5z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6"/><path d="M18.3 6.5a8 8 0 0 1 0 11"/></svg>';
  const ICON_MUTE =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6.5 9H3v6h3.5L11 19V5z"/><path d="M16 9.5l4.5 4.5"/><path d="M20.5 9.5 16 14"/></svg>';
  const ICON_MINUS =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5.5 5.5 9H2.5v6h3L9.5 18.5V5.5z"/><path d="M13.9 9.3a4.2 4.2 0 0 1 0 5.4"/></svg>';
  const ICON_PLUS =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5.5 5.5 9H2.5v6h3L9.5 18.5V5.5z"/><path d="M13.9 9.3a4.2 4.2 0 0 1 0 5.4"/><path d="M17 7.8a7.6 7.6 0 0 1 0 8.5"/><path d="M19.8 5.9a11 11 0 0 1 0 12.3"/></svg>';

  const root = document.documentElement;
  let btn = null;
  let vol = null;
  let volTrack = null;
  let volMute = null;
  let volFill = null;
  let dragging = false;
  let lastVol = 60;
  let lastActivity = Date.now();
  let hiddenApplied = false;
  let pageInjected = false;

  const isFullscreen = () =>
    !!(document.fullscreenElement || document.webkitFullscreenElement);

  const isPlaying = () => {
    const audio = document.querySelector('audio');
    if (audio) return !audio.paused && !audio.ended;
    // 兜底：应用用 Font Awesome 图标表示播放状态，出现 fa-pause 即正在播放
    return !!document.querySelector('[class*="fa-pause"]');
  };

  function injectPageScript() {
    if (pageInjected) return;
    pageInjected = true;
    try {
      const script = document.createElement('script');
      script.src = chrome.runtime.getURL('page.js');
      script.async = false;
      script.onload = () => script.remove();
      (document.head || root).appendChild(script);
    } catch (err) {
      console.warn('[播放页全屏] 注入页面脚本失败：', err);
    }
  }

  function syncIcon() {
    if (!btn) return;
    const state = isFullscreen() ? 'fs' : 'normal';
    if (btn.dataset.state === state) return;
    btn.dataset.state = state;
    btn.innerHTML = state === 'fs' ? ICON_COMPRESS : ICON_EXPAND;
    const label = state === 'fs' ? '退出全屏（Esc）' : '全屏播放';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }

  function mount() {
    if (btn && btn.isConnected) {
      syncIcon();
      return;
    }
    if (!document.querySelector('.lyrics-screen, .lyrics-bg')) {
      btn = null;
      return;
    }
    btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.className = 'mkfs-btn';
    btn.type = 'button';
    btn.dataset.state = 'normal';
    btn.innerHTML = ICON_EXPAND;
    btn.title = '全屏播放';
    btn.addEventListener('pointerenter', onActivity);
    btn.addEventListener('pointermove', onActivity, { passive: true });
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      document.dispatchEvent(new CustomEvent('mkfs:toggle'));
    });
    // 挂在 body，不进入应用的组件树
    (document.body || root).appendChild(btn);
    syncIcon();
    mountVol();
  }

  /* ---- 音量条：只读写应用自己的音量 input，不碰音频对象 ---- */
  function mountVol() {
    if (vol && vol.isConnected) {
      positionVol();
      return;
    }
    const page = document.querySelector('.lyrics-screen');
    if (!page) return;
    vol = document.createElement('div');
    vol.className = 'mkfs-vol';
    vol.innerHTML =
      '<div class="mkfs-vol-row">' +
      '<button class="mkfs-vol-mute" type="button" aria-label="静音"></button>' +
      '<div class="mkfs-vol-track"><span class="mkfs-vol-fill"></span></div>' +
      '</div>' +
      '<div class="mkfs-vol-actions">' +
      '<button class="mkfs-vol-step" data-step="-5" type="button" aria-label="减小音量"></button>' +
      '<button class="mkfs-vol-step" data-step="5" type="button" aria-label="增大音量"></button>' +
      '</div>';
    volMute = vol.querySelector('.mkfs-vol-mute');
    volTrack = vol.querySelector('.mkfs-vol-track');
    volFill = vol.querySelector('.mkfs-vol-fill');
    volMute.innerHTML = ICON_VOL;
    volMute.addEventListener('click', onMuteClick);
    const steps = vol.querySelectorAll('.mkfs-vol-step');
    if (steps[0]) steps[0].innerHTML = ICON_MINUS;
    if (steps[1]) steps[1].innerHTML = ICON_PLUS;
    vol.addEventListener('click', onStepClick);
    volTrack.addEventListener('pointerdown', onVolDown);
    vol.addEventListener('pointerenter', onActivity);
    page.appendChild(vol);
    positionVol();
    paintVol();
  }

  // 横向：轨道与上方歌曲进度条左右对齐，喇叭放在轨道左侧之外
  // 纵向：与播放键那一排的间距，等于播放键与进度条之间的间距
  const ICON_SPACE = 30;
  function positionVol() {
    if (!vol) return;
    const page = document.querySelector('.lyrics-screen');
    if (!page) return;
    const progress = page.querySelector('.progress-bar');
    const controls = page.querySelector('.player-controls');
    if (!progress || !controls) return;
    const p = page.getBoundingClientRect();
    const pr = progress.getBoundingClientRect();
    const cr = controls.getBoundingClientRect();
    if (!pr.width || !cr.width) return;

    const gap = Math.max(8, Math.round(cr.top - pr.bottom));
    // 总长（含喇叭）取"短版 200px"和"进度条宽度"的中间值，并整体居中于进度条
    const width = Math.round((200 + pr.width) / 2);
    const left = Math.round(pr.left - p.left + pr.width / 2 - width / 2 - 8);
    const top = Math.round(cr.bottom - p.top + gap - 6);
    const key = left + '/' + top + '/' + width;
    if (vol.dataset.pos === key) return;
    vol.dataset.pos = key;
    vol.style.left = left + 'px';
    vol.style.top = top + 'px';
    vol.style.width = width + 'px';
  }

  function unmountVol() {
    if (vol) vol.remove();
    vol = null;
    volTrack = null;
    volMute = null;
    volFill = null;
    dragging = false;
  }

  function volInput() {
    return (
      document.querySelector('.lyrics-screen .volume-slider input[type=range]') ||
      document.querySelector('.lyrics-screen input[type=range]') ||
      document.querySelector('.volume-slider input[type=range]')
    );
  }

  function readVol() {
    const el = volInput();
    if (!el) return null;
    const max = Number(el.max) || 100;
    const v = Number(el.value);
    if (!isFinite(v)) return null;
    return Math.max(0, Math.min(100, (v / max) * 100));
  }

  function paintVol() {
    if (!volFill) return;
    const pct = readVol();
    const value = pct === null ? 0 : pct;
    volFill.style.width = value + '%';
    if (volMute) {
      const muted = value <= 0;
      if (volMute.dataset.muted !== String(muted)) {
        volMute.dataset.muted = String(muted);
        volMute.innerHTML = muted ? ICON_MUTE : ICON_VOL;
        volMute.setAttribute('aria-label', muted ? '取消静音' : '静音');
        volMute.title = muted ? '取消静音' : '静音';
      }
    }
  }

  function setVol(pct) {
    const el = volInput();
    if (!el) return;
    const max = Number(el.max) || 100;
    el.value = String(Math.round((pct / 100) * max));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (volFill) volFill.style.width = pct + '%';
    paintVol();
  }

  function onMuteClick(event) {
    event.preventDefault();
    event.stopPropagation();
    const pct = readVol();
    if (pct === null) return;
    if (pct > 0) {
      lastVol = pct;
      setVol(0);
    } else {
      setVol(lastVol || 60);
    }
    onActivity();
  }

  function onStepClick(event) {
    const target = event.target.closest ? event.target.closest('.mkfs-vol-step') : null;
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const cur = readVol();
    if (cur === null) return;
    const step = Number(target.dataset.step) || 0;
    const next = Math.max(0, Math.min(100, Math.round(cur) + step));
    setVol(next);
    if (next > 0) lastVol = next;
    onActivity();
  }

  function pctFromEvent(event) {
    if (!volTrack) return null;
    const r = volTrack.getBoundingClientRect();
    if (!r.width) return null;
    return Math.max(0, Math.min(100, ((event.clientX - r.left) / r.width) * 100));
  }

  function onVolDown(event) {
    if (!volTrack) return;
    const pct = pctFromEvent(event);
    if (pct === null) return;
    event.preventDefault();
    event.stopPropagation();
    dragging = true;
    volTrack.setPointerCapture(event.pointerId);
    setVol(pct);
  }

  function onVolMove(event) {
    if (!dragging) return;
    const pct = pctFromEvent(event);
    if (pct !== null) setVol(pct);
  }

  function onVolUp(event) {
    if (!dragging) return;
    dragging = false;
    try {
      volTrack.releasePointerCapture(event.pointerId);
    } catch (err) {
      /* 已释放，忽略 */
    }
  }

  function unmount() {
    if (!btn) return;
    btn.remove();
    btn = null;
    unmountVol();
    if (coverObs) {
      coverObs.disconnect();
      coverObs = null;
      coverHost = null;
    }
    hiddenApplied = false;
    root.classList.remove('mkfs-hidden');
    unmountBg();
  }

  function tick() {
    const hasScreen = !!document.querySelector('.lyrics-screen, .lyrics-bg');
    if (hasScreen) mount();
    else unmount();

    /* 进播放页时只收面板，按钮本身留着别拆——
       拆了再装回去就会出现"先空白、再凭空冒出来"的观感 */
    if (hasScreen) closePanel();
    else mountPanelBtn();

    if (vol && vol.isConnected) {
      positionVol();
      paintVol();
    }

    if (hasScreen) {
      watchCover();
      watchBg();
      document.querySelectorAll('.lyrics-screen .album-art-container img').forEach(upgradeCover);
    }

    const shouldHide = isPlaying() && Date.now() - lastActivity > IDLE_DELAY;
    if (shouldHide !== hiddenApplied) {
      hiddenApplied = shouldHide;
      root.classList.toggle('mkfs-hidden', shouldHide);
    }
  }

  function onActivity() {
    lastActivity = Date.now();
    if (hiddenApplied) {
      hiddenApplied = false;
      root.classList.remove('mkfs-hidden');
    }
  }

  injectPageScript();

  ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'].forEach((type) => {
    document.addEventListener(type, onActivity, { passive: true, capture: true });
  });

  document.addEventListener('mkfs:changed', syncIcon);

  // 回车切换全屏：只在播放页生效，输入框内不拦截（preventDefault 顺带避免按钮被回车二次触发）
  document.addEventListener('keydown', (event) => {
    const t = event.target;
    if (event.key !== 'Enter' || event.isComposing) return;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (!document.querySelector('.lyrics-screen')) return;
    event.preventDefault();
    document.dispatchEvent(new CustomEvent('mkfs:toggle'));
  });
  document.addEventListener('pointermove', onVolMove, { passive: true });
  document.addEventListener('pointerup', onVolUp);
  document.addEventListener('pointercancel', onVolUp);
  document.addEventListener('fullscreenchange', () => {
    onActivity();
    syncIcon();
  });

  // 兜底：即使有透明图层挡住了箭头，只要点在它附近也算点中
  const CLOSE_PAD = 10;
  document.addEventListener(
    'pointerdown',
    (event) => {
      const closeBtn = document.querySelector('.lyrics-screen .close-btn');
      if (!closeBtn || closeBtn.contains(event.target)) return;
      if (btn && btn.contains(event.target)) return;
      const r = closeBtn.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const { clientX: x, clientY: y } = event;
      if (
        x >= r.left - CLOSE_PAD &&
        x <= r.right + CLOSE_PAD &&
        y >= r.top - CLOSE_PAD &&
        y <= r.bottom + CLOSE_PAD
      ) {
        event.preventDefault();
        event.stopPropagation();
        closeBtn.click();
      }
    },
    { capture: true }
  );

  /* ---- 封面手势：轻点=播放/暂停，左右滑=切歌，上下滑=换封面形态 ---- */
  const COVER_SELECTOR = '.lyrics-screen .album-art-container';
  const SWIPE_X = 60;
  const SWIPE_Y = 50;

  let gActive = false;
  let gEl = null;
  let gStartX = 0;
  let gStartY = 0;
  let gAxis = '';
  let gMoved = false;
  let gSuppressClick = false;
  let gBypass = false;
  let swapUntil = 0;

  function coverOf(node) {
    return node && node.closest ? node.closest(COVER_SELECTOR) : null;
  }

  function controlOf(icon) {
    return icon.closest('.control-btn') || icon.parentElement;
  }

  function clickControl(selector) {
    const icons = document.querySelectorAll(
      '.lyrics-screen .player-controls [class*="' + selector + '"]'
    );
    for (const icon of icons) {
      const hit = controlOf(icon);
      if (hit) {
        hit.click();
        onActivity();
        return true;
      }
    }
    return false;
  }

  function togglePlay() {
    if (!clickControl('fa-play') && !clickControl('fa-pause')) return;
  }

  // 用原来那套点击逻辑切换封面形态：模拟一次真实点击，自身监听让路
  function switchCover(el) {
    if (!el) return;
    gBypass = true;
    try {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    } finally {
      gBypass = false;
    }
    onActivity();
  }

  // 松手：没到阈值就顺着滑回去（缓出，不回弹）
  function glideBack(el) {
    if (!el) return;
    el.style.transition = 'transform .24s ease-out, opacity .24s ease-out';
    el.style.transform = 'translate3d(0,0,0)';
    el.style.opacity = '1';
    setTimeout(() => {
      if (!el.isConnected) return;
      el.style.transition = '';
      el.style.transform = '';
      el.style.opacity = '';
    }, 260);
  }

  // 松开即归零，不做任何位移动画，避免看起来像回弹
  function commitReset(el) {
    if (!el) return;
    el.classList.remove('mkfs-drag');
    el.classList.remove('mkfs-vinyl');
    el.style.transition = 'none';
    el.style.transform = 'translate3d(0,0,0)';
    el.style.opacity = '1';
    el.style.willChange = '';
    requestAnimationFrame(() => {
      if (!el.isConnected) return;
      el.style.transform = '';
      el.style.opacity = '';
      requestAnimationFrame(() => {
        if (el.isConnected) el.style.transition = '';
      });
    });
  }

  // 切歌：旧封面彻底藏起来（不许它回到原位），
  // 等下一首封面真正画出来，再淡入下一首
  let pendingReveal = null;
  let pendingDir = '';
  let pendingHold = 0;
  let pendingAt = 0;
  let pendingPoll = 0;
  let pendingOldImg = null;
  let pendingOldSrc = '';
  let revealTimer = 0;
  let holdTimer = 0;

  function commitReplace(el, dir, hold, oldImg, oldSrc) {
    if (!el) return;
    clearTimeout(revealTimer);
    clearTimeout(holdTimer);
    clearTimeout(pendingPoll);
    el.classList.remove('mkfs-drag');
    el.classList.remove('mkfs-vinyl');
    el.classList.remove('mkfs-fade-in', 'mkfs-in-left', 'mkfs-in-right');
    el.style.transition = 'none';
    el.style.transform = 'translate3d(0,0,0)';
    el.style.opacity = '0';
    el.style.willChange = '';
    // 整块封面区先空着：应用如果在这一刻重建了节点，也跟着一起藏住，
    // 否则新节点会带着上一首的旧位图直接出现在原位，就是"闪回上一张"
    const page = el.closest('.lyrics-screen');
    if (page) page.classList.add('mkfs-cover-blank');
    pendingReveal = el;
    pendingDir = dir || '';
    pendingHold = hold || 0;
    pendingAt = Date.now();
    pendingOldImg = oldImg || null;
    pendingOldSrc = oldSrc || '';
    // 兜底：快照会一直盖着，这里只防止极端情况下永不显示
    revealTimer = setTimeout(() => {
      if (pendingReveal === el) revealCover(el);
    }, 10000 + pendingHold);
    waitPainted(el);
  }

  // 等"这一首"的封面真正解码完成：上一位的旧位图在某些情况下会继续显示几帧，
  // 那样就会先看到上一首封面再跳成这一首，所以这里要一直等到位图换掉为止。
  // 拿不到新图就一直保持空白（宁可不显示，也不能显示上一首）
  function waitPainted(el) {
    const t0 = Date.now();
    const check = () => {
      if (!pendingReveal) return;
      // 应用有可能在换歌时把整块封面重建掉：一律盯"现在页面上那块"
      const cur = document.querySelector(COVER_SELECTOR) || el;
      if (!cur) return;
      const imgs = cur.querySelectorAll('img');
      let ready = imgs.length === 0;
      let stillOld = imgs.length > 0;
      for (const img of imgs) {
        const src = img.currentSrc || img.src || '';
        if (!src) {
          stillOld = false;
          continue;
        }
        if (src === pendingOldSrc) continue;
        stillOld = false;
        if (img.complete && img.naturalWidth > 0) {
          ready = true;
          break;
        }
      }
      // 源压根没变（同一张专辑连播）时不能无限等，给 400ms 就放行
      if (!ready && stillOld && Date.now() - t0 > 400) ready = true;
      if (ready) {
        pendingReveal = cur;
        return revealCover(cur);
      }
      // 换过源但还没下完：继续等，最多 10 秒兜底
      if (Date.now() - t0 > 10000) {
        pendingReveal = cur;
        return revealCover(cur);
      }
      pendingPoll = setTimeout(check, 50);
    };
    pendingPoll = setTimeout(check, 40);
  }

  function revealNow(el) {
    clearTimeout(revealTimer);
    clearTimeout(holdTimer);
    clearTimeout(pendingPoll);
    const dir = pendingDir;
    pendingReveal = null;
    pendingDir = '';
    pendingHold = 0;
    pendingOldImg = null;
    pendingOldSrc = '';
    if (!el || !el.isConnected) return;
    el.style.transform = '';
    el.style.opacity = '';
    requestAnimationFrame(() => {
      if (el.isConnected) el.style.transition = '';
    });
    // 先解掉"空窗"，紧接着上淡入动画（同一帧内，不会闪出全白的封面）
    const page = el.closest('.lyrics-screen');
    if (page) page.classList.remove('mkfs-cover-blank');
    fadeInCover(el, dir);
  }

  function revealCover(el) {
    if (!el || pendingReveal !== el) return;
    // 图已经加载好了，但还没到最短空白间隔，就再等一会儿，
    // 让"旧的刚走、新的再出现"之间留出呼吸感，避免像弹回去
    const wait = pendingHold - (Date.now() - pendingAt);
    if (wait > 0) {
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => revealNow(el), wait);
      return;
    }
    revealNow(el);
  }

  // 新封面淡入：只动透明度，没有任何缩放/位移
  let fadeTimer = 0;
  function fadeInCover(host, dir) {
    if (!host || !host.isConnected) return;
    clearTimeout(fadeTimer);
    host.classList.remove('mkfs-fade-in', 'mkfs-in-left', 'mkfs-in-right');
    void host.offsetWidth;
    if (dir === 'left') host.classList.add('mkfs-in-left');
    else if (dir === 'right') host.classList.add('mkfs-in-right');
    else host.classList.add('mkfs-fade-in');
    fadeTimer = setTimeout(() => {
      if (host.isConnected) {
        host.classList.remove('mkfs-fade-in', 'mkfs-in-left', 'mkfs-in-right');
      }
    }, 1100);
  }

  /* ---- 封面高清化：应用只取 /stdmusic/120/ 的缩略图（120px），
     放大到 400 CSS 像素（DPR 2 下要 800 物理像素）必然糊。
     同一张图 CDN 上有 1000px 的版本，这里把尺寸段换掉即可 ---- */
  const HD_SIZE = '960';
  function upgradeCover(img) {
    const src = img.getAttribute('src') || '';
    if (!src || img.dataset.hd === src) return;
    const hd = src.replace(/(\/stdmusic\/)\d+(\/)/, '$1' + HD_SIZE + '$2');
    if (hd === src) return;
    img.dataset.hd = hd;
    img.onerror = () => {
      // 高清版取不到就退回原地址，绝不出现破图
      img.onerror = null;
      img.dataset.hd = '';
      img.src = src;
    };
    img.src = hd;
  }

  // 只盯封面这一小块：图片换源（切歌）或内部节点被替换（切形态）时淡入
  let coverObs = null;
  let coverHost = null;
  function watchCover() {
    const host = document.querySelector(COVER_SELECTOR);
    if (host && host === coverHost && coverObs) return;
    if (coverObs) {
      coverObs.disconnect();
      coverObs = null;
    }
    coverHost = host;
    if (!host) return;
    coverObs = new MutationObserver((records) => {
      // 先把低清封面换成高清（在绘制前同步完成，不会闪一张糊图）
      for (const record of records) {
        if (record.type === 'attributes' && record.target.tagName === 'IMG') {
          upgradeCover(record.target);
        } else if (record.type === 'childList') {
          // 切形态时应用会新建 <img>：插入的同一帧就换成高清，
          // 否则会先画一帧 120px 糊图再跳成高清，看着就是"卡一下又闪一下"
          record.addedNodes.forEach((node) => {
            if (node.nodeType !== 1) return;
            if (node.tagName === 'IMG') upgradeCover(node);
            else if (node.querySelectorAll) node.querySelectorAll('img').forEach(upgradeCover);
          });
        }
      }
      if (gActive || pendingReveal) return;
      if (Date.now() < swapUntil) return;
      for (const record of records) {
        if (record.type === 'childList') {
          if (!record.addedNodes.length && !record.removedNodes.length) continue;
        }
        fadeInCover(coverHost);
        return;
      }
    });
    coverObs.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
  }

  // 不再用全局 load 事件判断"新封面好了"：切歌时同一张图会先后触发多次 load
  //（120 缩略图、960 高清、上一首残留的请求），很容易提前放行，
  //看到的还是上一首的位图。改为 waitPainted 里按"位图是否真的换了"来判定。

  // 轻点反馈：轻微按压再回位，不带弹跳
  function tapPulse(el) {
    if (!el) return;
    // 黑胶是深色圆盘，按压缩放时边缘容易显得发黑，这里不做按压动画
    if (el.querySelector('.vinyl-disc')) return;
    el.style.transition = 'transform .11s ease-out';
    el.style.transform = 'scale(0.965)';
    setTimeout(() => {
      if (!el.isConnected) return;
      el.style.transition = 'transform .2s ease-out';
      el.style.transform = '';
      setTimeout(() => {
        if (el.isConnected) el.style.transition = '';
      }, 220);
    }, 105);
  }

  document.addEventListener(
    'pointerdown',
    (event) => {
      const el = coverOf(event.target);
      if (!el) {
        gActive = false;
        gEl = null;
        return;
      }
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      gActive = true;
      gEl = el;
      gStartX = event.clientX;
      gStartY = event.clientY;
      gAxis = '';
      gMoved = false;
      gSuppressClick = false;
      el.style.transition = 'none';
      el.style.willChange = 'transform, opacity';
    },
    { capture: true, passive: true }
  );

  document.addEventListener(
    'pointermove',
    (event) => {
      if (!gActive || !gEl) return;
      const dx = event.clientX - gStartX;
      const dy = event.clientY - gStartY;
      if (!gAxis) {
        if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
        gAxis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      }
      gMoved = true;
      // 真正开始拖动了才加立体质感，单纯点一下不会出现任何投影
      if (!gEl.classList.contains('mkfs-drag')) {
        if (gEl.querySelector('.vinyl-disc')) gEl.classList.add('mkfs-vinyl');
        gEl.classList.add('mkfs-drag');
      }
      // 锁定单轴：横向只走左右，纵向只走上下
      if (gAxis === 'x') {
        // 横向：位移 + 绕 Y 轴倾斜（带透视），做出立体翻面的质感
        const rot = Math.max(-18, Math.min(18, dx / 12));
        const shrink = 1 - Math.min(0.045, Math.abs(dx) / 2200);
        gEl.style.transform =
          'perspective(1000px) translate3d(' +
          dx +
          'px,0,0) rotateY(' +
          rot +
          'deg) scale(' +
          shrink +
          ')';
      } else {
        gEl.style.transform = 'translate3d(0,' + dy + 'px,0)';
      }
      const dist = gAxis === 'x' ? Math.abs(dx) : Math.abs(dy);
      // 越远越浅；横向淡得更慢一些，滑到一半也还看得清封面
      gEl.style.opacity = String(
        gAxis === 'x' ? Math.max(0.32, 1 - dist / 560) : Math.max(0.15, 1 - dist / 240)
      );
    },
    { capture: true, passive: true }
  );

  // 上下切换形态：旧形态顺着手指方向"被甩出去"（继续往前飞 + 淡掉），
  // 新的形态同时在原位出现。全程没有归位、没有回弹
  function flyAway(el, dy, swap) {
    if (!el) return swap();
    const page = el.closest('.lyrics-screen') || document.querySelector('.lyrics-screen');
    if (pendingReveal === el) {
      clearTimeout(revealTimer);
      clearTimeout(holdTimer);
      clearTimeout(pendingPoll);
      pendingReveal = null;
    }
    // 先在"松手时的实际位置"拍一张快照（此时元素上还带着拖动的位移）
    const dir = dy >= 0 ? 1 : -1;
    let ghost = null;
    try {
      const r = el.getBoundingClientRect();
      ghost = el.cloneNode(true);
      ghost.classList.remove('mkfs-drag', 'mkfs-vinyl', 'mkfs-fade-in', 'mkfs-in-left', 'mkfs-in-right');
      ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      ghost.style.cssText =
        'position:fixed;left:' + Math.round(r.left) + 'px;top:' + Math.round(r.top) +
        'px;width:' + Math.round(r.width) + 'px;height:' + Math.round(r.height) +
        'px;margin:0;transform:none;opacity:1;pointer-events:none;z-index:5;will-change:transform,opacity;' +
        'transition:transform .36s cubic-bezier(.32,.94,.4,1),opacity .32s ease-out;';
      (page || document.body).appendChild(ghost);
    } catch (err) {
      ghost = null;
    }
    swapUntil = Date.now() + 900;
    // 真实节点归位后先整块藏住：应用换形态时可能新旧两个节点并存一帧，
    // 那一帧就会露出另一种形态，看着就是"闪一下黑胶"
    el.classList.remove('mkfs-drag', 'mkfs-vinyl');
    el.style.transition = 'none';
    el.style.transform = 'translate3d(0,0,0)';
    el.style.willChange = '';
    if (page) page.classList.add('mkfs-cover-blank');
    swap();
    if (ghost) {
      // 顺着甩出去的方向继续飞：滑得越远飞得越多
      const fly = dir * Math.min(280, 140 + Math.abs(dy) * 0.7);
      requestAnimationFrame(() => {
        if (!ghost.isConnected) return;
        ghost.style.transform = 'translate3d(0,' + fly + 'px,0)';
        ghost.style.opacity = '0';
      });
      setTimeout(() => ghost.remove(), 420);
    }
    // 甩出去之后再让新形态轻轻浮现，不硬切
    setTimeout(() => {
      const cur = document.querySelector(COVER_SELECTOR);
      if (page) page.classList.remove('mkfs-cover-blank');
      if (!cur) return;
      cur.style.transition = 'none';
      cur.style.opacity = '0';
      void cur.offsetWidth;
      cur.style.transition = 'opacity .3s ease-out';
      cur.style.opacity = '1';
      setTimeout(() => {
        if (cur.isConnected) {
          cur.style.transition = '';
          cur.style.opacity = '';
        }
      }, 340);
    }, 280);
  }

  function endGesture(event) {
    if (!gActive) return;
    const el = gEl;
    const dx = event.clientX - gStartX;
    const dy = event.clientY - gStartY;
    const axis = gAxis;
    const moved = gMoved;
    gActive = false;
    gAxis = '';
    gEl = null;
    if (!moved) {
      if (el) {
        el.classList.remove('mkfs-drag');
    el.classList.remove('mkfs-vinyl');
        el.style.transition = '';
        el.style.willChange = '';
      }
      return;
    }
    gSuppressClick = true;
    setTimeout(() => {
      gSuppressClick = false;
    }, 360);
    if (axis === 'x' && Math.abs(dx) >= SWIPE_X) {
      // 右滑 = 下一首，左滑 = 上一首：旧封面直接退场，
      // 新封面从"滑动的反方向"推入（右滑从左侧来，左滑从右侧来）
      // 记下当前这张图的节点与地址，等它真的被换成下一首的位图后再放行
      const img = el ? el.querySelector('img') : null;
      const oldSrc = img ? img.currentSrc || img.src || '' : '';
      commitReplace(el, dx > 0 ? 'left' : 'right', 0, img, oldSrc);
      clickControl(dx > 0 ? 'fa-step-backward' : 'fa-step-forward');
    } else if (axis === 'y' && Math.abs(dy) >= SWIPE_Y) {
      // 上下切换形态：旧形态顺着手指方向甩出去，新形态同时出现在原位
      flyAway(el, dy, () => switchCover(el));
    } else {
      commitReset(el);
    }
  }

  document.addEventListener('pointerup', endGesture, { capture: true, passive: true });
  document.addEventListener('pointercancel', endGesture, { capture: true, passive: true });

  document.addEventListener(
    'click',
    (event) => {
      if (gBypass) return;
      if (!coverOf(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (gSuppressClick) {
        gSuppressClick = false;
        return;
      }
      tapPulse(coverOf(event.target));
      togglePlay();
    },
    { capture: true }
  );

  /* ---- 歌词背景：切歌时旧背景缓缓淡出、新背景浮现 ----
     应用是直接给 .lyrics-bg 换 background-image，换的那一帧是硬切。
     这里在切换时抓一份旧图盖在上层，用 1 秒淡掉，下面新背景同时显现。
     只盯 .lyrics-bg 这一个节点的 style，不监听整页；封面模式（应用自己
     用 .lyrics-bg-image 叠层做淡入）不介入，避免双重动画。 */
  let bgHost = null;
  let bgObs = null;
  let bgLast = '';
  let bgGhost = null;
  let bgRaf = 0;
  let bgTimer = 0;

  function bgKey(host) {
    const inline = (host.style && host.style.backgroundImage) || '';
    return inline === 'none' ? '' : inline;
  }

  function bgFade(host, prev) {
    const m = /url\((['"]?)(.*?)\1\)/.exec(prev);
    if (!m) return;
    if (!bgGhost || !bgGhost.isConnected) {
      bgGhost = document.createElement('div');
      bgGhost.className = 'mkfs-bg-ghost';
    }
    // 插在图片之上、歌词层之下：歌词层自带 z-index，不会被我遮住
    const screen = host.querySelector('.lyrics-screen');
    if (screen && screen.parentNode === host) host.insertBefore(bgGhost, screen);
    else if (bgGhost.parentNode !== host) host.appendChild(bgGhost);
    bgGhost.style.backgroundImage = prev;
    bgGhost.classList.remove('mkfs-bg-out');
    clearTimeout(bgTimer);

    let started = false;
    const start = () => {
      if (started || !bgGhost || !bgGhost.isConnected) return;
      started = true;
      clearTimeout(bgTimer);
      void bgGhost.offsetWidth;
      bgGhost.classList.add('mkfs-bg-out');
    };
    // 等新背景真正下载完成再开始淡出：提前淡掉会露出下面那一层，看起来像闪回
    const next = /url\((['"]?)(.*?)\1\)/.exec(bgKey(host));
    if (!next) {
      start();
      return;
    }
    const probe = new Image();
    probe.onload = start;
    probe.onerror = start;
    probe.src = next[2];
    // 还没下完就一直扛着旧背景，最多等 3 秒
    let tries = 0;
    const wait = () => {
      if (started) return;
      if (probe.complete && probe.naturalWidth > 0) return start();
      if (++tries > 15) return start();
      bgTimer = setTimeout(wait, 200);
    };
    bgTimer = setTimeout(wait, 200);
  }

  function syncBg(host) {
    if (!host || !host.isConnected) return;
    const now = bgKey(host);
    if (now === bgLast) return;
    const prev = bgLast;
    bgLast = now;
    if (!prev) {
      // 之前没有背景图（纯色模式），把可能残留的旧图层收掉
      if (bgGhost) bgGhost.classList.add('mkfs-bg-out');
      return;
    }
    bgFade(host, prev);
  }

  function watchBg() {
    const host = document.querySelector('.lyrics-bg');
    if (host !== bgHost) {
      if (bgObs) {
        bgObs.disconnect();
        bgObs = null;
      }
      bgHost = host;
      bgLast = host ? bgKey(host) : '';
      if (!host) return;
      bgObs = new MutationObserver(() => {
        if (bgRaf) return;
        bgRaf = requestAnimationFrame(() => {
          bgRaf = 0;
          syncBg(bgHost);
        });
      });
      bgObs.observe(host, { attributes: true, attributeFilter: ['style'] });
      return;
    }
    // 兜底：万一来不及捕捉，心跳里补一次（目标相同只会有一次淡出）
    if (host) syncBg(host);
  }

  function unmountBg() {
    if (bgObs) {
      bgObs.disconnect();
      bgObs = null;
    }
    if (bgGhost) bgGhost.remove();
    bgGhost = null;
    bgHost = null;
    bgLast = '';
    bgRaf = 0;
    clearTimeout(bgTimer);
  }

  /* ================= 全屏设置面板 =================
     主界面底部播放栏、切歌键左边一个按钮（全屏图标 + 右下角小齿轮），
     点开是一个极简面板，先放一个开关，后续功能按同样的行往下加。 */

  const PANEL_KEY = 'mkfs.features';
  const GEAR_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="7.4"/>' +
    '<circle cx="12" cy="12" r="2.5"/>' +
    '<path d="M19.6 12h1.9M12 19.6v1.9M4.4 12H2.5M12 4.4V2.5"/>' +
    '<path d="M17.37 17.37l1.35 1.35M6.63 6.63L5.28 5.28M17.37 6.63l1.35-1.35M6.63 17.37L5.28 18.72"/>' +
    '</svg>';

  let feats = null;
  let pbtn = null;
  let panel = null;

  function loadFeats() {
    if (feats) return feats;
    let raw = null;
    try {
      raw = JSON.parse(localStorage.getItem(PANEL_KEY) || 'null');
    } catch (err) {
      raw = null;
    }
    feats = Object.assign(
      {
        arrowBack: true,
        hideRow: false,
        hideVolIcon: false,
        hideVolBar: false,
        hideBarTime: false
      },
      raw || {}
    );
    return feats;
  }

  function saveFeats() {
    try {
      localStorage.setItem(PANEL_KEY, JSON.stringify(feats));
    } catch (err) {
      /* 忽略 */
    }
  }

  function barButtons() {
    const bar =
      document.querySelector('.player-bar .controls') ||
      document.querySelector('.player-bar') ||
      document.querySelector('.player-container');
    if (!bar) return [];
    return Array.prototype.slice.call(bar.querySelectorAll('button'));
  }

  // 主界面底部播放栏里的"下一首"按钮
  function findNextBtn() {
    const list = barButtons();
    if (!list.length) return null;
    const byIcon = list.filter((b) =>
      /fa-step-forward|fa-forward|fa-chevron-right/.test(b.innerHTML || '')
    );
    if (byIcon.length) return byIcon[0];
    const byTitle = list.filter((b) =>
      /下一首|next/i.test(b.title || b.getAttribute('aria-label') || '')
    );
    return byTitle[0] || list[list.length - 1] || null;
  }

  // "上一首"按钮：设置按钮放在它的左边，跟任何图标都不重叠
  function findPrevBtn() {
    const list = barButtons();
    if (!list.length) return null;
    const byIcon = list.filter((b) =>
      /fa-step-backward|fa-backward|fa-chevron-left/.test(b.innerHTML || '')
    );
    if (byIcon.length) return byIcon[0];
    const byTitle = list.filter((b) =>
      /上一首|previous|prev/i.test(b.title || b.getAttribute('aria-label') || '')
    );
    return byTitle[0] || null;
  }

  function mountPanelBtn() {
    if (!document.body) return;
    // 直接插进播放栏那一排按钮里，位置、间距、显隐全交给应用自己管，
    // 不再用 fixed 坐标去猜，切页面时自然跟着播放栏一起消失
    const anchor = nativeRefBtn();
    if (!anchor || !anchor.parentNode) return;
    if (pbtn && pbtn.isConnected) {
      if (pbtn.nextSibling !== anchor) anchor.parentNode.insertBefore(pbtn, anchor);
      positionPanelBtn();
      return;
    }
    pbtn = document.createElement('button');
    pbtn.className = 'control-btn mkfs-pbtn';
    pbtn.type = 'button';
    pbtn.title = '全屏设置';
    pbtn.setAttribute('aria-label', '全屏设置');
    pbtn.innerHTML =
      '<i class="fas fa-expand"></i>' +
      '<i class="fas fa-gear mkfs-pbtn-gear" aria-hidden="true"></i>';
    pbtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      togglePanel();
    });
    anchor.parentNode.insertBefore(pbtn, anchor);
    positionPanelBtn();
  }

  // 找播放栏里"上一首"那个原生按钮当邻居（取最靠下的那个，避免命中隐藏的播放页控件）
  function nativeRefBtn() {
    const all = Array.prototype.slice.call(
      document.querySelectorAll('button.control-btn')
    );
    let best = null;
    let bestTop = -1;
    all.forEach((b) => {
      const r = b.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (b.closest && b.closest('.lyrics-screen')) return;
      if (!/fa-step-backward|fa-backward/.test(b.innerHTML || '')) return;
      if (r.top > bestTop) {
        bestTop = r.top;
        best = b;
      }
    });
    return best;
  }

  function unmountPanelBtn() {
    if (panel) closePanel();
    if (pbtn) {
      pbtn.remove();
      pbtn = null;
    }
  }

  function positionPanelBtn() {
    if (!pbtn) return;
    if (panel && panel.dataset.open === '1') positionPanel();
  }

  function buildPanel() {
    panel = document.createElement('div');
    panel.className = 'mkfs-panel';
    panel.dataset.open = '0';
    panel.innerHTML =
      '<div class="mkfs-panel-head">' +
      '<span class="mkfs-panel-title">全屏设置</span>' +
      '<button class="mkfs-panel-x" type="button" aria-label="关闭">×</button>' +
      '</div>' +
      '<div class="mkfs-panel-body">' +
      '<div class="mkfs-row" data-key="hideRow">' +
      '<span class="mkfs-row-label">放歌时自动隐藏控件（整排）</span>' +
      '<button class="mkfs-switch" type="button" role="switch"><i></i></button>' +
      '</div>' +
      '<div class="mkfs-row" data-key="hideVolIcon">' +
      '<span class="mkfs-row-label">放歌时自动隐藏音量按钮</span>' +
      '<button class="mkfs-switch" type="button" role="switch"><i></i></button>' +
      '</div>' +
      '<div class="mkfs-row" data-key="hideVolBar">' +
      '<span class="mkfs-row-label">放歌时自动隐藏音量条</span>' +
      '<button class="mkfs-switch" type="button" role="switch"><i></i></button>' +
      '</div>' +
      '<div class="mkfs-row" data-key="hideBarTime">' +
      '<span class="mkfs-row-label">放歌时自动隐藏进度条两侧时间</span>' +
      '<button class="mkfs-switch" type="button" role="switch"><i></i></button>' +
      '</div>' +
      '<div class="mkfs-row" data-key="arrowBack">' +
      '<span class="mkfs-row-label">全屏时点「⌄」回到小窗</span>' +
      '<button class="mkfs-switch" type="button" role="switch"><i></i></button>' +
      '</div>' +
      '</div>';
    panel.querySelector('.mkfs-panel-x').addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closePanel();
    });
    panel.addEventListener('click', (event) => {
      const row = event.target.closest ? event.target.closest('.mkfs-row') : null;
      if (!row) return;
      event.preventDefault();
      event.stopPropagation();
      const key = row.dataset.key;
      if (!key) return;
      const f = loadFeats();
      f[key] = !f[key];
      saveFeats();
      paintPanel();
      onActivity();
    });
    document.body.appendChild(panel);
    paintPanel();
  }

  function paintPanel() {
    if (!panel) return;
    const f = loadFeats();
    panel.querySelectorAll('.mkfs-row').forEach((row) => {
      const on = !!f[row.dataset.key];
      row.dataset.on = on ? '1' : '0';
      const sw = row.querySelector('.mkfs-switch');
      if (sw) sw.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    applyHides();
  }

  /* 把「隐藏某一项」落到 html 上的类名，CSS 负责真正隐藏；
     这样应用重渲染也自动生效，不用逐帧去改 style */
  const HIDE_KEYS = [
    ['hideRow', 'mkfs-autohide-row'],
    ['hideVolIcon', 'mkfs-autohide-volicon'],
    ['hideVolBar', 'mkfs-autohide-volbar'],
    ['hideBarTime', 'mkfs-autohide-bartime']
  ];

  function applyHides() {
    const f = loadFeats();
    const root = document.documentElement;
    HIDE_KEYS.forEach(([key, cls]) => {
      root.classList.toggle(cls, !!f[key]);
    });
  }

  function positionPanel() {
    if (!panel || !pbtn) return;
    const b = pbtn.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    const w = pr.width || 208;
    const h = pr.height || 96;
    let left = Math.round(b.left + b.width / 2 - w / 2);
    left = Math.max(10, Math.min(left, window.innerWidth - w - 10));
    const top = Math.max(10, Math.round(b.top - h - 10));
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
  }

  function openPanel() {
    if (!panel) buildPanel();
    panel.dataset.open = '1';
    panel.classList.add('mkfs-panel-show');
    positionPanel();
  }

  function closePanel() {
    if (!panel) return;
    panel.dataset.open = '0';
    panel.classList.remove('mkfs-panel-show');
  }

  function togglePanel() {
    if (!panel || panel.dataset.open !== '1') openPanel();
    else closePanel();
  }

  // 点别处、按 Esc 收起
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!panel || panel.dataset.open !== '1') return;
      if (panel.contains(event.target)) return;
      if (pbtn && pbtn.contains(event.target)) return;
      closePanel();
    },
    { capture: true }
  );
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closePanel();
  });

  /* 全屏时点播放页左上角的「⌄」箭头：
     先退出全屏回到小窗，紧接着把这一次点击交回给应用自己，
     让应用执行它原本的"收起播放页"，于是直接回到歌曲列表。 */
  let arrowStepping = false;
  document.addEventListener(
    'click',
    (event) => {
      const arrow =
        event.target && event.target.closest
          ? event.target.closest('.lyrics-screen .close-btn')
          : null;
      if (!arrow) return;
      if (arrowStepping) return; // 第二次点击放行给应用
      if (!isFullscreen()) return; // 小窗状态完全不干预
      if (!loadFeats().arrowBack) return;
      event.preventDefault();
      event.stopPropagation();
      arrowStepping = true;
      /* 应用自己的收起动画一律不动，只让这一步尽早开始：
         全屏一退干净就立刻收起，动画本身还是原来那个 */
      document.dispatchEvent(new CustomEvent('mkfs:toggle'));
      /* 必须等全屏真的退出后再点收起，否则应用会在退出全屏的收尾里
         把播放页又弹回来。所以改成逐帧盯着：一退干净立刻点，
         不再用 100ms 的粗粒度轮询，也去掉开头的 120ms 等待。 */
      let frames = 0;
      const handBack = () => {
        if (isFullscreen() && frames++ < 45) {
          requestAnimationFrame(handBack);
          return;
        }
        arrowStepping = false;
        const again = document.querySelector('.lyrics-screen .close-btn');
        (again || arrow).click();
      };
      requestAnimationFrame(handBack);
    },
    { capture: true }
  );

  loadFeats();
  applyHides();

  /* 路由/全屏状态一变就立刻重算，别等 700ms 心跳
     （进播放页要马上收掉设置按钮，退回列表要马上长出来） */
  let burstTimer = 0;
  function burstTick(times, gap) {
    const total = times || 10;
    const step = gap || 60;
    if (burstTimer) clearInterval(burstTimer);
    let n = 0;
    tick();
    burstTimer = setInterval(() => {
      tick();
      if (++n >= total) {
        clearInterval(burstTimer);
        burstTimer = 0;
      }
    }, step);
  }

  /* 点完任何按钮后的 1 秒内逐帧盯着——
     从播放页退回列表时，播放栏是整块重建的，
     逐帧补位能让按钮和播放栏同一帧出现，看不出"凭空冒出来" */
  function rafBurstMount(duration) {
    const end = performance.now() + (duration || 1000);
    const step = () => {
      if (!document.querySelector('.lyrics-screen')) mountPanelBtn();
      if (performance.now() < end) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  document.addEventListener(
    'click',
    () => rafBurstMount(1000),
    { capture: true, passive: true }
  );
  document.addEventListener('pointerup', () => rafBurstMount(800), {
    capture: true,
    passive: true
  });

  window.addEventListener('hashchange', () => burstTick(12, 60));
  window.addEventListener('popstate', () => burstTick(12, 60));
  document.addEventListener('fullscreenchange', () => burstTick(8, 60));

  /* 播放栏一重建（比如从播放页退回来）就立刻把按钮插回去，
     不等心跳，做到"本来就长在那儿"。
     只在按钮不在位时才动作，播放页里的逐帧动画不触发额外开销。 */
  let moTimer = 0;
  function scheduleTick(delay) {
    if (moTimer) return;
    moTimer = setTimeout(() => {
      moTimer = 0;
      tick();
    }, delay || 16);
  }
  const domObserver = new MutationObserver(() => {
    if (pbtn && pbtn.isConnected) return;
    scheduleTick(16);
  });
  try {
    domObserver.observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}

  setInterval(tick, TICK);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', tick, { once: true });
  } else {
    tick();
  }
})();