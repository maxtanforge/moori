import { createRouter } from '@solidjs/router';
import { routes } from './app/routes';
import { initializeLocale } from './i18n/locales';
import { render } from '@solidjs/web';
import './ui/tokens.css';
import './ui/base.css';
import './layout/shell.css';
import { App } from './app/App';

const Router = createRouter({ routes, explicitLinks: true, singleFlight: false });

void initializeLocale().then(() => render(() => <Router>{() => <App />}</Router>, document.getElementById('root')!));
