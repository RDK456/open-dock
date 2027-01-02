import { pickLanguage, setLanguage, t } from './translate';

const KEY = 'open-dock-language';
/** The language chosen in Settings, or '' to follow the PC. */
export const savedLanguage = () => localStorage.getItem(KEY) ?? '';
export function saveLanguage(language: string) {
  localStorage.setItem(KEY, language);
  location.reload();
}

const language = pickLanguage(savedLanguage(), navigator.languages);
setLanguage(language);
document.documentElement.lang = language;
const confirm = window.confirm.bind(window);
window.confirm = (message) => confirm(message && t(message));
