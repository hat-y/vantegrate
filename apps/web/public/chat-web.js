/* Vantegrate web chat. Paste: <script src="https://HOST/chat-web.js" data-canal="KEY" async></script>
   It adds one frame, once the page has loaded and the browser is idle, and talks to it. It reads
   nothing of the page and keeps nothing on it. */
(function () {
  var script = document.currentScript;
  var channel = script && script.getAttribute('data-canal');
  if (!channel || !/^[A-Za-z0-9_-]{1,100}$/.test(channel) || window.__vantegrateChat) return;
  window.__vantegrateChat = true;

  var chat = new URL(script.src).origin;
  var frame = document.createElement('iframe');
  frame.title = 'Chat';
  frame.src = chat + '/chat-web/' + channel + '#o=' + encodeURIComponent(location.origin);

  var narrow = window.matchMedia ? window.matchMedia('(max-width: 639px)') : { matches: false };
  var viewport = window.visualViewport;
  var ready = false;
  var open = false;

  // Set one by one with priority: the page's own CSS cannot restyle the chat.
  function set(styles) {
    for (var name in styles) frame.style.setProperty(name, styles[name], 'important');
  }

  function layout() {
    var full = open && narrow.matches;
    var styles = {
      position: 'fixed', display: 'block', 'z-index': '2147483647', margin: '0', padding: '0', border: '0',
      'min-width': '0', 'min-height': '0', 'max-width': 'none', 'max-height': 'none', float: 'none',
      opacity: '1', transform: 'none', filter: 'none', transition: 'none', animation: 'none',
      'clip-path': 'none', 'pointer-events': 'auto', 'color-scheme': 'light', background: 'transparent',
      visibility: ready ? 'visible' : 'hidden',
    };
    var gap = narrow.matches ? '16px' : '20px';
    if (full) {
      // The visible part of the screen, so the keyboard does not cover the box to write.
      styles.top = viewport ? viewport.offsetTop + 'px' : '0';
      styles.left = '0';
      styles.right = 'auto';
      styles.bottom = 'auto';
      styles.width = '100%';
      styles.height = viewport ? viewport.height + 'px' : '100%';
      styles['border-radius'] = '0';
      styles['box-shadow'] = 'none';
    } else {
      styles.top = 'auto';
      styles.left = 'auto';
      styles.right = gap;
      styles.bottom = gap;
      styles.width = open ? '384px' : '60px';
      styles.height = open ? '600px' : '60px';
      styles['max-width'] = 'calc(100% - 40px)';
      styles['max-height'] = 'calc(100% - 40px)';
      styles['border-radius'] = open ? '12px' : '50%';
      // The browser's own ink: the site's colours cannot reach it and the loader has none of ours.
      styles['box-shadow'] = '0 8px 28px color-mix(in srgb, CanvasText 22%, transparent)';
    }
    set(styles);
  }

  function tell() {
    if (ready) frame.contentWindow.postMessage({ source: 'vantegrate-chat', type: 'layout', phone: narrow.matches }, chat);
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (event.origin !== chat || !frame.contentWindow || event.source !== frame.contentWindow) return;
    if (!data || data.source !== 'vantegrate-chat') return;
    if (data.type === 'ready') ready = true;
    else if (ready && (data.type === 'open' || data.type === 'closed')) open = data.type === 'open';
    else return;
    layout();
    if (data.type === 'ready') tell();
  });

  function changed() {
    layout();
    tell();
  }
  if (narrow.addEventListener) narrow.addEventListener('change', changed);
  if (viewport) {
    viewport.addEventListener('resize', function () { if (open && narrow.matches) layout(); });
    viewport.addEventListener('scroll', function () { if (open && narrow.matches) layout(); });
  }

  set({ all: 'initial' });
  layout();
  // On the root element: a page that redraws its body keeps the chat.
  // A chat page that never says it is ready (the server was busy just then) is loaded again,
  // twice, and then left hidden until the visitor's next page.
  var retries = [15000, 60000];
  function add() {
    document.documentElement.appendChild(frame);
    if (retries.length) {
      window.setTimeout(function () {
        if (ready) return;
        frame.remove();
        add();
      }, retries.shift());
    }
  }
  // The chat never slows the page that shows it: its frame loads after everything else.
  function addWhenIdle() {
    if (window.requestIdleCallback) window.requestIdleCallback(add, { timeout: 5000 });
    else window.setTimeout(add, 200);
  }
  if (document.readyState === 'complete') addWhenIdle();
  else window.addEventListener('load', addWhenIdle, { once: true });
})();
