// SGE — Sensor Gender Export. MIT License.
// Запустите весь файл в консоли страницы https://discord-sensor.com/.
// Экспортирует только указанные профили. Не читает cookies и не загружает внешний код.
(() => {
  'use strict';

  const ORIGIN = 'https://discord-sensor.com';
  const KEY = '__SGE';
  if (location.origin !== ORIGIN) {
    throw new Error(`Сначала откройте ${ORIGIN} в браузере и запустите код на этой странице.`);
  }
  if (window[KEY]?.version === 3) {
    window[KEY].show();
    return;
  }

  const previous = window[KEY] ?? window.__discordSensorExporter ?? null;
  const previousHost = previous ? document.getElementById('discord-sensor-exporter') : null;
  if (previousHost?.dataset.state === 'running') {
    previous.show();
    console.warn('SGE: завершите или остановите текущий экспорт, затем запустите код ещё раз.');
    return;
  }
  const previousInput = previousHost?.shadowRoot?.getElementById('ds-targets')?.value;
  let results = previous?.results ?? [];
  let errors = previous?.errors ?? [];
  previousHost?.remove();
  let controller = null;
  let totalTargets = results.length + errors.length;
  let plannedCount = 0;
  let readingFile = false;
  const clean = (value) => (value ?? '').replace(/\s+/g, ' ').trim();
  const failure = (message, fatal = false) => Object.assign(new Error(message), { fatal });
  const cancelled = () => new DOMException('Остановлено пользователем.', 'AbortError');
  const checkStop = (signal) => { if (signal.aborted) throw cancelled(); };
  const pause = (ms, signal) => new Promise((resolve, reject) => {
    checkStop(signal);
    const abort = () => { clearTimeout(timer); reject(cancelled()); };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });

  function targetsFrom(text) {
    const targets = new Map();
    for (const line of text.split(/\r?\n/)) {
      const value = line.trim();
      if (!value || value.startsWith('#')) continue;
      let id = value;
      if (!/^\d{17,20}$/.test(value)) {
        let url;
        try { url = new URL(value); } catch { throw failure(`Неверный ID или адрес: ${value}`); }
        const match = url.pathname.match(/^\/members\/(\d{17,20})\/?$/);
        if (url.origin !== ORIGIN || url.username || url.password || !match) {
          throw failure(`Нужна ссылка ${ORIGIN}/members/<ID>/: ${value}`);
        }
        id = match[1];
      }
      targets.set(id, { id, url: `${ORIGIN}/members/${id}/` });
    }
    if (!targets.size) throw failure('Добавьте хотя бы один Discord ID или ссылку.');
    return [...targets.values()];
  }

  function extract(doc, expectedId) {
    const fields = new Map();
    for (const row of doc.querySelectorAll('.info-text')) {
      const label = row.querySelector('.label');
      const value = row.querySelector('.value');
      if (!label || !value) continue;
      const key = clean(label.textContent).replace(/[:：]$/, '').trim().toLowerCase();
      const text = value.querySelector('.profile-field-text, .admin-discord-id') ?? value;
      fields.set(key, clean(text.textContent));
    }
    const id = fields.get('discord id');
    const username = fields.get('username');
    if (id !== expectedId || !username) return null;
    const rawGender = fields.get('пол') ?? '';
    const gender = rawGender.toLowerCase();
    if (!['', '-', '—', 'не указан', 'не указано', 'мужской', 'женский'].includes(gender)) {
      throw failure(`Неизвестное значение поля «Пол»: ${JSON.stringify(rawGender)}`);
    }
    return {
      id, username,
      gender: gender === 'мужской' ? 'Мужской' : gender === 'женский' ? 'Женский' : null,
    };
  }

  async function waitForProfile(worker, target, timeoutMs, signal) {
    const deadline = Date.now() + timeoutMs;
    let previous = '';
    let stableSince = 0;
    while (Date.now() < deadline) {
      checkStop(signal);
      if (worker.closed) {
        throw failure('Рабочая вкладка закрыта или браузер запретил связь с ней. Сбор остановлен.', true);
      }
      let profile = null;
      try {
        const url = new URL(worker.location.href);
        const doc = worker.document;
        if (url.origin === ORIGIN && url.pathname.replace(/\/$/, '') === `/members/${target.id}`
          && doc.readyState !== 'loading') {
          profile = extract(doc, target.id);
          if (!profile) {
            const heading = `${doc.title}\n${doc.querySelector('h1')?.textContent ?? ''}`;
            if (/\b429\b|too many requests|rate limit exceeded|слишком много запросов/i.test(heading)) {
              throw failure('Страница сообщает об ограничении запросов (429). Сбор остановлен; повторите позже.', true);
            }
          }
        }
      } catch (error) {
        // Например, временный переход на страницу входа другого домена.
        // Не обходим same-origin policy: ждём возвращения на исходный сайт.
        if (error.name !== 'SecurityError') throw error;
      }
      const serialized = profile ? JSON.stringify(profile) : '';
      if (serialized && serialized === previous && Date.now() - stableSince >= 750) return profile;
      if (serialized !== previous) stableSince = Date.now();
      previous = serialized;
      await pause(250, signal);
    }
    throw failure('Не дождались полей username и Discord ID. Проверьте рабочую вкладку: '
      + 'возможны вход, CAPTCHA, недоступный профиль или изменение разметки. Это не отсутствие пола.');
  }

  function download(data, filename) {
    const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  const host = document.createElement('div');
  host.id = 'discord-sensor-exporter';
  host.dataset.state = totalTargets ? 'done' : 'idle';
  host.style.cssText = 'position:fixed;top:20px;right:20px;z-index:2147483647;width:min(472px,calc(100vw - 24px));max-height:calc(100dvh - 40px);';
  host.lang = 'ru';
  const panel = host.attachShadow({ mode: 'open' });
  const css = `
    :host { color-scheme:light; font:14px/1.5 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif; color:#182038;
      --surface:#f7f8fc; --field:#fff; --raised:#fff; --border:#c7cddd; --muted:#5e6780;
      --text:#182038; --accent:#3549e8; --ink:#fff; --error:#a52c43; --success:#196a4b; }
    *,*::before,*::after { box-sizing:border-box; }
    [hidden] { display:none !important; }
    h2,h3,p,ol { margin:0; } button,input,textarea { font:inherit; }
    button { display:inline-flex; justify-content:center; align-items:center; gap:8px; border:1px solid var(--border);
      border-radius:9px; padding:9px 12px; min-height:40px; background:var(--raised); color:var(--text); font-weight:600;
      cursor:pointer; touch-action:manipulation; transition:background-color 140ms,color 140ms,border-color 140ms; }
    button:hover:not(:disabled) { background:#e9edff; border-color:#7a89cd; }
    button:active:not(:disabled) { background:#dfe5ff; }
    button:disabled { cursor:not-allowed; color:#747d94; background:#eff1f7; border-color:#d6dbe8; }
    button:focus-visible,textarea:focus-visible,input:focus-visible,summary:focus-visible,a:focus-visible {
      outline:2px solid var(--accent); outline-offset:3px; }
    svg { flex-shrink:0; display:block; } code,.mono { font-family:"Cascadia Code",Consolas,ui-monospace,monospace; }
    code { font-size:12px; } .muted { color:var(--muted); } .small { font-size:12px; }
    .window { border:1px solid #fff; border-radius:20px; background:var(--surface); box-shadow:0 28px 85px #111d4547,0 2px 8px #111d4526;
      overflow:hidden; display:flex; flex-direction:column; max-height:inherit; isolation:isolate; }
    .header { display:flex; align-items:center; gap:14px; padding:20px 16px 16px 24px; flex-shrink:0; background:#fff; }
    .heading { flex:1; min-width:0; display:flex; align-items:center; gap:15px; }
    .brand { font-size:11px; color:var(--muted); line-height:1.4; border-left:1px solid #d4d9e6; padding-left:14px; white-space:pre-line; }
    h2 { font-size:38px; font-weight:850; letter-spacing:-2.8px; line-height:1; color:#182038; }
    .wordmark-dot { display:inline-block; width:7px; height:7px; background:var(--accent); border-radius:1px; margin-left:4px; vertical-align:baseline; }
    .window-controls { display:flex; gap:2px; align-self:flex-start; } .icon-button { width:32px; min-height:32px; padding:7px; border-color:transparent; background:transparent; color:var(--muted); }
    .steps { display:flex; list-style:none; padding:0 24px; border-bottom:1px solid #dbe0ed; background:#fff; gap:20px; }
    .step { display:flex; flex:1; align-items:center; justify-content:center; gap:8px; font-size:12px; color:var(--muted); padding:13px 0; font-weight:500; }
    .step-number { width:18px; height:18px; border:1px solid #b7bfd2; border-radius:50%; display:grid; place-items:center; font-size:10px; font-weight:650; }
    .step[aria-current="step"] { color:var(--accent); box-shadow:inset 0 -2px var(--accent); }
    .step[aria-current="step"] .step-number { background:var(--accent); color:var(--ink); border-color:var(--accent); }
    .step[data-complete="true"] .step-number { color:var(--accent); border-color:#9da8ed; background:#edf0ff; }
    .body { padding:23px 24px 21px; overflow:auto; overscroll-behavior:contain; min-height:0; scrollbar-width:thin; scrollbar-color:#bbc3d8 transparent; }
    .intro { margin-bottom:22px; } .intro h3 { font-size:27px; letter-spacing:-.9px; font-weight:650; line-height:1.2; color:#182038; }
    .intro p { font-size:13px; color:var(--muted); line-height:1.65; margin-top:8px; max-width:340px; }
    .session { display:flex; align-items:center; gap:7px; color:var(--muted); font-size:11.5px; justify-content:center; margin-top:10px; }
    .session svg { color:var(--success); }
    .section-heading { display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:9px; }
    .section-title { font-size:13px; font-weight:650; } .source-count { font-size:11.5px; font-variant-numeric:tabular-nums; color:var(--accent); white-space:nowrap; font-weight:600; }
    .import { background:transparent; padding:5px 8px; min-height:30px; font-size:11.5px; color:var(--accent); border-color:transparent; }
    textarea { display:block; width:100%; min-height:112px; max-height:240px; height:128px; padding:13px 14px; resize:vertical; color:var(--text);
      background:var(--field); border:1px solid #8c98b2; border-radius:10px; font:12.5px/1.85 "Cascadia Code",Consolas,ui-monospace,monospace;
      overflow-wrap:anywhere; scrollbar-width:thin; caret-color:var(--accent); }
    textarea::placeholder { color:#717c94; } textarea[aria-invalid="true"] { border-color:var(--error); }
    textarea:disabled { color:#67738b; background:#eff1f7; } .source-meta { display:flex; align-items:baseline; justify-content:space-between; gap:8px; margin-top:8px; }
    .hint { color:var(--muted); font-size:11.5px; line-height:1.5; } .inline-error { color:var(--error); font-size:12px; margin-top:6px; overflow-wrap:anywhere; }
    details { margin-top:20px; } summary { display:flex; align-items:center; gap:8px; cursor:pointer; list-style:none; min-height:36px; touch-action:manipulation; }
    summary::-webkit-details-marker { display:none; } .summary-text { flex:1; min-width:0; font-size:13px; font-weight:600; }
    .summary-note { color:var(--muted); font-size:12px; font-weight:400; font-variant-numeric:tabular-nums; }
    .chevron { color:var(--muted); transition:transform 160ms; } details[open]>summary>.chevron { transform:rotate(180deg); }
    .settings-grid { display:grid; grid-template-columns:1fr 1fr; gap:14px; padding-top:9px; }
    .field-label { display:block; color:var(--muted); font-size:12px; margin-bottom:6px; }
    .number-field { display:flex; align-items:center; gap:8px; background:var(--field); border:1px solid #8c98b2; border-radius:8px; padding-right:12px; }
    .number-field input { background:transparent; color:var(--text); border:0; padding:9px 10px; width:100%; min-width:0; font-variant-numeric:tabular-nums; border-radius:7px; }
    .number-field span { color:var(--muted); font-size:12px; } .setting-hint { color:var(--muted); font-size:11.5px; margin-top:5px; }
    .check-label { display:flex; align-items:center; gap:9px; font-size:12px; color:var(--muted); padding:12px 0 2px; cursor:pointer; }
    .check-label input { accent-color:var(--accent); width:16px; height:16px; margin:0; }
    .status-section { margin-top:20px; padding:15px 16px; border:1px solid #d6def6; background:#edf1fc; border-radius:11px; }
    .status-heading { display:flex; align-items:center; gap:8px; margin-bottom:10px; }
    .status-dot { width:7px; height:7px; border-radius:50%; background:var(--accent); flex-shrink:0; }
    .status-title { font-weight:600; font-size:14px; flex:1; min-width:0; }
    .progress-count { color:var(--muted); font-size:12px; font-variant-numeric:tabular-nums; white-space:nowrap; }
    .progress { height:5px; overflow:hidden; background:#d7def1; border-radius:3px; margin-bottom:11px; }
    .progress-fill { background:var(--accent); width:100%; height:100%; transform:scaleX(0); transform-origin:left; transition:transform 180ms ease-out; }
    .status-copy { color:#515e7d; font-size:12px; line-height:1.65; overflow-wrap:anywhere; }
    .status-section[data-tone="error"] .status-dot { background:var(--error); }
    .status-section[data-tone="error"] .status-title { color:var(--error); }
    .status-section[data-tone="done"] .status-dot { background:var(--success); }
    .counts { display:flex; gap:17px; margin-top:9px; font-size:12px; color:var(--muted); font-variant-numeric:tabular-nums; }
    .counts strong { color:var(--text); font-weight:600; } .error-count[data-has-errors="true"] strong { color:var(--error); }
    .format { display:flex; flex-wrap:wrap; gap:8px; align-items:center; padding:11px 12px; margin-top:16px; border:1px solid #d4daeb; background:#fff; border-radius:8px; }
    .format-label { color:var(--muted); font-size:12px; margin-right:auto; } .format code { color:#3549a6; }
    .activity { margin-top:18px; } .activity-list { list-style:none; padding:0; margin:7px 0 0; max-height:170px; overflow:auto; scrollbar-width:thin; }
    .activity-row { display:grid; grid-template-columns:18px minmax(0,1fr) auto; gap:8px; padding:12px 0; border-top:1px solid #d8deeb; align-items:start; }
    .activity-icon { color:var(--success); margin-top:3px; } .activity-row[data-error="true"] .activity-icon { color:var(--error); }
    .activity-name { display:block; font-weight:600; font-size:12.5px; overflow-wrap:anywhere; } .activity-id { display:block; color:var(--muted); font-size:11px; margin-top:2px; }
    .activity-value { font-size:11px; color:#3a4867; padding:3px 7px; white-space:nowrap; background:#e6ebf6; border-radius:5px; }
    .activity-error { grid-column:2/-1; color:var(--error); font-size:12px; overflow-wrap:anywhere; }
    .empty-log { padding:11px 0; color:var(--muted); font-size:12px; }
    .footer { flex-shrink:0; padding:18px 24px; border-top:1px solid #dce1ed; background:#fff; }
    .actions { display:grid; grid-template-columns:1.14fr 1fr; gap:10px; } .actions button { width:100%; min-width:0; min-height:46px; font-size:13px; padding:10px 8px; }
    .primary { background:var(--accent); color:var(--ink); border-color:var(--accent); }
    .primary:hover:not(:disabled) { background:#2437c5; color:#fff; border-color:#2437c5; }
    .primary:active:not(:disabled) { background:#1c2ca8; }
    .danger { color:var(--error); border-color:#d298a5; background:#fff0f3; }
    .error-download { background:transparent; color:var(--error); border-color:transparent; width:100%; margin-top:7px; font-size:12px; min-height:34px; }
    .save-note { font-size:11px; color:var(--muted); margin-top:10px; text-align:center; }
    .memory-note { display:flex; align-items:flex-start; justify-content:center; gap:6px; color:var(--muted); font-size:11.5px; margin-top:9px; }
    .memory-note svg { margin-top:2px; }
    .confirm { border:1px solid #c7ae83; background:#fff8eb; padding:12px; border-radius:9px; margin-bottom:12px; }
    .confirm strong { display:block; font-size:13px; color:#6c471c; } .confirm p { font-size:12px; color:#6b573b; margin:4px 0 10px; }
    .confirm-actions { display:flex; gap:8px; } .confirm-actions button { flex:1; font-size:12px; min-height:36px; padding:7px; }
    :host([data-collapsed="true"]) .collapsible { display:none; }
    :host([data-collapsed="true"]) .header { padding-top:13px; padding-bottom:13px; }
    :host([data-collapsed="true"]) h2 { font-size:28px; letter-spacing:-1.8px; }
    @media (max-width:480px) { :host { right:12px !important; top:12px !important; max-height:calc(100dvh - 24px) !important; }
      .header { padding:18px 12px 15px 18px; } .body { padding:18px; } .footer { padding:16px 18px; }
      .steps { padding:0 18px; gap:10px; } h2 { font-size:34px; } .summary-note { font-size:11px; } .intro h3 { font-size:25px; } }
    @media (max-width:350px) { .brand { font-size:10px; padding-left:9px; } .heading { gap:10px; } .summary-note { display:none; } .settings-grid { gap:9px; }
      .actions { gap:7px; } .actions button { font-size:12px; gap:5px; } }
    @media (max-height:760px) { .header { padding-top:13px; padding-bottom:13px; } .body { padding-top:16px; padding-bottom:16px; }
      .intro { margin-bottom:16px; } .intro h3 { font-size:24px; } textarea { height:100px; min-height:100px; } details { margin-top:11px; }
      .status-section { margin-top:13px; padding:12px; } .footer { padding-top:13px; padding-bottom:13px; } .save-note { margin-top:7px; } }
    @media (pointer:coarse) { .icon-button { width:44px; min-height:44px; } summary { min-height:44px; } .import { min-height:40px; } }
    @media (prefers-reduced-motion:reduce) { *,*::before,*::after { transition:none !important; animation:none !important; scroll-behavior:auto !important; } }
    @media (forced-colors:active) { .window,button,textarea,.number-field { border-color:ButtonText; } .progress-fill { background:Highlight; } }
  `;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    panel.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = css;
    panel.append(style);
  }

  function element(tag, text, parent, className = '') {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }
  const paths = {
    file: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6', 'm9 14-2 2 2 2m6-4 2 2-2 2'],
    upload: ['M12 16V3m-4 4 4-4 4 4', 'M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4'],
    download: ['M12 3v12m-4-4 4 4 4-4', 'M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3'],
    play: ['m8 5 11 7-11 7z'], stop: ['M6 6h12v12H6z'], close: ['m6 6 12 12M6 18 18 6'],
    minimize: ['M5 12h14'], expand: ['M7 3H3v4m14-4h4v4M3 17v4h4m14-4v4h-4'],
    shield: ['m12 3 8 4v5c0 5-8 9-8 9s-8-4-8-9V7z', 'm8.5 12 2.5 2.5 4.5-5'],
    settings: ['M4 6h5m4 0h7M4 12h9m4 0h3M4 18h2m4 0h10', 'M9 3v6m4 0v6M6 15v6'],
    chevron: ['m6 9 6 6 6-6'], check: ['m5 12 4 4L19 6'],
    alert: ['m12 3 10 18H2z', 'M12 9v4m0 4h.01'], info: ['M12 11v6m0-10h.01', 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0'],
  };
  function icon(name, size = 16) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) {
      svg.setAttribute(key, String(value));
    }
    for (const d of paths[name]) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d); svg.append(path);
    }
    return svg;
  }
  function button(text, id, parent, className = '', symbol = '') {
    const node = element('button', '', parent, className);
    node.type = 'button'; node.id = id;
    if (symbol) node.append(icon(symbol));
    if (text) element('span', text, node);
    return node;
  }
  function labelButton(node, text, symbol) {
    node.replaceChildren();
    if (symbol) node.append(icon(symbol));
    element('span', text, node);
  }

  const box = element('section', '', panel, 'window');
  box.setAttribute('role', 'region'); box.setAttribute('aria-labelledby', 'ds-title');
  const header = element('header', '', box, 'header');
  const heading = element('div', '', header, 'heading');
  const wordmark = element('h2', 'SGE', heading); wordmark.id = 'ds-title'; wordmark.translate = false;
  element('span', '', wordmark, 'wordmark-dot').setAttribute('aria-hidden', 'true');
  const brand = element('p', 'Sensor Gender\nExport', heading, 'brand'); brand.translate = false;
  box.setAttribute('aria-label', 'SGE — Sensor Gender Export'); box.removeAttribute('aria-labelledby');
  const windowControls = element('div', '', header, 'window-controls');
  const minimize = button('', 'ds-minimize', windowControls, 'icon-button', 'minimize');
  minimize.setAttribute('aria-label', 'Свернуть панель'); minimize.setAttribute('aria-expanded', 'true'); minimize.setAttribute('aria-controls', 'ds-workspace'); minimize.title = 'Свернуть панель, не останавливая сбор';
  const hide = button('', 'ds-hide', windowControls, 'icon-button', 'close');
  hide.setAttribute('aria-label', 'Скрыть панель'); hide.title = 'Скрыть панель. Повторный запуск кода вернёт её';
  const workspace = element('div', '', box, 'collapsible');
  workspace.id = 'ds-workspace';
  // Отдельный flex-контейнер оставляет действия видимыми, когда прокручивается содержимое.
  workspace.style.cssText = 'display:flex;flex-direction:column;min-height:0;overflow:hidden;';
  const steps = element('ol', '', workspace, 'steps'); steps.setAttribute('aria-label', 'Этапы экспорта');
  const stepNodes = ['Список', 'Сбор', 'JSON'].map((text, index) => {
    const item = element('li', '', steps, 'step');
    element('span', String(index + 1), item, 'step-number').setAttribute('aria-hidden', 'true');
    element('span', text, item); return item;
  });
  const body = element('div', '', workspace, 'body');
  const intro = element('div', '', body, 'intro');
  element('h3', 'Профили — в JSON.', intro);
  element('p', 'Сохраните ID, username и указанный пол из Discord Sensor. В своём браузере, с текущей авторизацией.', intro);
  const sourceHeading = element('div', '', body, 'section-heading');
  const sourceLabel = element('label', 'Профили для экспорта', sourceHeading, 'section-title'); sourceLabel.htmlFor = 'ds-targets';
  const importButton = button('Импорт .txt', 'ds-import', sourceHeading, 'import', 'upload');
  const input = element('textarea', '', body); input.id = 'ds-targets'; input.name = 'discord-profiles'; input.spellcheck = false; input.autocomplete = 'off'; input.wrap = 'soft';
  input.value = previousInput ?? location.pathname.match(/^\/members\/(\d{17,20})\/?$/)?.[1] ?? '';
  input.placeholder = '123456789012345678\nhttps://discord-sensor.com/members/…';
  input.setAttribute('aria-describedby', 'ds-input-hint ds-source-count ds-input-error');
  const sourceMeta = element('div', '', body, 'source-meta');
  element('p', 'Один ID или ссылка на строку.', sourceMeta, 'hint').id = 'ds-input-hint';
  const sourceCount = element('span', '', sourceMeta, 'source-count'); sourceCount.id = 'ds-source-count';
  const inputError = element('p', '', body, 'inline-error'); inputError.id = 'ds-input-error'; inputError.hidden = true;
  const file = element('input', '', body); file.type = 'file'; file.accept = '.txt,text/plain'; file.hidden = true; file.setAttribute('aria-label', 'Загрузить список из profiles.txt');
  const settings = element('details', '', body); settings.id = 'ds-settings';
  const settingsSummary = element('summary', '', settings); settingsSummary.append(icon('settings', 15));
  element('span', 'Настройки', settingsSummary, 'summary-text');
  const settingsNote = element('span', '', settingsSummary, 'summary-note');
  settingsSummary.append(icon('chevron', 14)); settingsSummary.lastChild.classList.add('chevron');
  const settingsGrid = element('div', '', settings, 'settings-grid');
  function numberField(text, id, value, hint) {
    const field = element('div', '', settingsGrid);
    const label = element('label', text, field, 'field-label'); label.htmlFor = id;
    const wrap = element('div', '', field, 'number-field');
    const number = element('input', '', wrap); number.id = id; number.name = id; number.type = 'number'; number.min = '1'; number.max = '3600'; number.step = '0.5'; number.value = value; number.autocomplete = 'off'; number.inputMode = 'decimal'; number.setAttribute('aria-label', `${text}, в секундах`);
    element('span', 'сек', wrap).setAttribute('aria-hidden', 'true');
    element('p', hint, field, 'setting-hint').id = `${id}-hint`; number.setAttribute('aria-describedby', `${id}-hint`);
    return number;
  }
  const delayInput = numberField('Пауза между профилями', 'ds-delay', '2', 'Меньше нагрузка на сайт');
  const timeoutInput = numberField('Ожидание профиля', 'ds-timeout', '120', 'Включая ручную проверку');
  const autoLabel = element('label', '', settings, 'check-label');
  const autoDownload = element('input', '', autoLabel); autoDownload.id = 'ds-auto-download'; autoDownload.type = 'checkbox'; autoDownload.checked = true;
  element('span', 'Скачать JSON автоматически после сбора', autoLabel);
  const statusSection = element('section', '', body, 'status-section');
  statusSection.setAttribute('aria-label', 'Ход сбора');
  const statusHeading = element('div', '', statusSection, 'status-heading'); element('span', '', statusHeading, 'status-dot').setAttribute('aria-hidden', 'true');
  const statusTitle = element('h3', 'Готов к сбору', statusHeading, 'status-title');
  const progressCount = element('span', '', statusHeading, 'progress-count');
  const progress = element('div', '', statusSection, 'progress'); progress.id = 'ds-progress'; progress.setAttribute('role', 'progressbar'); progress.setAttribute('aria-label', 'Обработано профилей'); progress.setAttribute('aria-valuemin', '0');
  const progressFill = element('div', '', progress, 'progress-fill');
  const status = element('p', '', statusSection, 'status-copy'); status.id = 'ds-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
  const counts = element('div', '', statusSection, 'counts');
  const successMetric = element('span', '', counts); element('span', 'Готово: ', successMetric); const successCount = element('strong', '0', successMetric); successCount.id = 'ds-success-count';
  const errorMetric = element('span', '', counts, 'error-count'); element('span', 'Ошибки: ', errorMetric); const errorCount = element('strong', '0', errorMetric); errorCount.id = 'ds-error-count';
  const format = element('div', '', settings, 'format'); element('span', 'Поля в JSON', format, 'format-label');
  for (const field of ['id', 'username', 'gender']) element('code', field, format).translate = false;
  element('p', 'Если пол не указан, в JSON будет null.', settings, 'setting-hint');
  const activity = element('details', '', body, 'activity'); activity.id = 'ds-activity';
  const activitySummary = element('summary', '', activity); element('span', 'Последние результаты', activitySummary, 'summary-text');
  const activityCount = element('span', '0', activitySummary, 'summary-note'); activitySummary.append(icon('chevron', 14)); activitySummary.lastChild.classList.add('chevron');
  const activityList = element('ol', '', activity, 'activity-list');
  const emptyLog = element('li', 'Результаты появятся после обработки первого профиля.', activityList, 'empty-log');
  const footer = element('footer', '', workspace, 'footer');
  const confirm = element('section', '', footer, 'confirm'); confirm.id = 'ds-restart-confirm'; confirm.hidden = true; confirm.setAttribute('aria-label', 'Подтверждение нового сбора');
  element('strong', 'Заменить текущие результаты?', confirm); element('p', 'Новый экспорт очистит эту выборку. Скачайте JSON и файл ошибок, если хотите их сохранить.', confirm);
  const confirmActions = element('div', '', confirm, 'confirm-actions');
  const cancelRestart = button('Отмена', 'ds-cancel-restart', confirmActions);
  const acceptRestart = button('Начать новый', 'ds-confirm-restart', confirmActions);
  const actions = element('div', '', footer, 'actions');
  const firstAction = element('div', '', actions);
  const start = button('Начать экспорт', 'ds-start', firstAction, 'primary', 'play');
  const stop = button('Остановить', 'ds-stop', firstAction, 'danger', 'stop'); stop.hidden = true;
  const save = button('Скачать JSON', 'ds-save', actions, '', 'download');
  const saveErrors = button('Скачать ошибки', 'ds-errors', footer, 'error-download', 'alert'); saveErrors.hidden = true;
  const saveNote = element('p', 'JSON будет доступен после первого результата.', footer, 'save-note'); saveNote.id = 'ds-download-note'; saveNote.setAttribute('role', 'status'); saveNote.setAttribute('aria-live', 'polite');
  const memoryNote = element('p', '', footer, 'memory-note'); memoryNote.append(icon('info', 13)); element('span', 'Не обновляйте эту вкладку до скачивания.', memoryNote);
  const session = element('p', '', footer, 'session'); session.append(icon('shield', 13)); element('span', 'Без расширений и передачи cookies', session);
  const numberFormat = new Intl.NumberFormat('ru-RU');

  function setStatus(title, message, tone = '') {
    statusTitle.textContent = title;
    status.textContent = message;
    statusSection.dataset.tone = tone;
    statusSection.hidden = tone === 'idle';
  }
  function inspectInput(showError = false) {
    try {
      const targets = targetsFrom(input.value);
      plannedCount = targets.length;
      const remainder100 = plannedCount % 100;
      const remainder10 = plannedCount % 10;
      const word = remainder100 >= 11 && remainder100 <= 14 ? 'профилей' : remainder10 === 1 ? 'профиль' : remainder10 >= 2 && remainder10 <= 4 ? 'профиля' : 'профилей';
      sourceCount.textContent = `${numberFormat.format(plannedCount)} ${word}`;
      inputError.hidden = true; inputError.textContent = ''; input.removeAttribute('aria-invalid');
      return targets;
    } catch (error) {
      plannedCount = 0;
      sourceCount.textContent = input.value.trim() ? 'Проверьте список' : '0 профилей';
      if (showError) { inputError.hidden = false; inputError.textContent = error.message; input.setAttribute('aria-invalid', 'true'); }
      if (showError) throw error;
      return null;
    }
  }
  function updateSettingsNote() {
    settingsNote.textContent = `${delayInput.value || '—'} сек / ${timeoutInput.value || '—'} сек`;
  }
  function refresh() {
    const running = Boolean(controller);
    const total = totalTargets || plannedCount;
    const processed = results.length + errors.length;
    intro.hidden = running || processed > 0;
    memoryNote.hidden = !running && !processed;
    counts.hidden = !processed && !running;
    activity.hidden = !processed;
    successCount.textContent = numberFormat.format(results.length); errorCount.textContent = numberFormat.format(errors.length);
    errorMetric.dataset.hasErrors = String(Boolean(errors.length));
    progressCount.textContent = `${numberFormat.format(processed)} / ${numberFormat.format(total)}`;
    progress.setAttribute('aria-valuemax', String(Math.max(total, 1))); progress.setAttribute('aria-valuenow', String(processed));
    progress.setAttribute('aria-valuetext', `${processed} из ${total} профилей`);
    progressFill.style.transform = `scaleX(${total ? Math.min(processed / total, 1) : 0})`;
    save.disabled = !results.length; saveErrors.disabled = !errors.length; saveErrors.hidden = !errors.length;
    saveErrors.querySelector('span').textContent = `Скачать ошибки (${numberFormat.format(errors.length)})`;
    start.hidden = running; stop.hidden = !running;
    start.disabled = readingFile; stop.disabled = !running;
    for (const field of [input, file, importButton, delayInput, timeoutInput, autoDownload]) field.disabled = running || readingFile;
    const readyToSave = !running && results.length > 0;
    start.classList.toggle('primary', !readyToSave); save.classList.toggle('primary', readyToSave);
    labelButton(start, totalTargets ? 'Новый экспорт' : 'Начать экспорт', 'play');
    activityCount.textContent = numberFormat.format(processed);
    const currentStep = running ? 1 : processed ? 2 : 0;
    for (const [index, node] of stepNodes.entries()) {
      if (index === currentStep) node.setAttribute('aria-current', 'step'); else node.removeAttribute('aria-current');
      node.dataset.complete = String(index < currentStep);
    }
  }
  function addActivity(profile, message = '') {
    emptyLog.remove();
    if (results.length + errors.length === 1) activity.open = true;
    const row = document.createElement('li'); row.className = 'activity-row'; row.dataset.error = String(Boolean(message));
    const symbol = element('span', '', row, 'activity-icon'); symbol.append(icon(message ? 'alert' : 'check', 15));
    const identity = element('div', '', row);
    const name = element('span', message ? profile.id : profile.username, identity, 'activity-name'); name.translate = false;
    if (!message) { const id = element('code', profile.id, identity, 'activity-id'); id.translate = false; }
    if (message) element('p', message, row, 'activity-error');
    else element('span', profile.gender ?? 'Не указан', row, 'activity-value');
    activityList.prepend(row);
    while (activityList.children.length > 30) activityList.lastElementChild.remove();
  }
  function requestDownload(data, filename) {
    try {
      download(data, filename);
      saveNote.textContent = 'Скачивание запрошено. Проверьте загрузки браузера.';
    } catch (error) {
      saveNote.textContent = 'Не удалось начать скачивание. Нажмите ещё раз.';
      setStatus('Не удалось скачать файл', error.message, 'error');
    }
  }
  async function run(targets, worker, delayMs, timeoutMs, signal) {
    let stopped = false;
    try {
      for (const [index, target] of targets.entries()) {
        checkStop(signal);
        if (index) {
          setStatus('Пауза между профилями', `${delayMs / 1000} сек до следующей страницы. Рабочую вкладку не закрывайте.`);
          await pause(delayMs, signal);
        }
        setStatus(`Читаем профиль ${index + 1} из ${targets.length}`, `ID ${target.id}. Если сайт запросит вход или проверку, пройдите их в рабочей вкладке.`);
        try {
          if (worker.closed) throw failure('Рабочая вкладка закрыта или недоступна. Сбор остановлен.', true);
          if (index) worker.location.href = target.url;
          const profile = await waitForProfile(worker, target, timeoutMs, signal);
          results.push(profile); addActivity(profile);
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          const message = error.message ?? String(error);
          errors.push({ id: target.id, url: target.url, error: message }); addActivity(target, message);
          if (error.fatal) { stopped = true; break; }
        } finally { refresh(); }
      }
    } catch (error) {
      stopped = true;
      if (error.name !== 'AbortError') setStatus('Сбор прерван', error.message, 'error');
    } finally {
      controller = null;
      host.dataset.state = stopped ? 'stopped' : 'done';
      refresh();
      const message = results.length
        ? 'Выборка хранится в этой вкладке. Скачайте JSON, прежде чем её обновить или начать новый сбор.'
        : 'Проверьте список и рабочую вкладку. Причины неудачных попыток можно скачать отдельно.';
      setStatus(stopped ? 'Сбор остановлен' : errors.length ? 'Сбор завершён с ошибками' : 'Выборка готова', message, errors.length ? 'error' : stopped ? '' : 'done');
      saveNote.textContent = results.length ? 'Файл скачивается в обычную папку загрузок.' : 'Готовых профилей пока нет.';
      if (!stopped && results.length && autoDownload.checked) requestDownload(results, 'sge-results.json');
      // Возвращаем фокус только если пользователь всё ещё работает в панели.
      if (document.activeElement === host) {
        if (results.length) save.focus({ preventScroll: true }); else start.focus({ preventScroll: true });
      }
    }
  }
  function begin() {
    if (controller || readingFile) return;
    let targets;
    try { targets = inspectInput(true); }
    catch (error) { setStatus('Проверьте список', error.message, 'error'); input.focus(); return; }
    const delayMs = Number(delayInput.value) * 1000;
    const timeoutMs = Number(timeoutInput.value) * 1000;
    for (const [field, value] of [[delayInput, delayMs], [timeoutInput, timeoutMs]]) {
      if (!Number.isFinite(value) || value < 1000 || value > 3_600_000) {
        settings.open = true; field.setAttribute('aria-invalid', 'true'); field.focus();
        setStatus('Проверьте настройки', 'Пауза и время ожидания должны быть от 1 до 3600 секунд.', 'error'); return;
      }
      field.removeAttribute('aria-invalid');
    }
    // Открываем синхронно по нажатию, чтобы сохранить обычную обработку user gesture.
    let worker;
    try { worker = window.open(targets[0].url, '_blank'); }
    catch (error) { setStatus('Рабочая вкладка не открылась', `Браузер не разрешил открыть вкладку: ${error.message}`, 'error'); return; }
    if (!worker) {
      setStatus('Рабочая вкладка не открылась', 'Браузер не открыл рабочую вкладку. Проверьте уведомление о заблокированном открытии и повторите нажатие.', 'error');
      return;
    }
    confirm.hidden = true; results = []; errors = []; totalTargets = targets.length;
    activityList.replaceChildren(emptyLog); controller = new AbortController(); host.dataset.state = 'running';
    saveNote.textContent = 'Промежуточный JSON можно скачать во время сбора.';
    updateSettingsNote(); refresh(); stop.focus({ preventScroll: true });
    void run(targets, worker, delayMs, timeoutMs, controller.signal);
  }

  input.addEventListener('input', () => { inspectInput(); refresh(); });
  input.addEventListener('blur', () => { if (input.value.trim()) { try { inspectInput(true); } catch { /* Ошибка показана рядом с полем. */ } } });
  for (const field of [delayInput, timeoutInput]) field.addEventListener('input', updateSettingsNote);
  importButton.addEventListener('click', () => { file.value = ''; file.click(); });
  file.addEventListener('change', async () => {
    if (!file.files[0] || controller) return;
    try {
      if (file.files[0].size > 2 * 1024 * 1024) throw failure('Файл больше 2 МБ. Разделите список на несколько файлов.');
      readingFile = true; refresh(); labelButton(importButton, 'Читаем…', 'upload');
      input.value = await file.files[0].text(); inspectInput(true);
      setStatus('Список загружен', 'Повторы исключены. Проверьте количество профилей и начните сбор.');
    } catch (error) { setStatus('Не удалось загрузить список', error.message, 'error'); }
    finally { readingFile = false; labelButton(importButton, 'Импорт .txt', 'upload'); refresh(); }
  });
  start.addEventListener('click', () => {
    if (results.length || errors.length) { confirm.hidden = false; cancelRestart.focus(); }
    else begin();
  });
  acceptRestart.addEventListener('click', begin);
  cancelRestart.addEventListener('click', () => { confirm.hidden = true; start.focus(); });
  stop.addEventListener('click', () => { controller?.abort(); });
  save.addEventListener('click', () => requestDownload(results, 'sge-results.json'));
  saveErrors.addEventListener('click', () => requestDownload(errors, 'sge-errors.json'));
  minimize.addEventListener('click', () => {
    const collapsed = host.dataset.collapsed !== 'true'; host.dataset.collapsed = String(collapsed);
    workspace.hidden = collapsed;
    minimize.setAttribute('aria-expanded', String(!collapsed)); minimize.setAttribute('aria-label', collapsed ? 'Развернуть панель' : 'Свернуть панель');
    minimize.title = collapsed ? 'Развернуть панель' : 'Свернуть панель, не останавливая сбор';
    minimize.replaceChildren(icon(collapsed ? 'expand' : 'minimize'));
  });
  hide.addEventListener('click', () => { host.style.display = 'none'; });
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !confirm.hidden) { event.stopPropagation(); confirm.hidden = true; start.focus(); }
  });
  const guardUnload = (event) => {
    if (controller || results.length || errors.length) { event.preventDefault(); event.returnValue = ''; }
  };
  window.addEventListener('beforeunload', guardUnload);
  inspectInput(); updateSettingsNote(); refresh();
  if (results.length || errors.length) {
    for (const profile of results.slice(-15)) addActivity(profile);
    for (const error of errors.slice(-15)) addActivity(error, error.error);
    setStatus('Предыдущая выборка сохранена в памяти', 'Панель обновлена. Скачайте данные или начните новый сбор.', 'done');
    saveNote.textContent = 'Данные из предыдущей версии не сброшены.';
  } else setStatus('Готов к экспорту', 'Добавьте список и нажмите «Начать экспорт». SGE откроет профили по очереди в одной рабочей вкладке.', 'idle');
  document.body.append(host);
  window[KEY] = {
    version: 3,
    show: () => { host.style.display = 'block'; host.dataset.collapsed = 'false'; workspace.hidden = false; minimize.setAttribute('aria-expanded', 'true'); minimize.setAttribute('aria-label', 'Свернуть панель'); minimize.title = 'Свернуть панель, не останавливая сбор'; minimize.replaceChildren(icon('minimize')); },
    stop: () => { controller?.abort(); },
    get results() { return results.map((item) => ({ ...item })); },
    get errors() { return errors.map((item) => ({ ...item })); },
  };
  console.info('SGE — Sensor Gender Export. Добавьте профили в панель и нажмите «Начать экспорт».');
})();
