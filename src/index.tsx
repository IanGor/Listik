/* @refresh reload */
import { render } from 'solid-js/web';
import App from './App.tsx';
import { watchPointer, watchTablet } from './view/screen';

const root = document.getElementById('root');

render(() => <App />, root!);
watchPointer();
watchTablet();

// Offline and installable: the built app caches itself (public/sw.js). Not in
// development, where a cached build would shadow the dev server.
if (import.meta.env.PROD && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
  void navigator.serviceWorker.register('./sw.js').catch(() => {});
}
