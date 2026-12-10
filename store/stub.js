// A fake `chrome` API that feeds the real popup with demo data for the store
// images. Loaded after store/copy.js and before popup.js by
// scripts/store-assets.mjs; never shipped.
(() => {
  const params = new URLSearchParams(location.search);
  const lang = params.get('lang') ?? 'en';
  const scene = params.get('scene') ?? 'boost';

  const request = new XMLHttpRequest();
  request.open('GET', `/src/_locales/${lang}/messages.json`, false);
  request.send();
  const messages = JSON.parse(request.responseText);

  const icon = (color) =>
    'data:image/svg+xml,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${color}"/><path d="M6.5 4.5l5 3.5-5 3.5z" fill="white"/></svg>`,
    );

  const { titles } = window.STORE_COPY[lang];

  const settings = (
    volume,
    mono = false,
    night = false,
    balance = 0,
    bass = false,
    eq = [0, 0, 0, 0, 0],
    level = false,
    duck = false,
    output = '',
  ) => ({
    volume,
    mono,
    night,
    bass,
    level,
    duck,
    output,
    balance,
    eq,
  });
  const other = (tabId, volume, extra = {}) => ({
    tabId,
    title: titles[tabId - 1],
    favIconUrl: icon(tabId === 2 ? '#0f9d8a' : '#d9480f'),
    ...settings(volume),
    ...extra,
  });

  const scenes = {
    boost: { current: settings(320), others: [other(2, 60)], limiting: true },
    tools: {
      current: settings(130, true, true, -30, true, [4, 1, -1, 1, 3], true, true, 'headphones'),
      others: [],
      limiting: false,
    },
    release: {
      current: null,
      others: [other(2, 60), other(3, 140, { night: true })],
      limiting: false,
    },
  };
  const { current, others, limiting } = scenes[scene];
  const currentIcon = icon('#5b5bd6');
  const tabs = [
    ...(current ? [{ tabId: 1, title: titles[0], favIconUrl: currentIcon, ...current }] : []),
    ...others,
  ];

  // Output devices as a computer with headphones plugged in would list them.
  const outputDevices = [
    ['default', 'Default'],
    ['speakers', 'Speakers (Realtek Audio)'],
    ['headphones', 'Headphones (WH-1000XM4)'],
  ].map(([deviceId, label]) => ({ kind: 'audiooutput', deviceId, label }));
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { enumerateDevices: async () => outputDevices },
  });

  window.chrome = {
    i18n: {
      getMessage: (key, subs = []) =>
        (messages[key]?.message ?? key).replace(/\$(\d)/g, (_, i) => subs[i - 1] ?? ''),
      getUILanguage: () => lang.replace('_', '-'),
    },
    tabs: {
      query: async (query) =>
        query.audible
          ? scene === 'boost'
            ? [
                {
                  id: 4,
                  title: titles[3],
                  favIconUrl: icon('#c2255c'),
                  mutedInfo: { muted: false },
                },
              ]
            : []
          : [
              {
                id: 1,
                title: titles[0],
                url: 'https://example.com/watch',
                favIconUrl: currentIcon,
              },
            ],
      get: async (id) => ({ id }),
      update: async () => undefined,
      create: async () => undefined,
    },
    windows: { update: async () => undefined },
    commands: {
      getAll: async () => [
        { name: 'volume-up', shortcut: 'Alt+Shift+Up' },
        { name: 'volume-down', shortcut: 'Alt+Shift+Down' },
        { name: 'toggle-mono', shortcut: 'Alt+Shift+M' },
        { name: 'release', shortcut: 'Alt+Shift+0' },
      ],
    },
    storage: {
      local: { get: async () => ({ eqOpen: scene === 'tools' }), set: async () => undefined },
      onChanged: { addListener: () => undefined },
      session: { get: async () => ({}), set: async () => undefined },
    },
    runtime: {
      id: 'store-preview',
      getManifest: () => ({ version: '1.2.0' }),
      openOptionsPage: async () => undefined,
      sendMessage: async (message) => {
        if (message.type === 'get-state')
          return {
            tabs,
            limiting,
            limiterEnabled: params.get('limiter') !== 'off',
            sleep: scene === 'tools' ? { 1: Date.now() + 28 * 60_000 } : {},
          };
        if (message.type === 'get-level') return { peak: limiting ? 1.5 : -9, limiting };
        return { ok: true };
      },
    },
  };
})();
