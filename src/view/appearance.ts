import { createSignal } from 'solid-js';
import { postPencilMessage } from './pencilkit-bridge';

export const themes = { auto: 'Авто', light: 'Светлая', dark: 'Тёмная' } as const;
type Theme = keyof typeof themes;

// index.html restores the explicit choice before first paint.
const initial = document.documentElement.dataset.theme;
const [theme, setTheme] = createSignal<Theme>(initial === 'light' || initial === 'dark' ? initial : 'auto');
const system = matchMedia('(prefers-color-scheme: dark)');
const [systemDark, setSystemDark] = createSignal(system.matches);
export { theme };
export const isDark = () => theme() === 'auto' ? systemDark() : theme() === 'dark';

function updateChrome() {
  const topbarColor = getComputedStyle(document.documentElement).getPropertyValue('--topbar-color').trim();
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = topbarColor;
  postPencilMessage({ type: 'appTheme', dark: isDark(), topbarColor });
}

system.addEventListener('change', () => {
  setSystemDark(system.matches);
  updateChrome();
});
updateChrome();

export function chooseTheme(value: Theme) {
  const root = document.documentElement;
  if (value === 'auto') delete root.dataset.theme;
  else root.dataset.theme = value;
  setTheme(value);
  updateChrome();
  try {
    if (value === 'auto') localStorage.removeItem('listik-theme');
    else localStorage.setItem('listik-theme', value);
  } catch { /* Still usable without persistent storage. */ }
}
