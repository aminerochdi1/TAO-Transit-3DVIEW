import enText from './i18n/en.txt?raw';
import frText from './i18n/fr.txt?raw';

// Two languages, chosen by the address: /fr or /en. The texts are in web/i18n/fr.txt and en.txt
// ("key = text" lines). Imported first by main.ts, so the language is set before anything is drawn.

export type Lang = 'fr' | 'en';
const LANGS: Lang[] = ['fr', 'en'];
const KEY = 'tao.lang';

function parse(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) map.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return map;
}
const TEXTS: Record<Lang, Map<string, string>> = { fr: parse(frText), en: parse(enText) };

function pickLang(): Lang {
  const fromPath = location.pathname.split('/')[1]?.toLowerCase() as Lang;
  if (LANGS.includes(fromPath)) return fromPath;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    /* storage blocked */
  }
  if (saved && LANGS.includes(saved as Lang)) return saved as Lang;
  return navigator.language.toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

export const LANG: Lang = pickLang();
// Locale for dates and times ("14:05" in both languages).
export const LOCALE = LANG === 'fr' ? 'fr-FR' : 'en-GB';

// Address always shows the language: / becomes /fr (or /en), same for anything else.
if (location.pathname.split('/')[1]?.toLowerCase() !== LANG) {
  history.replaceState(null, '', `/${LANG}${location.search}${location.hash}`);
}
try {
  localStorage.setItem(KEY, LANG);
} catch {
  /* storage blocked */
}
document.documentElement.lang = LANG;

// Text for a key, with {name} parts replaced. Falls back to English, then to the key itself.
export function t(key: string, vars: Record<string, string | number> = {}): string {
  const text = TEXTS[LANG].get(key) ?? TEXTS.en.get(key) ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

// Texts in index.html: data-i18n (content), data-i18n-title, data-i18n-placeholder, data-i18n-aria-label.
export function translatePage(root: ParentNode = document): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t(el.dataset.i18n!);
  for (const [attr, data] of [['title', 'i18nTitle'], ['placeholder', 'i18nPlaceholder'], ['aria-label', 'i18nAriaLabel']] as const) {
    for (const el of root.querySelectorAll<HTMLElement>(`[data-i18n-${attr}]`)) el.setAttribute(attr, t(el.dataset[data]!));
  }
  // Language buttons: the current one is pressed; the others go to the same page in their language.
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[data-lang]')) {
    const lang = a.dataset.lang as Lang;
    a.href = `/${lang}${location.search}${location.hash}`;
    a.setAttribute('aria-current', String(lang === LANG));
    a.title = TEXTS[lang].get('lang.name') ?? lang;
  }
}
translatePage();
